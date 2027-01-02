/**
 * Jira Cloud issue import/export extension for pm-cli.
 * Pulls are fully fetched and mapped before writes; callers opt into atomic
 * SDK transactions. Exports require an explicit push flag to mutate Jira.
 */
//
// Capabilities (see manifest.json):
//   commands  — `pm jira sync` (legacy, full-featured pull) + `pm jira validate`
//   importers — `pm jira import` (native import pipeline: pull issues via JQL)
//             — `jira-sync` (legacy importer, kept for back-compat)
//             — `pm jira export` exporter (registerExporter is gated by the
//               `importers` capability; `exporters` is NOT a valid manifest
//               token). Renders pm items as Jira-create payloads; only POSTs
//               with explicit --push AND creds present.
//   schema    — declares jira_key / jira_url item fields
//   hooks     — opt-in best-effort export-on-write mirror (PM_JIRA_PUSH_ON_WRITE)
//   preflight — fail-fast credential gate (registerPreflight): aborts a
//               network-mutating `pm jira sync|import` (and `export --push`)
//               BEFORE any pm-store read or Jira call when JIRA_BASE_URL /
//               JIRA_EMAIL / JIRA_API_TOKEN are missing. Skips --dry-run and
//               `jira validate` (offline diagnostics).
//
// NOTE: the prior manifest declared `services` but never called
// registerService — that was a no-op "phantom" capability. We dropped it and
// added `hooks` (which we actually register). We deliberately do NOT register
// a service override: per pm-cli issue #96 overriding a core service can
// corrupt all command output.

import type {
  ExtensionApi,
  ExtensionModule,
  ImportExportContext,
  OnWriteHookContext,
  PreflightOverrideContext,
} from "@unbrained/pm-cli/sdk/authoring";
import https from "node:https";
import { URL } from "node:url";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type {
  BulkItemCreateMutation,
  BulkItemMutation,
  CommitItemMutationsOptions,
  CommitItemMutationsResult,
  RelationshipKindRegistry,
} from "@unbrained/pm-cli/sdk";
import { fieldMapSkips, parseJiraOptions, type FieldMap } from "./option-boundary.ts";
export type { FieldMap } from "./option-boundary.ts";
import { importPmSdk, type PmSdkModule } from "./sdk-importer.ts";
import { bindJiraHostInvocation, bindJiraPersistence, type JiraPersistenceTarget, type JiraPersistence } from "./persistence.ts";
export { bindJiraPersistence, JiraPersistence } from "./persistence.ts";
export type { JiraPersistenceTarget } from "./persistence.ts";
import { orderCreates, planItemRelations, relationCount, relationOptions, type CreatedIssue, type ItemRelations, type RelationEdge, type RelationLeftOut } from "./relations.ts";
import { compileJiraCreate } from "./create-preview.ts";
import type { JiraCreateCompilation, JiraCreatePreviewResult } from "./create-preview.ts";
import { readCreateContract, registerCreatePreviewCommand } from "./create-preview-command.ts";
export { previewJiraCreate, compileJiraCreate as buildJiraCreateBody } from "./create-preview.ts";
export type { JiraCreateSources, JiraCreateCompilation, JiraCreateReference, JiraCreateValue, JiraCreateField, JiraCreateMetadata, JiraCreatePreviewInput, JiraCreateRefusal, JiraCreateDiagnostic, JiraCreatePreview, JiraCreatePreviewResult } from "./create-preview.ts";
import { registerAdfCaptureCommand } from "./adf-evidence-command.ts";
export { captureAdfEvidence, replayAdfEvidence } from "./adf-evidence.ts";
export type { AdfJson, AdfSourceNode, AdfSource, AdfCaptureInput, AdfEvidenceNode, AdfEvidencePacket, AdfEvidenceRefusal, AdfCaptureResult, AdfReplayResult } from "./adf-evidence.ts";
import { registerJqlSelectionCommand } from "./jql-selection-command.ts";
export { explainJqlSelectionChanges } from "./jql-selection.ts";
export type { JqlSelectionPage, JqlVisibilityEvidence, JqlSelectionSnapshot, JqlSelectionOptions,
  JqlSelectionRefusalCode, JqlSelectionRefusal, JqlSelectionChange, JqlSelectionExplanation, JqlSelectionResult } from "./jql-selection.ts";


/** Host-owned semantic codes and expected-error factory resolved through the supported loader. */
const { createPmCliExpectedError, isPmCliExpectedError, EXIT_CODE, WorkspaceTransactionInterruptedError, validateWorkspaceTransactionIdentity } = await importPmSdk();
export { EXIT_CODE };

/** Create a host-recognized expected failure, retaining the package's default exit code. */
export function createCommandError(message: string, exitCode: number = EXIT_CODE.GENERIC_FAILURE) {
  return createPmCliExpectedError(message, { exitCode });
}

// ---------------------------------------------------------------------------
// Jira REST API types
// ---------------------------------------------------------------------------

/** One link between two issues, as Jira lists it on each of them. */
export interface JiraIssueLink {
  /** The link type with its two directions: `inward` describes the inward issue, `outward` the outward issue. */
  type: { name: string; inward: string; outward: string };
  /** The issue the link points to when it is the inward one. */
  inwardIssue?: { key: string };
  /** The issue the link points to when it is the outward one. */
  outwardIssue?: { key: string };
}

/**
 * One Jira issue as returned by the REST search endpoint.
 *
 * Only the fields pm-jira reads are typed; the nested `fields` bag mirrors the
 * field projection requested by {@link buildSearchRequest} so an import pulls
 * exactly what it consumes.
 */
export interface JiraIssue {
  /** Issue key (`PROJECT-123`), used as the import id and provenance marker. */
  key: string;
  fields: {
    summary: string;
    description?: {
      type: string;
      content?: Array<{
        type: string;
        content?: Array<{ type: string; text?: string }>;
      }>;
    } | null;
    status: {
      name: string;
      statusCategory: { key: string };
    };
    priority?: { name: string } | null;
    labels?: string[];
    components?: Array<{ name: string }>;
    assignee?: { displayName: string; emailAddress: string } | null;
    duedate?: string | null;
    fixVersions?: Array<{ name: string }>;
    issuetype?: { name: string } | null;
    customfield_10020?: Array<{ name?: string }> | { name?: string } | null;
    // What the issue belongs to and what it is linked to; they become the
    // relations of the item this import creates for it.
    parent?: { key: string } | null;
    issuelinks?: JiraIssueLink[] | null;
    // Optional metadata used only for transparency notes: pm-jira does NOT
    // import attachments or comments, so we surface their presence to STDERR
    // rather than silently dropping them. `comment` is Jira's paginated comment
    // container; we read its `total`/length defensively.
    attachment?: Array<unknown> | null;
    comment?: { total?: number; comments?: Array<unknown> } | null;
  };
}

/** Enhanced Jira Cloud search page; continuation is opaque and totals are absent. */
interface JiraSearchResponse {
  /** Whether this is the final page of the query. */
  isLast: boolean;
  /** Continuation token required on nonfinal pages. */
  nextPageToken?: string;
  /** Issues returned by this page. */
  issues: JiraIssue[];
}

// ---------------------------------------------------------------------------
// Priority and status mapping
// ---------------------------------------------------------------------------

type PmPriority = 1 | 2 | 3 | 4;
type PmStatus = "open" | "in_progress" | "closed" | "blocked";

/**
 * Map a Jira priority name onto pm's 1–4 priority scale.
 *
 * Unknown or missing priorities collapse to `3` (Medium) so an import never
 * blocks on an unmapped workflow value.
 *
 * @param jiraPriority - The Jira priority name (e.g. "Highest", "Low").
 * @returns The pm priority (1 highest – 4 lowest).
 */
export function mapJiraPriority(jiraPriority: string | undefined): PmPriority {
  if (!jiraPriority) return 3;
  const name = jiraPriority.toLowerCase();
  if (name === "highest" || name === "critical") return 1;
  if (name === "high") return 2;
  if (name === "medium") return 3;
  if (name === "low" || name === "lowest") return 4;
  return 3;
}

/**
 * Map a Jira status name onto a pm status.
 *
 * A caller-supplied `--status-map` override wins over the built-in keyword
 * heuristic; unrecognized names default to `open` so an import never invents a
 * state.
 *
 * @param jiraStatus - The Jira status name as returned by the API.
 * @param statusMap - Optional override keyed by lowercased Jira status name.
 * @returns The resolved pm status.
 */
export function mapJiraStatus<S extends string = PmStatus>(
  jiraStatus: string,
  statusMap?: Record<string, S>
): PmStatus | S {
  const name = jiraStatus.toLowerCase();
  // A caller-supplied --status-map override wins over the built-in heuristics.
  if (statusMap && Object.hasOwn(statusMap, name)) return statusMap[name]!;
  if (name === "blocked") return "blocked";
  if (
    name === "in progress" ||
    name === "in review" ||
    name === "in development" ||
    name === "code review"
  )
    return "in_progress";
  if (
    name === "done" ||
    name === "resolved" ||
    name === "closed" ||
    name === "complete" ||
    name === "completed"
  )
    return "closed";
  // Default: to do / open / backlog / any other
  return "open";
}

/**
 * Map a Jira `statusCategory` key onto a pm status.
 *
 * The category is the workflow-agnostic bucket Jira assigns to every status
 * ("new" | "indeterminate" | "done"), so this is a robust fallback that works
 * across custom workflows where the status *name* is unrecognized.
 *
 * @param categoryKey - The statusCategory key from the issue.
 * @returns The resolved pm status.
 */
export function mapJiraStatusCategory(categoryKey: string | undefined): PmStatus {
  switch ((categoryKey ?? "").toLowerCase()) {
    case "done":
      return "closed";
    case "indeterminate":
      return "in_progress";
    case "new":
    default:
      return "open";
  }
}

/**
 * Map a Jira issue type onto a pm item type.
 *
 * Defaults follow pm's common type vocabulary; a `--map issuetype=<pmType>`
 * override can replace the result for a custom workflow.
 *
 * @param jiraType - The Jira issue-type name.
 * @returns The pm item type.
 */
export function mapJiraIssueType(jiraType: string | undefined): string {
  const name = (jiraType ?? "").toLowerCase();
  if (name === "bug" || name === "defect") return "Bug";
  if (name === "story" || name === "user story") return "Feature";
  if (name === "epic") return "Feature";
  if (name === "task" || name === "sub-task" || name === "subtask") return "Task";
  return "Issue";
}

/**
 * Reverse-map a pm priority to its Jira priority name (for export).
 *
 * @param priority - The pm priority (1–4) or numeric value.
 * @returns The Jira priority name.
 */
export function mapPmPriorityToJira(priority: PmPriority | number | undefined): string {
  switch (priority) {
    case 1:
      return "Highest";
    case 2:
      return "High";
    case 4:
      return "Low";
    case 3:
    default:
      return "Medium";
  }
}

const PM_STATUSES: readonly PmStatus[] = ["open", "in_progress", "closed", "blocked"];

// Human-friendly status aliases accepted anywhere the user can provide a pm
// status (e.g. --status and --status-map targets). This keeps canonical wire
// values stable while making CLI input forgiving.
const PM_STATUS_ALIASES: Record<string, PmStatus> = {
  open: "open",
  todo: "open",
  to_do: "open",
  backlog: "open",
  new: "open",
  in_progress: "in_progress",
  inprogress: "in_progress",
  wip: "in_progress",
  active: "in_progress",
  doing: "in_progress",
  in_review: "in_progress",
  in_development: "in_progress",
  closed: "closed",
  done: "closed",
  complete: "closed",
  completed: "closed",
  resolved: "closed",
  blocked: "blocked",
  block: "blocked",
  on_hold: "blocked",
  hold: "blocked",
};

function normalizeStatusAliasKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/**
 * Normalize a user-supplied pm status string to its canonical value.
 *
 * Accepts canonical statuses and common aliases (todo, wip, done, on-hold, …),
 * collapsing spacing/hyphens. Returns `undefined` for an unrecognized value so
 * callers can treat it as raw Jira input rather than guessing.
 *
 * @param value - The raw status string from a CLI flag.
 * @returns The canonical pm status, or `undefined` when unrecognized.
 */
export function normalizePmStatusInput(value: string | undefined): PmStatus | undefined {
  if (!value || !value.trim()) return undefined;
  return PM_STATUS_ALIASES[normalizeStatusAliasKey(value)];
}

/**
 * How a `--status` value should be applied, as decided by
 * {@link resolveStatusFilter}.
 */
export interface StatusFilterResolution {
  /** `none` (no filter), `pm` (post-filter client-side), or `jira` (JQL server-side). */
  mode: "none" | "pm" | "jira";
  /** The trimmed raw input, when a value was given. */
  raw?: string;
  /** The resolved pm status, present only in `pm` mode. */
  pmStatus?: PmStatus;
}

/** Distinguish status input that should become a pm-side post-filter from a raw
 * Jira status name that should only be applied server-side in JQL. A value that
 * names no pm status (such as a custom workflow state) is treated as a Jira name. */
export function resolveStatusFilter(value: string | undefined): StatusFilterResolution {
  const raw = value?.trim();
  if (!raw) return { mode: "none" };
  const pmStatus = normalizePmStatusInput(raw);
  if (pmStatus) return { mode: "pm", raw, pmStatus };
  return { mode: "jira", raw };
}

// ---------------------------------------------------------------------------
// --map field overrides — a comma list of "jiraField=pmField" pairs that let a
// caller remap which Jira field feeds which pm concept (or pin a pm type/
// status). Pure + offline-testable. Recognized jira-side keys:
//   status | statuscategory | priority | issuetype | labels | fixversions |
//   components | sprint | assignee | duedate | parent | issuelinks
// Recognized pm-side targets are validated per key where it matters; freeform
// values are accepted for type/status pins so custom workflows work.
// ---------------------------------------------------------------------------

const KNOWN_MAP_KEYS = new Set([
  "status",
  "statuscategory",
  "priority",
  "issuetype",
  "labels",
  "fixversions",
  "components",
  "sprint",
  "sprints",
  "customfield_10020",
  "assignee",
  "duedate",
  "parent",
  "issuelinks",
  "type",
]);

/** Split nonempty mapping entries one at a time, keeping per-option diagnostics and validation order. */
function* mappingEntries(raw: string, flag: string, expected: string) {
  for (const pair of raw.split(",")) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) {
      throw createCommandError(`Invalid ${flag} entry "${trimmed}" (expected "${expected}").`, EXIT_CODE.USAGE);
    }
    yield { trimmed, from: trimmed.slice(0, eq).trim().toLowerCase(), target: trimmed.slice(eq + 1).trim() };
  }
}

/**
 * Parse a `--map` value into a jiraField→pmField lookup.
 *
 * Accepts comma-separated `jiraField=pmField` pairs. Throws {@link createCommandError}
 * (USAGE) on a malformed pair or an unknown jira-side source field. Returns
 * `undefined` when no usable mapping was supplied so callers keep defaults.
 *
 * @param raw - The raw `--map` string.
 * @returns The parsed map, or `undefined`.
 */
export function parseFieldMap(raw: string | undefined): FieldMap | undefined {
  if (!raw) return undefined;
  const map: FieldMap = {};
  for (const { trimmed, from, target: to } of mappingEntries(raw, "--map", "jiraField=pmField")) {
    if (!from || !to) {
      throw createCommandError(
        `Invalid --map entry "${trimmed}" (empty field name).`,
        EXIT_CODE.USAGE
      );
    }
    if (!KNOWN_MAP_KEYS.has(from)) {
      throw createCommandError(
        `Unknown --map source field "${from}" (expected one of ${[...KNOWN_MAP_KEYS].join("|")}).`,
        EXIT_CODE.USAGE
      );
    }
    map[from] = to;
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

/** Read the pairs of a `--status-map` value, each with both names. Whether a target exists is up to the caller. */
function* statusMapEntries(raw: string) {
  for (const entry of mappingEntries(raw, "--status-map", "JiraStatus=pm_status")) {
    if (!entry.from) throw createCommandError(`Invalid --status-map entry "${entry.trimmed}" (empty Jira status).`, EXIT_CODE.USAGE);
    if (!entry.target) throw createCommandError(`Invalid --status-map target "" in "${entry.trimmed}".`, EXIT_CODE.USAGE);
    yield entry;
  }
}

/**
 * Parse a `--status-map` value into a lowercased Jira-status→pm-status table.
 *
 * Accepts comma-separated `JiraStatus=pm_status` pairs; targets accept canonical
 * pm statuses plus common aliases (done → closed, wip → in_progress). Throws
 * {@link createCommandError} (USAGE) on a malformed entry or unrecognized target.
 *
 * @param raw - The raw `--status-map` string.
 * @param statuses - The statuses of a project; each of them, also one of its own, is a target then.
 * @returns The parsed lookup, or `undefined`.
 */
export function parseStatusMap(raw: string | undefined): Record<string, PmStatus> | undefined;
/** Parse the map for a project, whose own statuses are targets, too. */
export function parseStatusMap(raw: string | undefined, statuses: ProjectStatuses): Record<string, string> | undefined;
/** Read the pairs with the statuses of the project, or with those that a transition can reach. */
export function parseStatusMap(raw: string | undefined, statuses?: ProjectStatuses): Record<string, string> | undefined {
  if (!raw) return undefined;
  const map: Record<string, string> = {};
  for (const { from, target: toRaw } of statusMapEntries(raw)) {
    // A common word such as "done" stands for a status of pm, which the project can have replaced.
    const alias = normalizePmStatusInput(toRaw), to = statuses ? statuses.normalize(toRaw) ?? (alias && statuses.normalize(alias)) : alias;
    if (!to) {
      throw createCommandError(
        `Invalid --status-map target "${toRaw}" (expected one of ${(statuses?.names ?? PM_STATUSES).join("|")} ` +
          `or aliases like todo/wip/done/on-hold).`,
        EXIT_CODE.USAGE
      );
    }
    map[from] = to;
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

// ---------------------------------------------------------------------------
// JQL builder — compose convenience filters into a single JQL query.
//
// Pure + offline-testable. `--jql` always wins (returned verbatim). Otherwise
// the project / status / assignee / issue-type / label / updated-since filters
// are AND-combined and ordered. When nothing constrains the query we keep the
// historical default of "not done, by priority" so back-compat holds.
// ---------------------------------------------------------------------------

/**
 * The convenience filters {@link buildJql} composes into a JQL query.
 *
 * Every member is optional; an empty set yields the historical default query.
 */
export interface JqlFilters {
  /** Authoritative raw JQL; when set, it is returned verbatim by {@link buildJql}. */
  jql?: string;
  /** Jira project key. */
  project?: string;
  /** A pm status (canonical or alias) OR a raw Jira status name. */
  status?: string;
  /** Assignee account id, display name, or the `currentUser()` function. */
  assignee?: string;
  /** Issue type name. */
  issueType?: string;
  /** Label value. */
  label?: string;
  /** Relative ("-7d") or absolute ("2026-01-01") Jira date expression. */
  updatedSince?: string;
}

// Map a pm status to the Jira statusCategory clause it implies, so
// `--status closed` can filter Jira-side without enumerating every workflow
// state. Unknown / raw Jira statuses are matched literally on `status`.
const PM_STATUS_TO_JQL: Record<PmStatus, string> = {
  open: "statusCategory = \"To Do\"",
  in_progress: "statusCategory = \"In Progress\"",
  closed: "statusCategory = Done",
  blocked: "status = \"Blocked\"",
};

/**
 * Quote a JQL value for safe interpolation into a clause.
 *
 * Bare identifiers, numbers, and dotted keys stay unquoted; anything with
 * whitespace or punctuation is wrapped in double quotes (escaping embedded
 * quotes) so user input cannot break out of the clause.
 *
 * @param value - The raw JQL value.
 * @returns The quoted-or-bare value, safe for clause interpolation.
 */
export function jqlQuote(value: string): string {
  if (/^[A-Za-z0-9_.-]+$/.test(value)) return value;
  return jqlQuoteAlways(value);
}

/**
 * Quote a JQL value unconditionally, escaping backslashes before quotes.
 *
 * Some operands must be quoted even when they look like bare identifiers — a
 * relative date such as `-7d` is parsed by Jira as arithmetic unless it is a
 * quoted string — so those callers cannot use {@link jqlQuote}, which returns
 * simple values bare.
 *
 * Backslashes are escaped *first*, and that order is the whole point: escaping
 * only the quotes leaves a trailing backslash free to consume the escape of the
 * quote that follows it, so `a\` closes the literal and everything after it is
 * parsed as JQL. This is the single escaping implementation for both quoting
 * policies, so the two cannot drift apart again.
 *
 * @param value - The raw JQL value.
 * @returns The value wrapped in double quotes with backslashes and quotes escaped.
 */
export function jqlQuoteAlways(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Compose convenience filters into a single JQL query string.
 *
 * Explicit `--jql` is authoritative and returned verbatim; otherwise the
 * project/status/assignee/issue-type/label/updated-since filters are
 * AND-combined. With no constraints the historical default ("not done, by
 * priority") is returned so back-compat holds.
 *
 * @param filters - The convenience filters to compose.
 * @returns The composed JQL query.
 */
export function buildJql(filters: JqlFilters): string {
  // Explicit --jql is authoritative; never rewrite a user's query.
  if (filters.jql && filters.jql.trim()) return filters.jql.trim();

  const clauses: string[] = [];
  if (filters.project) clauses.push(`project = ${jqlQuote(filters.project)}`);

  if (filters.status) {
    const raw = filters.status.trim();
    const pmStatus = normalizePmStatusInput(raw);
    clauses.push(pmStatus ? PM_STATUS_TO_JQL[pmStatus] : `status = ${jqlQuote(raw)}`);
  }

  if (filters.assignee) {
    const a = filters.assignee.trim();
    // Recognize the JQL function forms so `--assignee currentUser()` works.
    clauses.push(/\(\s*\)$/.test(a) ? `assignee = ${a}` : `assignee = ${jqlQuote(a)}`);
  }

  if (filters.issueType) clauses.push(`issuetype = ${jqlQuote(filters.issueType)}`);
  if (filters.label) clauses.push(`labels = ${jqlQuote(filters.label)}`);
  if (filters.updatedSince) {
    // Always quote the date expression: Jira parses a bare "-7d" as arithmetic,
    // so the relative form must be a quoted string ("-7d") to be valid JQL.
    const d = filters.updatedSince.trim();
    clauses.push(`updated >= ${jqlQuoteAlways(d)}`);
  }

  // With no constraints at all, preserve the historical default. Otherwise, if
  // the caller did not themselves filter on status, keep "not done" so an
  // unscoped project pull stays focused on active work (back-compat default).
  if (clauses.length === 0) {
    return "statusCategory != Done ORDER BY priority ASC";
  }
  if (!filters.status) clauses.push("statusCategory != Done");

  return `${clauses.join(" AND ")} ORDER BY priority ASC`;
}

/**
 * Read the convenience JQL filters off a loose options bag.
 *
 * Tolerates both kebab- and camel-case keys (the pm CLI normalizes flags to
 * camelCase).
 *
 * @param options - The raw option object from the command handler.
 * @returns The resolved JQL filters.
 */
export function readJqlFilters(options: Record<string, unknown>): JqlFilters {
  options = parseJiraOptions(options);
  return {
    jql: readStringOption(options, "jql"),
    project: readStringOptionAliased(options, "project", "project-key"),
    status: readStringOption(options, "status"),
    assignee: readStringOption(options, "assignee"),
    issueType: readStringOption(options, "issue-type"),
    label: readStringOption(options, "label"),
    updatedSince: readStringOption(options, "updated-since"),
  };
}

// ---------------------------------------------------------------------------
// Jira description (Atlassian Document Format) → plain text
// ---------------------------------------------------------------------------

/**
 * Flatten a Jira Atlassian Document Format (ADF) description to plain text.
 *
 * Recursively walks the `content`/`text` nodes; returns an empty string for a
 * null/missing description.
 *
 * @param node - An ADF node, a leaf text node, or null/undefined.
 * @returns The concatenated plain text.
 */
export function adfToPlainText(
  node:
    | JiraIssue["fields"]["description"]
    | { type: string; content?: unknown[]; text?: string }
    | null
    | undefined
): string {
  if (!node) return "";
  if ("text" in node && typeof (node as { text?: string }).text === "string") {
    return (node as { text: string }).text;
  }
  if ("content" in node && Array.isArray((node as { content?: unknown[] }).content)) {
    return (node as { content: unknown[] }).content
      .map((child) => adfToPlainText(child as { type: string; content?: unknown[]; text?: string }))
      .join("")
      .trim();
  }
  return "";
}

/**
 * Render a plain-text body as a minimal ADF document.
 *
 * Wraps the text in a single paragraph so it can be POSTed to the Jira create
 * API. An empty body becomes a single space (Jira rejects an empty paragraph).
 *
 * @param text - The plain text to wrap.
 * @returns A minimal ADF doc.
 */
export function plainTextToAdf(text: string): {
  type: "doc";
  version: 1;
  content: Array<{ type: "paragraph"; content: Array<{ type: "text"; text: string }> }>;
} {
  const body = text && text.trim().length > 0 ? text : " ";
  return {
    type: "doc",
    version: 1,
    content: [{ type: "paragraph", content: [{ type: "text", text: body }] }],
  };
}

// ---------------------------------------------------------------------------
// Provenance marker — pm `create` has no generic custom-field setter for an
// extension, so (like pm-github) we persist the Jira key + browse URL inside
// the item description with a stable marker. This survives round-trips and
// powers `pm jira export`.
// ---------------------------------------------------------------------------

const JIRA_MARKER = /^Jira ([A-Z][A-Z0-9]+-\d+): (\S+)\s*$/m;
const JIRA_MARKERS = new RegExp(JIRA_MARKER.source, "gm");

/**
 * Build the provenance marker line stored in a pm item's description.
 *
 * Embeds the Jira key and browse URL so {@link extractJiraKey} can recover them
 * (pm `create` exposes no generic custom-field setter for an extension).
 *
 * @param key - The Jira issue key (`PROJECT-123`).
 * @param browseUrl - The human-facing issue URL.
 * @returns The marker line.
 */
export function jiraProvenance(key: string, browseUrl: string): string {
  return `Jira ${key}: ${checkedJiraUrl(browseUrl)}`;
}

/**
 * Recover the Jira key and URL from a description's provenance marker.
 *
 * @param text - The text to scan (typically the item description).
 * @returns The key and URL, or `undefined` when no marker is present.
 */
export function extractJiraKey(text: string | undefined): { key: string; url: string } | undefined {
  if (!text) return undefined;
  const m = text.match(JIRA_MARKER);
  if (!m) return undefined;
  return { key: m[1]!, url: checkedJiraUrl(m[2]!) };
}

// ---------------------------------------------------------------------------
// Option readers — tolerate both kebab-case and camelCase keys.
// The pm CLI normalizes loose extension flags to camelCase (e.g. --dry-run
// arrives as `dryRun`, --max-results as `maxResults`). Reading only the
// kebab key silently yields undefined, which for --dry-run means a "preview"
// that actually writes. Always check both spellings.
// ---------------------------------------------------------------------------

function camelKey(kebab: string): string {
  return kebab.replace(/-([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}

function readOptionValue(options: Record<string, unknown>, kebab: string): unknown {
  const parsed = parseJiraOptions(options);
  return parsed[kebab] ?? parsed[camelKey(kebab)];
}

/**
 * Read a trimmed, non-empty string option under its kebab- or camel-case key.
 *
 * Returns `undefined` only for an omitted value; blank supplied values are usage errors. The pm CLI normalizes loose
 * flags to camelCase, so both spellings are checked (see the section note).
 *
 * @param options - The raw option object.
 * @param kebab - The kebab-case key (its camelCase form is also checked).
 * @returns The trimmed value, or `undefined`.
 */
export function readStringOption(
  options: Record<string, unknown>,
  kebab: string
): string | undefined {
  const v = readOptionValue(options, kebab);
  const value = typeof v === "string" ? v : v === undefined ? undefined : String(v);
  return value;
}

/**
 * Read a string option under one or more alias keys (kebab or camel).
 *
 * Returns the first non-empty value. Surfaces user-friendly flag aliases (e.g.
 * `--field-map` for `--map`, `--project-key` for `--project`) without
 * duplicating read logic at every call site.
 *
 * @param options - The raw option object.
 * @param kebabs - The kebab-case keys to try, in priority order.
 * @returns The first non-empty value, or `undefined`.
 */
export function readStringOptionAliased(
  options: Record<string, unknown>,
  ...kebabs: string[]
): string | undefined {
  options = parseJiraOptions(options);
  for (const kebab of kebabs) {
    const value = readStringOption(options, kebab);
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * Read a numeric option under its kebab- or camel-case key.
 *
 * Coerces numeric strings; returns `undefined` for a missing or non-finite
 * value.
 *
 * @param options - The raw option object.
 * @param kebab - The kebab-case key (its camelCase form is also checked).
 * @returns The parsed number, or `undefined`.
 */
export function readNumberOption(
  options: Record<string, unknown>,
  kebab: string
): number | undefined {
  const v = readOptionValue(options, kebab);
  if (v === undefined) return undefined;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Read a boolean option under its kebab- or camel-case key.
 *
 * A bare CLI flag is boolean true, as are the strings "true"/"1"/"yes";
 * anything else falls back to JavaScript truthiness.
 *
 * @param options - The raw option object.
 * @param kebab - The kebab-case key (its camelCase form is also checked).
 * @returns The resolved boolean.
 */
export function readBooleanOption(
  options: Record<string, unknown>,
  kebab: string
): boolean {
  const v = readOptionValue(options, kebab);
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const s = v.toLowerCase();
    return s === "true" || s === "1" || s === "yes";
  }
  return Boolean(v);
}

/**
 * Read the first non-empty string value under any of the given keys.
 *
 * @param options - The raw option object.
 * @param keys - The kebab-case keys to try, in priority order.
 * @returns The first non-empty value, or `undefined`.
 */
export function optionString(options: Record<string, unknown>, ...keys: string[]): string | undefined {
  options = parseJiraOptions(options);
  for (const key of keys) {
    const value = readStringOption(options, key);
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * Read the first finite numeric value under any of the given keys.
 *
 * @param options - The raw option object.
 * @param defaultValue - Returned when none of the keys yield a number.
 * @param keys - The kebab-case keys to try, in priority order.
 * @returns The first parsed number, or the default.
 */
export function optionInt(options: Record<string, unknown>, defaultValue: number, ...keys: string[]): number {
  options = parseJiraOptions(options);
  for (const key of keys) {
    const value = readNumberOption(options, key);
    if (value !== undefined) return value;
  }
  return defaultValue;
}

/**
 * Whether any of the given boolean keys reads as enabled.
 *
 * @param options - The raw option object.
 * @param keys - The kebab-case keys to check.
 * @returns True when at least one key is truthy.
 */
export function optionEnabled(options: Record<string, unknown>, ...keys: string[]): boolean {
  options = parseJiraOptions(options);
  return keys.some((key) => readBooleanOption(options, key));
}

/**
 * Validate and snapshot an option bag; only undefined denotes an omitted bag.
 * Present null, false, zero or empty strings are typed usage errors, preserving
 * the distinction between omitted configuration and unusable supplied input.
 */
export function optionsOrEmpty(
  options: Record<string, unknown> | undefined | null | false | "" | 0,
): Record<string, unknown> {
  return parseJiraOptions(options);
}

// ---------------------------------------------------------------------------
// Credential resolution — env vars, with an optional --host override for the
// base URL. NEVER hard-codes a host or any secret.
// ---------------------------------------------------------------------------

/**
 * Resolved Jira credentials and the ready-to-send Authorization header.
 *
 * Produced by {@link resolveCreds} from the host option and environment.
 */
export interface JiraCreds {
  /** API base URL (no trailing slash), e.g. `https://your-domain.atlassian.net`. */
  baseUrl: string;
  /** The Atlassian account email used for basic auth. */
  email: string;
  /** The Jira API token used for basic auth. */
  token: string;
  /** Pre-built `Basic <b64>` header value, ready to send. */
  authHeader: string;
}

const JIRA_URL_ERROR = "Use an HTTPS Jira URL without credentials, query, or fragment. Set the base with --host or JIRA_BASE_URL and supply credentials separately.";
const JIRA_PREVIEW_BASE = "https://<JIRA_BASE_URL>";

/** Validate before a configured URL can reach a request, receipt, diagnostic, or item. Idempotent: the complete trailing-slash suffix is removed so normalizing an already-normalized base returns the same value. */
function checkedJiraUrl(value: string): string {
  const parsed = URL.parse(value);
  if (parsed?.protocol !== "https:" || parsed.username || parsed.password || value.includes("?") || value.includes("#")) {
    throw createPmCliExpectedError(JIRA_URL_ERROR, { exitCode: EXIT_CODE.USAGE, context: { code: "invalid_jira_url" } });
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

/** Offline plans can describe an endpoint even when the caller has no Jira configuration. */
function jiraPlanBase(value: string): string {
  return value === JIRA_PREVIEW_BASE ? value : checkedJiraUrl(value);
}

/** Report absent credentials in the same order in diagnostics and command errors. */
function missingJiraCredentials(baseUrl: string | undefined, email: string | undefined, token: string | undefined): string[] {
  const missing: string[] = [];
  if (!baseUrl) missing.push("JIRA_BASE_URL (or --host)");
  if (!email) missing.push("JIRA_EMAIL");
  if (!token) missing.push("JIRA_API_TOKEN");
  return missing;
}

/** Resolve the HTTPS endpoint and separate Jira credentials, using a redacted usage refusal for invalid input. */
export function resolveCreds(
  options: Record<string, unknown>,
  envLike: NodeJS.ProcessEnv = process.env
): JiraCreds {
  const configuredBase =
    readStringOption(options, "host") ??
    (envLike["JIRA_BASE_URL"]?.trim() || undefined);
  const baseUrl = configuredBase === undefined ? undefined : checkedJiraUrl(configuredBase);
  const token = envLike["JIRA_API_TOKEN"]?.trim() || undefined;
  const email = envLike["JIRA_EMAIL"]?.trim() || undefined;

  const missing = missingJiraCredentials(baseUrl, email, token);

  if (missing.length > 0) {
    throw createCommandError(
      `Missing Jira credentials: ${missing.join(", ")}. ` +
        `Set JIRA_BASE_URL (or pass --host), JIRA_EMAIL, and JIRA_API_TOKEN. ` +
        `Create a token at https://id.atlassian.com/manage-profile/security/api-tokens`,
      EXIT_CODE.USAGE
    );
  }

  const authHeader = `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`;
  return { baseUrl: baseUrl!, email: email!, token: token!, authHeader };
}

/** Overlay legacy importer credentials without modifying the process environment. */
function legacyImporterEnv(options: Record<string, unknown>): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of ["JIRA_BASE_URL", "JIRA_API_TOKEN", "JIRA_EMAIL"]) {
    // pm passes a declared option on in lowercase.
    const value = readStringOptionAliased(options, name, name.toLowerCase());
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** Canonical lifecycle targets supported by Jira transition planning. */
export type JiraLifecycleTarget = PmStatus;

/** Compact permitted edge; field values are deliberately omitted from output. */
export interface JiraTransitionChoice {
  id: string;
  name: string;
  to: string;
  toId: string;
  required: string[];
}

/** Explicit read-only result. A ready plan is advisory and must be rediscovered before execution. */
export type JiraTransitionPlan = {
  kind: "ready" | "noop";
  issue: string;
  target: JiraLifecycleTarget;
  from: string;
  steps: JiraTransitionChoice[];
  writes: 0;
} | {
  kind: "refused";
  code: "invalid_input" | "metadata_invalid" | "discovery_failed" | "no_permitted_transition" | "ambiguous_transition" | "fields_required" | "fields_invalid";
  remediation: string;
  exit_code: 2;
  choices: JiraTransitionChoice[];
  writes: 0;
};

/** Caller intent and optional transition-screen values; no execution is performed. */
export interface JiraTransitionIntent {
  issue: string;
  target: JiraLifecycleTarget;
  transitionId?: string;
  fields?: Record<string, unknown>;
  statusMap?: Record<string, PmStatus>;
}

/** Check untrusted REST values without asserting their shape. */
function transitionRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Construct one stable refusal receipt without exposing remote bodies or credentials. */
function transitionRefusal(code: Extract<JiraTransitionPlan, { kind: "refused" }>["code"], remediation: string, choices: JiraTransitionChoice[] = []): JiraTransitionPlan {
  return { kind: "refused", code, remediation, choices, writes: 0, exit_code: 2 };
}

/** Resolve explicit workflow names first, then Jira's lifecycle category; blocked stays explicit. */
function transitionLifecycle(status: Record<string, unknown>, map: Record<string, PmStatus> | undefined): PmStatus {
  const name = String(status.name).toLowerCase();
  if (map && Object.hasOwn(map, name)) return map[name]!;
  if (name === "blocked") return "blocked";
  return mapJiraStatusCategory((status.statusCategory as Record<string, string>).key);
}

/** Validate the status identity and category needed to avoid guessing from an unknown name. */
function transitionStatus(value: unknown): value is Record<string, unknown> {
  return transitionRecord(value) && typeof value.id === "string" && value.id.length > 0 &&
    typeof value.name === "string" && value.name.length > 0 && transitionRecord(value.statusCategory) &&
    ["new", "indeterminate", "done"].includes(String(value.statusCategory.key));
}

/**
 * Translate a lifecycle intent using only transitions available to the current user now.
 * Pass the issue GET response and GET transitions?expand=transitions.fields response.
 * Missing metadata, ambiguous targets and indirect paths refuse before any write.
 * Required values must be supplied explicitly, even when Jira advertises a default.
 * This checks screen membership, set operations and allowed values, not server validators.
 */
export function planJiraTransition(intent: JiraTransitionIntent, issueResponse: unknown, transitionResponse: unknown): JiraTransitionPlan {
  if (!/^[A-Za-z][A-Za-z0-9_]*-[1-9][0-9]*$/.test(intent.issue) || !PM_STATUSES.includes(intent.target)) {
    return transitionRefusal("invalid_input", "Supply an issue key and open|in_progress|closed|blocked target.");
  }
  if (!transitionRecord(issueResponse) || issueResponse.key !== intent.issue || !transitionRecord(issueResponse.fields) ||
      !transitionStatus(issueResponse.fields.status) || !transitionRecord(transitionResponse) || !Array.isArray(transitionResponse.transitions)) {
    return transitionRefusal("metadata_invalid", "Rediscover issue status and transitions with expand=transitions.fields.");
  }
  const current = issueResponse.fields.status;
  const choices: JiraTransitionChoice[] = [];
  const metadata = new Map<string, Record<string, unknown>>();
  const targets = new Map<string, PmStatus>();
  for (const edge of transitionResponse.transitions) {
    if (!transitionRecord(edge) || typeof edge.id !== "string" || !edge.id || metadata.has(edge.id) ||
        typeof edge.name !== "string" || !transitionStatus(edge.to) || !transitionRecord(edge.fields)) {
      return transitionRefusal("metadata_invalid", "Rediscover complete, unique transition IDs and transition-screen fields.");
    }
    for (const field of Object.values(edge.fields)) {
      if (!transitionRecord(field) || typeof field.required !== "boolean" || !Array.isArray(field.operations) ||
          !field.operations.every((op: unknown) => typeof op === "string") ||
          (field.allowedValues !== undefined && !Array.isArray(field.allowedValues))) {
        return transitionRefusal("metadata_invalid", "Rediscover required flags, operations and allowed values for every screen field.");
      }
    }
    metadata.set(edge.id, edge.fields);
    // Jira can explicitly mark an unavailable edge; never propose it.
    if (edge.isAvailable === false) continue;
    choices.push({ id: edge.id, name: edge.name, to: String(edge.to.name), toId: String(edge.to.id),
      required: Object.entries(edge.fields).filter(([, field]) => (field as Record<string, unknown>).required).map(([key]) => key) });
    targets.set(edge.id, transitionLifecycle(edge.to, intent.statusMap));
  }
  if (transitionLifecycle(current, intent.statusMap) === intent.target && intent.transitionId === undefined) {
    return { kind: "noop", issue: intent.issue, target: intent.target, from: String(current.id), steps: [], writes: 0 };
  }
  const matches = choices.filter(edge => targets.get(edge.id) === intent.target &&
    (intent.transitionId === undefined || intent.transitionId === edge.id));
  if (matches.length === 0) return transitionRefusal("no_permitted_transition",
    "No permitted direct transition reaches this target. Check permissions and status mapping; execute an approved intermediate step separately, then rediscover. Future-state permissions are unknown.", choices);
  if (matches.length > 1) return transitionRefusal("ambiguous_transition", "Select a transition ID explicitly; multiple permitted transitions reach this lifecycle target.", matches);
  const selected = matches[0]!;
  const fields = intent.fields ?? {};
  const screen = metadata.get(selected.id)!;
  const missing = selected.required.filter(key => !Object.hasOwn(fields, key) || fields[key] === null || fields[key] === undefined || fields[key] === "" || (Array.isArray(fields[key]) && fields[key].length === 0));
  if (missing.length) return transitionRefusal("fields_required", `Supply explicit transition-screen values for: ${missing.join(", ")}.`, [selected]);
  for (const [key, value] of Object.entries(fields)) {
    const field = screen[key];
    if (!Object.hasOwn(screen, key) || !transitionRecord(field) || !(field.operations as string[]).includes("set")) {
      return transitionRefusal("fields_invalid", "Supply only fields supporting the set operation on the selected transition screen.", [selected]);
    }
    let candidates = [value];
    if (transitionRecord(field.schema) && field.schema.type === "array") {
      if (!Array.isArray(value)) {
        return transitionRefusal("fields_invalid", "Supply a JSON array for a transition-screen field whose schema type is array.", [selected]);
      }
      candidates = value;
    }
    const allowedValues = field.allowedValues;
    if (Array.isArray(allowedValues) && allowedValues.length > 0 &&
        !candidates.every(candidate => allowedValues.some(allowed => JSON.stringify(allowed) === JSON.stringify(candidate)))) {
      return transitionRefusal("fields_invalid", "Use an advertised allowed value exactly; server-side validators still require execution-time validation.", [selected]);
    }
  }
  return { kind: "ready", issue: intent.issue, target: intent.target, from: String(current.id), steps: [selected], writes: 0 };
}

/**
 * Discover current status and permitted transitions using two authenticated GETs.
 * Errors are redacted typed refusals. No tracker access, git subprocess or POST occurs.
 */
export async function discoverJiraTransitionPlan(intent: JiraTransitionIntent, options: Record<string, unknown> = {}): Promise<JiraTransitionPlan> {
  options = parseJiraOptions(options);
  if (!/^[A-Za-z][A-Za-z0-9_]*-[1-9][0-9]*$/.test(intent.issue) || !PM_STATUSES.includes(intent.target)) {
    return transitionRefusal("invalid_input", "Supply an issue key and open|in_progress|closed|blocked target.");
  }
  try {
    const creds = resolveCreds(options);
    const endpoint = `${creds.baseUrl}/rest/api/3/issue/${encodeURIComponent(intent.issue)}`;
    const issue: unknown = JSON.parse(await httpsGet(`${endpoint}?fields=status`, creds.authHeader));
    const transitions: unknown = JSON.parse(await httpsGet(`${endpoint}/transitions?expand=transitions.fields&includeUnavailableTransitions=false`, creds.authHeader));
    return planJiraTransition(intent, issue, transitions);
  } catch (error) {
    if (isPmCliExpectedError(error) && error.code === "invalid_jira_url") return transitionRefusal("invalid_input", JIRA_URL_ERROR);
    return transitionRefusal("discovery_failed", "Check Jira credentials, Browse Projects and Transition Issues permissions, issue visibility and connectivity; retry discovery. No writes were attempted.");
  }
}

/** Parse CLI intent once and let the host render the compact result as TOON or JSON. */
export async function runTransitionPlan(options: Record<string, unknown>): Promise<JiraTransitionPlan> {
  options = parseJiraOptions(options);
  const target = normalizePmStatusInput(readStringOption(options, "to"));
  const issue = readStringOption(options, "issue");
  if (!target || !issue) return transitionRefusal("invalid_input", "Pass --issue PROJECT-123 and --to open|in_progress|closed|blocked.");
  let fields: unknown = {};
  let statusMap: Record<string, PmStatus> | undefined;
  try {
    const raw = readStringOption(options, "fields");
    if (raw !== undefined) fields = JSON.parse(raw);
    statusMap = parseStatusMap(readStringOption(options, "status-map"));
  } catch {
    return transitionRefusal("invalid_input", "Use a JSON object for --fields and JiraStatus=pm_status pairs for --status-map.");
  }
  if (!transitionRecord(fields)) return transitionRefusal("invalid_input", "Use a JSON object for --fields.");
  return discoverJiraTransitionPlan({ issue, target, fields, statusMap, transitionId: readStringOption(options, "transition") }, options);
}

// ---------------------------------------------------------------------------
// Credential diagnostics — report readiness WITHOUT leaking any secret value.
// Pure + offline-testable: never performs a network call, never echoes the
// token or email. Booleans + a redacted host preview only.
// ---------------------------------------------------------------------------

/** Credential readiness of one invocation, reported without any secret value: only
 * booleans, the source of the base URL, the names of the missing variables and a
 * hostname-only preview that is safe to print. */
export interface CredDiagnostics {
  ready: boolean;
  baseUrlPresent: boolean;
  emailPresent: boolean;
  tokenPresent: boolean;
  baseUrlSource: "option" | "env" | "none";
  // A redacted host preview, e.g. "company.atlassian.net" (hostname only, no
  // scheme/path) — safe to print; never the token or email.
  hostPreview?: string;
  missing: string[];
}

/** Decide whether the Jira credentials are present for an invocation, taking the base
 * URL from --host ahead of JIRA_BASE_URL. Makes no network call and never returns
 * the token or the email. */
export function diagnoseCreds(
  options: Record<string, unknown>,
  envLike: NodeJS.ProcessEnv = process.env
): CredDiagnostics {
  const hostOption = readStringOption(options, "host");
  const baseUrlEnv = envLike["JIRA_BASE_URL"]?.trim() || undefined;
  const baseUrl = hostOption ?? baseUrlEnv;
  const email = envLike["JIRA_EMAIL"]?.trim() || undefined;
  const token = envLike["JIRA_API_TOKEN"]?.trim() || undefined;

  const missing = missingJiraCredentials(baseUrl, email, token);

  let hostPreview: string | undefined;
  if (baseUrl) {
    try {
      hostPreview = new URL(/^https?:\/\//.test(baseUrl) ? baseUrl : `https://${baseUrl}`).hostname;
    } catch {
      hostPreview = undefined;
    }
  }

  return {
    ready: missing.length === 0,
    baseUrlPresent: Boolean(baseUrl),
    emailPresent: Boolean(email),
    tokenPresent: Boolean(token),
    baseUrlSource: hostOption ? "option" : baseUrlEnv ? "env" : "none",
    hostPreview,
    missing,
  };
}

// ---------------------------------------------------------------------------
// Preflight gate logic — pure + offline-testable.
//
// Decides whether the credential fail-fast gate should fire for a given
// (command, options) pair. The gate fires ONLY for pm-jira's network-mutating
// command paths AND only when the invocation will actually reach Jira:
//
//   "jira sync"   — pulls issues over the network UNLESS --dry-run.
//   "jira import" — same native import pipeline; mutating UNLESS --dry-run.
//   "jira export" — offline by default (prints payloads); only reaches Jira
//                   with --push. So it is mutating ONLY when push is set AND
//                   not --dry-run.
//
// It deliberately does NOT fire for:
//   - any non-pm-jira command (scoped by command prefix),
//   - "jira validate" (diagnostics; must work without creds),
//   - any --dry-run invocation (offline preview must work without creds),
//   - "jira export" without --push (offline payload print).
//
// When the invocation IS mutating, the gate fires iff creds are NOT ready.
// Note: pm-cli normalizes extension flags to camelCase, so --dry-run arrives
// as `dryRun` and --push as `push`; readBooleanOption already reads both forms.
// ---------------------------------------------------------------------------

/** True when the command will reach Jira over the network, which is when the
 * credential gate applies. A dry run never counts, whatever the command. */
export function isMutatingJiraInvocation(
  command: string,
  options: Record<string, unknown>
): boolean {
  const dryRun = readBooleanOption(options, "dry-run");
  switch (command) {
    case "jira sync":
    case "jira import":
    case "jira-sync import":
      // Network pull unless previewing.
      return !dryRun;
    case "jira export":
      // Offline by default; only hits Jira with --push (and never on --dry-run).
      return readBooleanOption(options, "push") && !dryRun;
    default:
      // Includes "jira validate" and every non-pm-jira command.
      return false;
  }
}

/** True when a mutating invocation lacks ready credentials; the caller then stops
 * it before any work and reports {@link jiraPreflightErrorMessage}. */
export function jiraPreflightShouldFailFast(
  command: string,
  options: Record<string, unknown>,
  envLike: NodeJS.ProcessEnv = process.env
): boolean {
  if (!isMutatingJiraInvocation(command, options)) return false;
  return !diagnoseCreds(options, envLike).ready;
}

/** Build the actionable fail-fast message. Mirrors resolveCreds' guidance and
 * never echoes any secret value — only the names of the missing variables. */
export function jiraPreflightErrorMessage(
  command: string,
  diag: CredDiagnostics
): string {
  return (
    `pm-jira preflight: cannot run "pm ${command}" — missing Jira credentials: ` +
    `${diag.missing.join(", ")}. ` +
    `Set JIRA_BASE_URL (or pass --host), JIRA_EMAIL, and JIRA_API_TOKEN before a ` +
    `mutating command. Create a token at ` +
    `https://id.atlassian.com/manage-profile/security/api-tokens . ` +
    `Run "pm jira validate" to diagnose, or add --dry-run to preview offline.`
  );
}

// ---------------------------------------------------------------------------
// HTTP helpers using Node.js native https module
// ---------------------------------------------------------------------------

/** Classify a non-2xx Jira REST response into an actionable error message.
 * Auth failures (401/403) get a dedicated, prescriptive message that names the
 * likely root causes (expired/revoked token, wrong email, MFA/API-token
 * mismatch, missing scopes) and points at the token-management URL — so a
 * generic "Jira API error 401" never leaves a user guessing. Other status codes
 * fall through to the compact body preview, the first 200 characters when the
 * body is text. Pure + offline-testable. */
export function classifyHttpError(statusCode: number | undefined, body: unknown): string {
  const code = statusCode ?? 0;
  const snippet = typeof body === "string" ? body.slice(0, 200) : "";
  if (code === 401) {
    return (
      `Jira authentication failed (HTTP 401). The JIRA_EMAIL / JIRA_API_TOKEN pair was ` +
      `rejected. Common causes: the API token was revoked or expired, the email is ` +
      `wrong, or you are using a password instead of an API token ` +
      `(Jira no longer accepts basic auth with account passwords). Regenerate a token ` +
      `at https://id.atlassian.com/manage-profile/security/api-tokens and update ` +
      `JIRA_API_TOKEN. Response: ${snippet}`
    );
  }
  if (code === 403) {
    return (
      `Jira authorization failed (HTTP 403). The credentials are valid but the account ` +
      `lacks permission for this resource (check project access, issue-level perms, ` +
      `and that the token's product scope includes Jira). Response: ${snippet}`
    );
  }
  return `Jira API error ${code}: ${snippet}`;
}

/**
 * Send a Jira request over TLS, preserving explicit ports and accepting empty successful bodies.
 * An incomplete response rejects. Only a read is sent again, once, when the server closed an
 * idle connection that this request reused and no response had started. A write is never sent
 * again: once it was sent completely, Jira may have applied it, and the error says so.
 */
function httpsRequest(
  url: string,
  authHeader: string,
  request: { method: "GET" } | { method: "POST" | "PUT"; payload: string },
  mayRetry = request.method === "GET",
): Promise<string> {
  const uncertain = request.method === "GET" ? "" : " Jira may have saved this change; check it there before you export again.";
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const options = {
      hostname: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname + parsed.search,
      method: request.method,
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/json",
        Accept: "application/json",
        ...("payload" in request ? { "Content-Length": String(Buffer.byteLength(request.payload)) } : {}),
      },
    };

    let sent = false;
    let answered = false;
    const fail = (error: NodeJS.ErrnoException) => {
      if (mayRetry && !answered && req.reusedSocket && error.code === "ECONNRESET") resolve(httpsRequest(url, authHeader, request, false));
      else if (sent) reject(new Error(`Jira did not send a complete response (${error.message}).${uncertain}`, { cause: error }));
      else reject(error);
    };
    const req = https.request(options, (res) => {
      answered = true;
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("error", fail);
      res.on("end", () => {
        // Decode once: a character can be split between two network packets.
        const body = Buffer.concat(chunks).toString("utf8");
        if (res.statusCode && res.statusCode >= 400) {
          reject(new Error(classifyHttpError(res.statusCode, body)));
        } else {
          resolve(body);
        }
      });
    });

    req.on("finish", () => { sent = true; });
    req.on("error", fail);
    req.setTimeout(30000, () => {
      const error = new Error(`Jira API request timed out.${uncertain}`);
      reject(error);
      req.destroy(error);
    });
    if ("payload" in request) req.write(request.payload);
    req.end();
  });
}

/** Fetch a Jira page or metadata resource. */
function httpsGet(url: string, authHeader: string): Promise<string> {
  return httpsRequest(url, authHeader, { method: "GET" });
}

/** Create a Jira issue. */
function httpsPost(url: string, authHeader: string, payload: string): Promise<string> {
  return httpsRequest(url, authHeader, { method: "POST", payload });
}

/** Update a Jira issue; Jira can return 204 with no body. */
function httpsPut(url: string, authHeader: string, payload: string): Promise<string> {
  return httpsRequest(url, authHeader, { method: "PUT", payload });
}

// ---------------------------------------------------------------------------
// Fetch all pages from Jira search API
// ---------------------------------------------------------------------------

/** Report fetched issues without inventing a total for Cloud cursor searches. */
export function formatImportProgress(
  fetched: number,
  jiraTotal: number | undefined,
  maxResults: number
): string {
  if (jiraTotal === undefined) return `Fetched ${fetched} (limit ${maxResults})...`;
  const effectiveTotal = Math.min(jiraTotal, maxResults);
  return `Fetched ${fetched}/${effectiveTotal}...`;
}

/**
 * Read enhanced Cloud search pages before the caller mutates its tracker.
 * Refuse malformed, oversized, repeated or cycling pages. Empty intermediate
 * pages may advance their token; a 1000-page ceiling bounds stalled queries.
 */
async function fetchAllJiraIssues(
  baseUrl: string,
  authHeader: string,
  jql: string,
  maxResults: number,
  onProgress?: (fetched: number, jiraTotal: number | undefined) => void
): Promise<JiraIssue[]> {
  const allIssues: JiraIssue[] = [];
  let nextPageToken: string | undefined;
  const tokens = new Set<string>();
  const keys = new Set<string>();
  const pageSize = Math.min(maxResults, 100);

  for (let page = 0; allIssues.length < maxResults; page++) {
    if (page === 1000) throw new Error("Jira search exceeded 1000 pages; narrow the JQL query and retry.");
    const remaining = maxResults - allIssues.length;
    const fetchSize = Math.min(remaining, pageSize);
    // Reuse the single source-of-truth request builder so the live fetch and
    // the --dry-run preview can never drift apart.
    const { url } = buildSearchRequest(baseUrl, jql, nextPageToken, fetchSize);

    const raw = await httpsGet(url, authHeader);
    const data = JSON.parse(raw) as JiraSearchResponse | null;
    if (!Array.isArray(data?.issues) || typeof data.isLast !== "boolean") {
      throw new Error("Jira search returned an invalid enhanced-search page; expected issues and isLast.");
    }
    if (data.issues.length > fetchSize) throw new Error("Jira search returned more issues than requested.");
    for (const issue of data.issues) {
      if (typeof issue?.key !== "string" || !issue.key.trim() || keys.has(issue.key)) {
        throw new Error("Jira search returned an invalid or repeated issue key; retry the query before importing.");
      }
      keys.add(issue.key);
    }
    if (!data.isLast) {
      if (typeof data.nextPageToken !== "string" || !data.nextPageToken.trim() || tokens.has(data.nextPageToken)) {
        throw new Error("Jira search returned a missing or repeated nextPageToken; no items were imported.");
      }
      tokens.add(data.nextPageToken);
    }
    allIssues.push(...data.issues);

    // Stream paginated progress to the caller (stderr-only). Emitted per page
    // so a large multi-page import surfaces feedback instead of looking hung.
    onProgress?.(allIssues.length, undefined);

    if (data.isLast) break;
    nextPageToken = data.nextPageToken;
  }

  return allIssues;
}

// ---------------------------------------------------------------------------
// Issue -> pm create args (pure; testable)
// ---------------------------------------------------------------------------

/** The statuses of a project, those that it registered itself included. */
export interface ProjectStatuses {
  names: readonly string[];
  /** Give the status that a text names, or nothing. */
  normalize(value: string): string | undefined;
  /** Tell whether a status ends the work. */
  isFinished(status: string): boolean;
}

/** The create arguments derived from one Jira issue. `description` carries only the
 * provenance marker, and `jiraKey`/`jiraUrl` keep the issue addressable afterwards. */
export interface IssueToItem {
  title: string;
  /** One of pm's statuses, or the one of the project that `--status-map` names. */
  status: string;
  /** Set for another finished status than `closed`, which needs a reason, too. */
  finished?: true;
  priority: PmPriority;
  type: string;
  body: string;
  tags: string[];
  deadline?: string;
  description: string;
  jiraKey: string;
  jiraUrl: string;
}

/** The per-import overrides {@link issueToItem} honors: a Jira status name → pm status
 * table and a `--map`. Both are optional. */
export interface IssueMapOptions {
  statusMap?: Record<string, string>;
  fieldMap?: FieldMap;
  statuses?: ProjectStatuses;
}

/** Convert one Jira issue into pm create arguments. The status comes from a `--map`
 * pin, else from the status name, and the status category is trusted only when the
 * name is unknown. Labels, fix versions, components, sprints and the assignee become
 * tags unless `--map` skips them. The third argument also accepts a bare status map
 * for older callers. */
export function issueToItem(
  issue: JiraIssue,
  baseUrl: string,
  optionsOrStatusMap?: IssueMapOptions | Record<string, string>
): IssueToItem {
  // Back-compat: a bare statusMap (the old 3rd arg) is still accepted.
  const mapOptions: IssueMapOptions =
    optionsOrStatusMap && ("statusMap" in optionsOrStatusMap || "fieldMap" in optionsOrStatusMap)
      ? (optionsOrStatusMap as IssueMapOptions)
      : { statusMap: optionsOrStatusMap as Record<string, string> | undefined };
  const { statusMap, fieldMap, statuses } = mapOptions;

  const tags: string[] = [];
  const addTag = (tag: string | undefined) => {
    const clean = tag?.trim();
    if (clean && !tags.includes(clean)) tags.push(clean);
  };
  if (!fieldMapSkips(fieldMap, "labels")) {
    for (const label of issue.fields.labels ?? []) addTag(label);
  }
  if (!fieldMapSkips(fieldMap, "fixversions")) {
    for (const version of issue.fields.fixVersions ?? []) addTag(version.name);
  }
  if (!fieldMapSkips(fieldMap, "components")) {
    for (const component of issue.fields.components ?? []) addTag(`component:${component.name}`);
  }
  if (!fieldMapSkips(fieldMap, "sprint", "sprints", "customfield_10020")) {
    const sprintField = issue.fields.customfield_10020;
    const sprintEntries = Array.isArray(sprintField) ? sprintField : sprintField ? [sprintField] : [];
    for (const sprint of sprintEntries) addTag(sprint.name ? `sprint:${sprint.name}` : undefined);
  }
  // Assignee → tag (so it survives without a dedicated pm field) unless --map
  // assignee=<x> pins it elsewhere or the user opts out with assignee=skip/ignore.
  if (issue.fields.assignee?.displayName && !fieldMapSkips(fieldMap, "assignee")) {
    addTag(`assignee:${issue.fields.assignee.displayName.replace(/\s+/g, "-")}`);
  }

  // Status: prefer an explicit name mapping; fall back to the statusCategory
  // bucket when the name is unrecognized. --map statuscategory=<pmStatus> pins.
  const categoryPin = fieldMap?.["statuscategory"] as PmStatus | undefined;
  const statusPin = fieldMap?.["status"] as PmStatus | undefined;
  let status: string;
  if (statusPin && PM_STATUSES.includes(statusPin)) {
    status = statusPin;
  } else if (statusMap && Object.hasOwn(statusMap, issue.fields.status.name.toLowerCase())) {
    // What the caller says about a status counts, also when it is "open".
    status = mapJiraStatus(issue.fields.status.name, statusMap);
  } else {
    const byName = mapJiraStatus(issue.fields.status.name);
    // If name resolution defaulted to "open" but the category says otherwise,
    // trust the category (covers custom workflow states).
    const byCategory = categoryPin && PM_STATUSES.includes(categoryPin)
      ? categoryPin
      : mapJiraStatusCategory(issue.fields.status.statusCategory?.key);
    status = byName === "open" && byCategory !== "open" ? byCategory : byName;
  }

  // Type: --map type=<x> / issuetype=<x> pins; else derive from Jira issuetype.
  const typePin = fieldMap?.["type"] ?? fieldMap?.["issuetype"];
  const type = typePin ?? mapJiraIssueType(issue.fields.issuetype?.name);

  const rawBody = adfToPlainText(issue.fields.description);
  const browseUrl = `${checkedJiraUrl(baseUrl)}/browse/${issue.key}`;
  return {
    title: `[${issue.key}] ${issue.fields.summary}`,
    status,
    ...(status !== "closed" && statuses?.isFinished(status) ? { finished: true as const } : {}),
    priority: mapJiraPriority(issue.fields.priority?.name),
    type,
    body: rawBody,
    tags,
    deadline: fieldMapSkips(fieldMap, "duedate") ? undefined : issue.fields.duedate ?? undefined,
    // Provenance marker lives in the description so it survives round-trips.
    description: jiraProvenance(issue.key, browseUrl),
    jiraKey: issue.key,
    jiraUrl: browseUrl,
  };
}

/** Map Jira fields to the same create options for ordinary and atomic writes.
 * A closed item names its Jira issue as the reason, because trackers require one by default.
 * The relations of the item, when planned, go in as well. */
function jiraCreateOptions(item: IssueToItem, relations?: ItemRelations): BulkItemCreateMutation["options"] {
  return {
    title: item.title,
    status: item.status,
    type: item.type,
    priority: item.priority,
    description: item.description,
    ...(item.body ? { body: item.body } : {}),
    ...(item.deadline ? { deadline: item.deadline } : {}),
    ...(item.tags.length > 0 ? { tags: item.tags.join(",") } : {}),
    ...(item.status === "closed" || item.finished ? { closeReason: `Jira issue ${item.jiraKey} closed` } : {}),
    ...(relations?.parent ? { parent: relations.parent } : {}),
    ...(relations?.dep?.length ? { dep: relations.dep } : {}),
  };
}

/** One Jira issue that the tracker refused, with the reason it gave. */
export interface ImportFailure {
  /** Jira key of the refused issue. */
  ref: string;
  op: "create";
  message: string;
}

/** Result fields that an import adds when the tracker refused issues. */
interface ImportRefusals {
  success?: false;
  failed?: number;
  failures?: ImportFailure[];
}

/** What an import did with relations: how many it wrote and left out, and at most {@link LEFT_OUT_LIMIT} of those with their reasons. Absent when the issues had none. */
export interface RelationReport {
  relations?: number;
  relations_left_out?: { count: number; relations: RelationLeftOut[] };
}

/** How many left-out relations a result names; the count is always complete. */
const LEFT_OUT_LIMIT = 20;

/** Report the relations of an import that had any. */
function relationReport(written: number, leftOut: readonly RelationLeftOut[]): RelationReport {
  if (written + leftOut.length === 0) return {};
  return { relations: written, relations_left_out: { count: leftOut.length, relations: leftOut.slice(0, LEFT_OUT_LIMIT) } };
}

/**
 * Create the issues that no local item represents yet, one by one. A refused
 * issue does not stop the others; it is logged and returned with its reason.
 * Throws with every reason when all issues were refused. The created ones are
 * added to `created` one by one, so the caller has them even then.
 */
async function createPmItems(
  persistence: JiraPersistence, items: Iterable<AtomicIssue>, existing: ReadonlySet<string>, created: CreatedIssue[], logPrefix: string,
): Promise<{ refusals: ImportRefusals; note: string }> {
  const represented = new Set(existing);
  const failures: ImportFailure[] = [];
  let total = 0;
  for (const { issue, item } of items) {
    total++;
    if (represented.has(item.jiraUrl)) continue;
    try {
      created.push({ issue, id: (await persistence.create(jiraCreateOptions(item))).item.id });
      represented.add(item.jiraUrl);
    } catch (error) {
      const { message } = error as Error;
      console.error(`${logPrefix}Failed to create item for ${item.jiraKey}: ${message}`);
      failures.push({ ref: item.jiraKey, op: "create", message });
    }
  }
  const failed = failures.length;
  if (!failed) return { refusals: {}, note: "" };
  if (failed === total) {
    throw createCommandError([`No Jira issue was imported, ${failed} failed.`, ...failures.map(({ ref, message }) => `${ref}: ${message}`)].join("\n"));
  }
  return { refusals: { success: false, failed, failures }, note: `, ${failed} failed` };
}

/**
 * Import issues one by one and then write the relations of the items that were
 * created. That happens also when an issue stopped the import, because the next
 * import finds these items and leaves them alone.
 */
async function importOrdinaryItems(
  persistence: JiraPersistence, items: Iterable<AtomicIssue>, local: AtomicLocal, baseUrl: string,
  registry: RelationshipKindRegistry, fieldMap: FieldMap | undefined, logPrefix: string,
): Promise<{ created: number; relations: number; leftOut: RelationLeftOut[]; refusals: ImportRefusals; note: string }> {
  const created: CreatedIssue[] = [];
  const writeAll = async () => {
    const { edges, leftOut } = planItemRelations(created, (url) => local.byUrl.get(url), baseUrl, registry, fieldMap);
    return { relations: await writeRelations(persistence, edges, created, leftOut, logPrefix), leftOut };
  };
  let made: Awaited<ReturnType<typeof createPmItems>>;
  try { made = await createPmItems(persistence, items, local.urls, created, logPrefix); }
  catch (error) {
    await writeAll();
    throw error;
  }
  return { created: created.length, ...await writeAll(), ...made };
}

/**
 * Write the relations of the items this import created, one update per item.
 * When pm refuses them together, each relation is written on its own, so that
 * only those pm refuses are left out: the item and its other relations stay.
 * Returns how many relations were written.
 */
async function writeRelations(
  persistence: JiraPersistence, edges: readonly RelationEdge[], created: readonly CreatedIssue[], leftOut: RelationLeftOut[], logPrefix: string,
): Promise<number> {
  /** Write some relations of one item. Returns the reason when pm refuses them. */
  const write = async (id: string, own: readonly RelationEdge[]): Promise<string | undefined> => {
    try {
      for (const options of relationOptions(own).values()) await persistence.update(id, options);
      return undefined;
    } catch (error) { return (error as Error).message; }
  };
  let written = 0;
  for (const { issue: { key }, id } of byIssueKey(created)) {
    const own = edges.filter(({ holder }) => holder === key);
    if (await write(id, own) === undefined) { written += own.length; continue; }
    for (const edge of own) {
      const refusal = await write(id, [edge]);
      if (refusal === undefined) { written++; continue; }
      console.error(`${logPrefix}Left out the relation "${edge.relation}" of ${key} to ${edge.other}: ${refusal}`);
      leftOut.push({ key, other: edge.other, relation: edge.relation, reason: "refused by pm" });
    }
  }
  return written;
}

// ---------------------------------------------------------------------------
// Atomic import (pm-cli >= 2026.7.20 commitItemMutations)
//
// `pm jira import --atomic` commits ALL imported creates in ONE
// crash-recoverable, workspace-writer-locked transaction via the official
// high-level SDK helper `commitItemMutations`. Ordinary failures request delete
// compensation; an error alone cannot prove that compensation completed.
// An interrupted run resumes on re-invocation because
// the transaction id and per-create ids are derived deterministically from
// the imported content (same issues => same ids => resume, never duplicate).
// ---------------------------------------------------------------------------

/**
 * Stable transaction-id prefix for pm-jira atomic imports. Prefixed so a
 * jira transaction id never collides with one derived by another importer
 * (e.g. pm-csv's `csv-import-<hash>`).
 */
const ATOMIC_TX_PREFIX = "jira-import-";

/**
 * The bound `commitItemMutations` signature the atomic path calls. Resolved
 * once per process via a dynamic `import("@unbrained/pm-cli/sdk")`; injectable
 * through {@link ImportRunOptions.commitItemMutations} for tests.
 */
type CommitItemMutations = (
  options: CommitItemMutationsOptions,
) => Promise<CommitItemMutationsResult>;

/**
 * Cached resolved SDK `commitItemMutations`. `null` means a prior resolution
 * attempt failed in this process and is not retried (each CLI invocation is a
 * fresh process, so this is safe).
 */
let cachedCommitItemMutations: CommitItemMutations | null | undefined;

/**
 * Clear the cached `commitItemMutations` resolution.
 *
 * NOT PART OF THE SUPPORTED API. Paired with
 * `__setPmSdkImporterForTests` in `sdk-importer.ts`: swapping the loader is
 * only observable once the cache keyed on the previous loader is dropped.
 */
export function __resetCommitItemMutationsCacheForTests(): void {
  cachedCommitItemMutations = undefined;
}

/**
 * Assert a dynamically-resolved `@unbrained/pm-cli/sdk` export is callable,
 * throwing the shared, friendly {@link createCommandError} (USAGE) when the installed
 * SDK is too old to provide it. Centralizing this guard keeps the check and the
 * upgrade message identical across every --atomic SDK dependency
 * (`commitItemMutations`, `normalizeItemId`, `readSettings`) so the copies can
 * never drift, and stops missing exports falling through to a raw `TypeError`.
 */
function assertSdkFunction<F>(fn: unknown, exportName: string): F {
  if (typeof fn !== "function") {
    throw createCommandError(
      `--atomic requires @unbrained/pm-cli>=2026.7.20 with the commitItemMutations SDK primitive, but the installed SDK does not export ${exportName} as a function. Upgrade @unbrained/pm-cli to >=2026.7.20.`,
      EXIT_CODE.USAGE,
    );
  }
  return fn as F;
}

/**
 * Dynamically resolve the SDK `commitItemMutations` helper, throwing a clear,
 * actionable {@link createCommandError} when the installed @unbrained/pm-cli is too
 * old to export it (requires >=2026.7.20). Mirrors pm-csv's
 * `resolveCommitWorkspaceTransaction` UX. The resolved function is cached at
 * module scope so repeated --atomic calls don't re-import the SDK.
 *
 * `importSdk` is an injection seam for tests: when supplied, the module-level
 * cache is bypassed and the SAME import-failure / not-a-function guards run
 * against the injected module, so both error branches are unit-testable
 * without an actual old SDK on disk. Production always uses the default
 * (cached) dynamic import.
 */
export async function resolveCommitItemMutations(
  importSdk?: () => Promise<Partial<PmSdkModule>>,
): Promise<CommitItemMutations> {
  if (importSdk) {
    let mod: Partial<PmSdkModule>;
    try {
      mod = await importSdk();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw createCommandError(
        `--atomic requires @unbrained/pm-cli>=2026.7.20 with the commitItemMutations SDK primitive, but the SDK could not be imported: ${msg}. Install or upgrade @unbrained/pm-cli.`,
        EXIT_CODE.USAGE,
      );
    }
    return assertSdkFunction<CommitItemMutations>(
      mod.commitItemMutations,
      "commitItemMutations",
    );
  }
  if (cachedCommitItemMutations === null) {
    throw createCommandError(
      "--atomic requires @unbrained/pm-cli>=2026.7.20 with the commitItemMutations SDK primitive, but it could not be resolved (a prior attempt in this process failed). Ensure @unbrained/pm-cli is installed and up to date.",
      EXIT_CODE.USAGE,
    );
  }
  if (cachedCommitItemMutations) return cachedCommitItemMutations;
  return loadCommitItemMutations();
}

/** Resolve on a cache miss, recording either the SDK function or a failed attempt. */
async function loadCommitItemMutations(): Promise<CommitItemMutations> {
  let mod: PmSdkModule;
  try {
    mod = await importPmSdk();
  } catch (err: unknown) {
    cachedCommitItemMutations = null;
    const msg = err instanceof Error ? err.message : String(err);
    throw createCommandError(
      `--atomic requires @unbrained/pm-cli>=2026.7.20 with the commitItemMutations SDK primitive, but the SDK could not be imported: ${msg}. Install or upgrade @unbrained/pm-cli.`,
      EXIT_CODE.USAGE,
    );
  }
  let commit: CommitItemMutations;
  try {
    commit = assertSdkFunction<CommitItemMutations>(
      mod.commitItemMutations,
      "commitItemMutations",
    );
  } catch (err: unknown) {
    // Poison the cache so a later --atomic call in this process short-circuits
    // to the "prior attempt failed" guard instead of re-importing the old SDK.
    cachedCommitItemMutations = null;
    throw err;
  }
  cachedCommitItemMutations = commit;
  return commit;
}

/**
 * Derive a stable, resumable transaction id from the exact content being
 * imported: the ordered list of Jira issue keys plus the JQL/project that
 * scoped them. `jira-import-<sha1(jql \x1f sortedKeys)>` (12 hex chars).
 *
 * Folding the content (not just the project) into the id means: re-running
 * the SAME import after a crash keeps the same id (resumes from the durable
 * journal, no duplicates), while a DIFFERENT set of issues yields a fresh id
 * (a new import, never a stale skip). Mirrors pm-csv's
 * `deriveTransactionId`/`fingerprintContent` derivation.
 */
export function deriveAtomicTransactionId(
  jql: string,
  issueKeys: readonly string[],
): string {
  // Sort the keys before hashing so the id is INDEPENDENT of Jira's result
  // ordering — Jira does not guarantee a stable order without an explicit
  // ORDER BY, so a crash + retry can re-fetch the same issues in a different
  // sequence. Hashing sorted keys keeps "same issues => same transactionId =>
  // resume" true regardless of fetch order (the crash-recovery contract).
  const sortedKeys = [...issueKeys].sort();
  const hash = createHash("sha1")
    .update(jql)
    .update("\x1f") // unit-separator between scope and content
    .update(JSON.stringify(sortedKeys))
    .digest("hex")
    .slice(0, 12);
  return `${ATOMIC_TX_PREFIX}${hash}`;
}

/**
 * Build one {@link BulkItemCreateMutation} for an imported issue.
 *
 * Each create gets a STABLE, transaction-owned id derived deterministically
 * from `(transactionId, jiraKey)` so a retried transaction resumes instead of
 * duplicating: `normalizeItemId("jira-tx-<sha1(transactionId)[:8]>-<sanitizedKey>", prefix)`.
 * The id is keyed on the Jira issue KEY (globally unique + stable per issue),
 * NOT the positional index — otherwise a crash + retry that re-fetches the
 * same issues in a DIFFERENT order (Jira gives no stable order without
 * ORDER BY) would map the same issue to a different index => a different id =>
 * a duplicate create instead of a resume. Jira guarantees unique keys, so the
 * sanitized key is structurally unique within a batch; the content-derived
 * transactionId prefix scopes ids to this import. `normalizeItemId` lowercases
 * the input and prepends the normalized prefix when absent, so the token
 * (already lowercase) round-trips deterministically. The `options` bag mirrors
 * the exact `pm create` flags the non-atomic path uses
 * (title/type/status/priority/description/body/deadline/tags), plus the planned
 * relations so that they are part of the same transaction.
 */
export function buildAtomicCreateMutation(
  item: IssueToItem,
  jiraKey: string,
  transactionId: string,
  idPrefix: string,
  normalizeItemId: (input: string, prefix: string) => string,
  relations?: ItemRelations,
): BulkItemCreateMutation {
  // Short, stable digest of the whole transaction id; the sanitized Jira key
  // suffix (appended below) is what guarantees a stable, distinct id per issue
  // regardless of the order Jira returns results in.
  const txToken = createHash("sha1")
    .update(transactionId)
    .digest("hex")
    .slice(0, 8);
  // Jira keys are [A-Z][A-Z0-9]+-<n>; lowercase + collapse any stray
  // non-alphanumerics so the token is a valid, stable id component.
  const keyToken = jiraKey.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const id = normalizeItemId(`jira-tx-${txToken}-${keyToken}`, idPrefix);
  return { op: "create", id, options: jiraCreateOptions(item, relations) };
}

/** The relations planned for an atomic import: the created issues in an order that creates every target first, and the options of each of them. */
export interface AtomicRelationPlan {
  order: readonly AtomicIssue[];
  edges: readonly RelationEdge[];
  options: ReadonlyMap<string, ItemRelations>;
}

/**
 * Commit every imported create in one atomic, crash-recoverable transaction
 * via the official `commitItemMutations` SDK helper. Failures request delete
 * compensation; interruptions retain applied work for recovery. Diagnostics
 * never infer successful rollback from an exception alone. Returns the count
 * of items committed by
 * this attempt (already-applied steps from a prior interrupted run are
 * resumed, not double-counted). Throws createCommandError (USAGE) when the SDK
 * cannot be resolved.
 */
export async function importJiraAtomic(
  pmRoot: JiraPersistenceTarget,
  jql: string,
  filtered: readonly { issue: JiraIssue; item: IssueToItem }[],
  opts: ImportRunOptions,
): Promise<{ created: number; recovered: boolean; transactionId: string }> {
  const persistence = bindJiraPersistence(pmRoot);
  const issueKeys = filtered.map(({ issue }) => issue.key);
  const transactionId = opts.atomicTransactionId ?? deriveAtomicTransactionId(jql, issueKeys);
  const author = opts.atomicAuthor ?? persistence.invocationAuthor ?? "pm-jira";
  try {
    if (filtered.length === 0) throw new TypeError("Atomic Jira import requires at least one create.");
    validateWorkspaceTransactionIdentity({ pmRoot: persistence.pmRoot, transactionId, author });
  } catch (error) {
    throw createCommandError(`Atomic Jira import validation failed: ${String(error)}`, EXIT_CODE.USAGE);
  }

  // The complete local read already loaded the SDK in this process and refused
  // a missing one with a recovery hint before any writes, so the id helpers
  // reuse that module instead of re-mapping an import failure here.
  let sdkHelpers: PmSdkModule | undefined;
  /** Keep the successfully loaded SDK module for the sequential capability checks. */
  const getSdk = (): Promise<PmSdkModule> => sdkHelpers
    ? Promise.resolve(sdkHelpers)
    : importPmSdk().then(loaded => {
      sdkHelpers = loaded;
      return loaded;
    });
  const normalizeItemId: (input: string, prefix: string) => string =
    opts.normalizeItemId ??
    assertSdkFunction<(input: string, prefix: string) => string>(
      (await getSdk()).normalizeItemId,
      "normalizeItemId",
    );
  // Preserve the existing fail-fast SDK capability guard before the settings fallback.
  if (!opts.readSettings) assertSdkFunction((await getSdk()).readSettings, "readSettings");
  const readSettings = opts.readSettings
    ? () => opts.readSettings!(persistence.pmRoot)
    : () => persistence.readSettings();

  let idPrefix = "pm-";
  try {
    const settings = await readSettings();
    if (settings?.id_prefix) idPrefix = settings.id_prefix.toString();
  } catch {
    // Settings unreadable: fall back to the default prefix so the atomic path
    // still works (the non-atomic path never reads settings either).
  }

  const mutations: BulkItemMutation[] = (opts.relations?.order ?? filtered).map(({ issue, item }) =>
    buildAtomicCreateMutation(item, issue.key, transactionId, idPrefix, normalizeItemId, opts.relations?.options.get(issue.key)),
  );

  const result = await commitAtomicCreates(persistence, transactionId, author, mutations, opts.commitItemMutations);
  return { created: Object.keys(result?.results ?? {}).length, recovered: Boolean(result?.recovered), transactionId };
}

/** Submit an exact ordered plan and distinguish interruption from uncertain compensation. */
async function commitAtomicCreates(
  persistence: JiraPersistence,
  transactionId: string,
  author: string,
  mutations: BulkItemMutation[],
  override?: CommitItemMutations,
  onTransition?: CommitItemMutationsOptions["onTransition"],
): Promise<CommitItemMutationsResult> {
  let result: CommitItemMutationsResult;
  try {
    result = await persistence.commitWithHost({
      transactionId, author, mutations, createCompensation: "delete", onTransition,
    }, resolveCommitItemMutations, override);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const outcome = err instanceof WorkspaceTransactionInterruptedError
      ? "was interrupted; applied creates may remain. Retry the same input to resume"
      : "did not complete; rollback is not confirmed. Inspect the SDK transaction journal before retrying";
    throw createCommandError(
      `Atomic Jira import ${outcome}. Transaction id: ${transactionId}. Underlying error: ${msg}`,
      EXIT_CODE.GENERIC_FAILURE,
    );
  }

  return result;
}

// Shared import core for `pm jira sync` and `pm jira import`, including
// the atomic and preview modes of the legacy `jira-sync` importer.
// Build the exact Jira search GET request that an import WOULD issue. Pure +
// offline-testable; used both by the live fetch and by --dry-run preview.
/**
 * The exact Jira search GET request an import issues.
 *
 * Pure data; built by {@link buildSearchRequest} and used by both the live
 * fetch and the `--dry-run` preview.
 */
export interface JiraSearchRequest {
  /** Always `GET`. */
  method: "GET";
  /** Fully-built search URL with encoded JQL and field projection. */
  url: string;
  /** The comma-separated `fields` projection requested. */
  fields: string;
}

const SEARCH_FIELDS =
  "summary,description,status,priority,labels,components,assignee,duedate,fixVersions,issuetype,customfield_10020,parent,issuelinks,attachment,comment";

// Count attachments + comments on a fetched issue. pm-jira imports neither, so
// the importer surfaces these counts to STDERR as a transparency note (it
// prevents a silent expectation of data that was dropped). Pure + testable.
/**
 * Counts of attachments and comments on a fetched issue.
 *
 * pm-jira imports neither; the importer surfaces these counts to STDERR as a
 * transparency note so dropped data is never silently expected.
 */
export interface IssueExtras {
  /** Number of attachments on the issue. */
  attachments: number;
  /** Number of comments on the issue. */
  comments: number;
  /** True when either count is non-zero. */
  hasExtras: boolean;
}

/** Count the attachments and comments of an issue; `hasExtras` spares the caller the
 * comparison. The comment total is preferred over the length of the returned page. */
export function countIssueExtras(issue: JiraIssue): IssueExtras {
  const attachments = Array.isArray(issue.fields.attachment)
    ? issue.fields.attachment.length
    : 0;
  const c = issue.fields.comment;
  const comments = typeof c?.total === "number"
    ? c.total
    : Array.isArray(c?.comments)
      ? c!.comments!.length
      : 0;
  return { attachments, comments, hasExtras: attachments > 0 || comments > 0 };
}

/** Build an enhanced Cloud request, encoding the opaque cursor without offsets. */
export function buildSearchRequest(
  baseUrl: string,
  jql: string,
  nextPageToken: string | undefined,
  maxResults: number
): JiraSearchRequest {
  const url =
    `${jiraPlanBase(baseUrl)}/rest/api/3/search/jql` +
    `?jql=${encodeURIComponent(jql)}` +
    `&fields=${encodeURIComponent(SEARCH_FIELDS)}` +
    (nextPageToken === undefined ? "" : `&nextPageToken=${encodeURIComponent(nextPageToken)}`) +
    `&maxResults=${Math.min(maxResults, 100)}`;
  return { method: "GET", url, fields: SEARCH_FIELDS };
}

/**
 * Internal options for {@link runImport}. Extends the public dry-run/status
 * knobs with opt-in atomic-import controls and test seams. The atomic seams
 * (commitItemMutations / readSettings / normalizeItemId / issues) are NOT CLI
 * flags: they let tests inject a fake commit coordinator or a pre-fetched
 * issue set so the atomic path is exercised without the Jira network.
 */
export interface ImportRunOptions {
  dryRun?: boolean;
  statusFilter?: string;
  /** Import all creates atomically via commitItemMutations (pm-cli >=2026.7.20). */
  atomic?: boolean;
  /** Journal author for an explicit or standalone coordinator. A host batch uses its invocation actor. */
  atomicAuthor?: string;
  /** Stable original issue-set identity retained while excluding prior imports. */
  atomicTransactionId?: string;
  /** Test seam: inject the commit coordinator (skips SDK resolution). */
  commitItemMutations?: CommitItemMutations;
  /** Test seam for the low-level importJiraAtomic settings read. */
  readSettings?: (pmRoot: string) => Promise<{ id_prefix?: string }>;
  /** Test seam for low-level importJiraAtomic ID normalization. */
  normalizeItemId?: (input: string, prefix: string) => string;
  /**
   * Test seam: a pre-fetched issue set. When set, the live Jira fetch (and
   * credential resolution) is skipped entirely so the atomic path can be
   * exercised offline against a real tracker.
   */
  issues?: JiraIssue[];
  /** Relations already planned for the atomic creates, in an order that creates every target before the item that refers to it. */
  relations?: AtomicRelationPlan;
}

/**
 * Fetch and map a bounded Jira Cloud query, then import the selected PM items.
 * Dry runs only describe the initial request and require no credentials.
 * Cursor-chain failures occur before writes. Atomic mode commits the mapped
 * set through the SDK; an empty set succeeds without creating a transaction.
 * Sequential mode retains its per-item error reporting and partial success.
 *
 * @param options - CLI/importer options, with credentials read from the environment.
 * @param pmRoot - Destination path or binding, pinned before fetching and read after mapping.
 * @param opts - Import controls and explicitly injected test dependencies.
 * @returns The dry-run request or import counts and optional transaction receipt.
 */
export async function runImport(
  options: Record<string, unknown>,
  pmRoot: JiraPersistenceTarget,
  opts: ImportRunOptions = {},
) {
  return runImportWithEnv(options, pmRoot, opts, process.env);
}

/** Read the statuses of the project that an import writes to. */
async function projectStatuses(persistence: JiraPersistence): Promise<ProjectStatuses> {
  const { normalizeStatusInput, resolveRuntimeStatusRegistry } = await importPmSdk();
  const registry = resolveRuntimeStatusRegistry((await persistence.readSettings()).schema);
  return {
    names: [...registry.by_id.keys()],
    normalize: (value) => normalizeStatusInput(value, registry),
    isFinished: (status) => registry.terminal_statuses.has(status),
  };
}

/** Read the import scope and mappings shared by the modern and legacy adapters. A preview reads no tracker, so it only names the targets of the map. */
async function readImportScope(options: Record<string, unknown>, persistence: JiraPersistence, preview = false) {
  const map = readStringOption(options, "status-map");
  // Only a map can name a status of the project's own.
  const statuses = map === undefined || preview ? undefined : await projectStatuses(persistence);
  return {
    unchecked: preview && map ? [...statusMapEntries(map)].map(({ target }) => target) : [],
    statuses,
    project: readStringOptionAliased(options, "project", "project-key"),
    customJql: readStringOption(options, "jql"),
    maxResults: readNumberOption(options, "max-results") ?? 500,
    statusMap: statuses && parseStatusMap(map, statuses),
    fieldMap: parseFieldMap(readStringOptionAliased(options, "map", "field-map")),
  };
}

/** Run the shared import with the selected command's credential environment. */
async function runImportWithEnv(
  options: Record<string, unknown>,
  pmRoot: JiraPersistenceTarget,
  opts: ImportRunOptions,
  env: NodeJS.ProcessEnv,
) {
  options = parseJiraOptions(options);
  const persistence = bindJiraPersistence(pmRoot);
  const dryRun = opts.dryRun ?? readBooleanOption(options, "dry-run");
  const { project, customJql, maxResults, statusMap, fieldMap, statuses, unchecked } = await readImportScope(options, persistence, dryRun);
  const atomic = opts.atomic ?? readBooleanOption(options, "atomic");
  const statusFilter = resolveStatusFilter(opts.statusFilter ?? readStringOption(options, "status"));

  if (!project && !customJql) {
    throw createCommandError(
      "Provide either --project <KEY> or --jql <query> to specify which issues to import.",
      EXIT_CODE.USAGE
    );
  }

  const jql = buildJql(readJqlFilters(options));
  const projectLabel = project ?? "custom-jql";

  // --dry-run makes NO network call: it prints the JQL + the exact GET request
  // the importer would issue, then returns. This is the offline-testable path,
  // so it must NOT require credentials — only a base URL to shape the endpoint
  // (from --host or JIRA_BASE_URL, else a placeholder). Mirrors the exporter's
  // offline --dry-run, and keeps the preflight gate's "skip dry-run" correct.
  if (dryRun) {
    const dryRunBaseUrl = readStringOption(options, "host") ??
      (env["JIRA_BASE_URL"]?.trim() || JIRA_PREVIEW_BASE);
    const request = buildSearchRequest(dryRunBaseUrl, jql, undefined, maxResults);
    console.error(`[dry-run] No network call will be made.`);
    console.error(`[dry-run] JQL: ${jql}`);
    console.error(`[dry-run] Would ${request.method} ${request.url}`);
    console.error(`[dry-run] Up to ${maxResults} issues would be imported as pm items.`);
    if (unchecked.length > 0) console.error(`[dry-run] The import checks the targets of --status-map against the statuses of the project: ${unchecked.join(", ")}.`);
    return {
      success: true,
      dryRun: true,
      jql,
      request,
      maxResults,
      project: projectLabel,
      atomic,
      ...(statusFilter.raw ? { statusFilter: statusFilter.raw, statusFilterMode: statusFilter.mode } : {}),
      ...(statusFilter.pmStatus ? { pmStatusFilter: statusFilter.pmStatus } : {}),
    };
  }

  // Live import: resolve creds now (throws a structured createCommandError if any are
  // missing). The preflight gate normally aborts earlier with a clearer message,
  // but resolveCreds remains the authoritative guard for direct/importer entry.
  // When a pre-fetched issue set is injected (test seam), skip cred resolution
  // and the live fetch entirely so the atomic path is exercisable offline.
  let creds: JiraCreds | undefined;
  let issues: JiraIssue[];
  if (opts.issues) {
    issues = opts.issues;
    // A base URL is only needed to build the per-issue browse URL; use the
    // configured host/env or a placeholder so issueToItem stays pure offline.
    const seamBaseUrl = checkedJiraUrl(
      readStringOption(options, "host") ??
      (env["JIRA_BASE_URL"]?.trim() || "https://example.atlassian.net")
    );
    creds = { baseUrl: seamBaseUrl, email: "", token: "", authHeader: "" };
  } else {
    creds = resolveCreds(options, env);
    console.error(`Fetching issues from Jira... (JQL: ${jql})${atomic ? " (atomic)" : ""}`);
    try {
      issues = await fetchAllJiraIssues(
        creds.baseUrl,
        creds.authHeader,
        jql,
        maxResults,
        // Per-page progress to STDERR for large paginated imports. Additive:
        // does not touch the stdout/json contract.
        (fetched, jiraTotal) =>
          console.error(formatImportProgress(fetched, jiraTotal, maxResults))
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      let exitCode: number;
      if (/error 404/i.test(msg)) {
        exitCode = EXIT_CODE.NOT_FOUND;
      } else if (/HTTP 401|HTTP 403|authentication failed|authorization failed/i.test(msg)) {
        exitCode = EXIT_CODE.USAGE;
      } else {
        exitCode = EXIT_CODE.GENERIC_FAILURE;
      }
      throw createCommandError(`Failed to fetch issues from Jira: ${msg}`, exitCode);
    }
  }

  console.error(`Fetched ${issues.length} issues from Jira`);

  // Transparency: attachments + comments are NOT imported. Surface their
  // presence so a user never silently expects that data to have come across.
  let extraAttachments = 0;
  let extraComments = 0;
  let issuesWithExtras = 0;
  for (const issue of issues) {
    const extras = countIssueExtras(issue);
    if (extras.hasExtras) {
      issuesWithExtras++;
      extraAttachments += extras.attachments;
      extraComments += extras.comments;
    }
  }
  if (issuesWithExtras > 0) {
    console.error(
      `Note: ${issuesWithExtras} issue(s) carry ${extraAttachments} attachment(s) and ` +
        `${extraComments} comment(s) that are NOT imported (pm-jira imports title/body/status/labels only).`
    );
  }

  const baseUrl = creds.baseUrl; // creds is assigned in every branch above
  const mapped = issues.map((issue) => ({
    issue,
    item: issueToItem(issue, baseUrl, { statusMap, fieldMap, statuses }),
  }));

  if (statusFilter.mode === "pm" && statusFilter.raw && statusFilter.pmStatus) {
    if (normalizeStatusAliasKey(statusFilter.raw) !== statusFilter.pmStatus) {
      console.error(
        `Interpreting --status "${statusFilter.raw}" as pm status "${statusFilter.pmStatus}".`
      );
    }
  } else if (statusFilter.mode === "jira" && statusFilter.raw) {
    console.error(
      `Using Jira status "${statusFilter.raw}" as a server-side JQL filter (no pm-status post-filter).`
    );
  }

  /** The name that the project has for a status, when the map made it known. */
  const named = (status: string): string => statuses?.normalize(status) ?? status;
  const filtered = statusFilter.pmStatus
    ? mapped.filter(({ item }) => named(item.status) === named(statusFilter.pmStatus!))
    : mapped;

  if (statusFilter.pmStatus && filtered.length !== mapped.length) {
    console.error(`Filtered to ${filtered.length} issues with pm status "${statusFilter.pmStatus}"`);
  }

  const local = indexJiraItems(await readPmItems(persistence));
  const registry = (await importPmSdk()).resolveWorkspaceRelationshipKindRegistry();
  let created = 0;
  let relations = 0;
  let leftOut: RelationLeftOut[] = [];
  let refusals: ImportRefusals = {};
  let note = "";
  let atomicTransactionId: string | undefined;
  if (atomic && filtered.length > 0) {
    ({ created, relations, leftOut, transactionId: atomicTransactionId } = await reconcileAtomicImport(persistence, jql, filtered, local, baseUrl, registry, fieldMap, opts));
  } else {
    ({ created, relations, leftOut, refusals, note } = await importOrdinaryItems(persistence, filtered, local, baseUrl, registry, fieldMap, ""));
  }

  const summary = `Imported ${created} issues from Jira ${projectLabel}${note}`;
  console.error(summary);
  return {
    success: true,
    ...refusals,
    synced: created,
    imported: created,
    total: filtered.length,
    ...relationReport(relations, leftOut),
    project: projectLabel,
    ...(atomic ? { atomic: true } : {}),
    ...(atomicTransactionId ? { transactionId: atomicTransactionId } : {}),
    summary,
  };
}

// ---------------------------------------------------------------------------
// Export core — render pm items as Jira-create payloads
// ---------------------------------------------------------------------------

interface PmItem {
  id?: string;
  title?: string;
  status?: string;
  body?: string;
  description?: string;
  tags?: string[];
  priority?: number;
  type?: string;
  jira_url?: string;
}

/** Reverse type map: pm item type -> Jira issue type name, for export. An override
 * from `--map` wins; otherwise Bug stays Bug, Feature, Epic and Story become Story, and
 * every other or missing type becomes Task. */
export function mapPmTypeToJira(pmType: string | undefined, override?: string): string {
  if (override) return override;
  const t = (pmType ?? "").toLowerCase();
  if (t === "bug") return "Bug";
  if (t === "feature" || t === "epic" || t === "story") return "Story";
  return "Task";
}

/** Canonical recovery read used when local completeness cannot be established. */
const COMPLETE_READ_RECOVERY = "Repair the tracker or install @unbrained/pm-cli >=2026.10.4, then retry. "
  + "Inspect with: pm list --all --full --include-body --strict-read --no-truncate "
  + "--output-budget unbounded --output-limit unbounded --json.";

/**
 * Certify an unknown whole-corpus result with the public SDK, then validate
 * every field consumed by Jira payload construction and provenance matching.
 * The SDK certificate validates identifiers and receipts; it does not validate
 * the remaining item fields. No plan or write may consume an unchecked row.
 *
 * @param candidate - Complete-list answer to verify before using any item.
 * @returns Full, intact item rows including terminal work.
 */
export async function certifyPmItems(candidate: unknown): Promise<PmItem[]> {
  try {
    const sdk = await importPmSdk();
    const result = sdk.certifyCompleteListResult(candidate);
    if (result.filters.include_body !== true) {
      throw new Error("Local read did not prove that bodies were included.");
    }
    for (const item of result.items) {
      const row: Record<string, unknown> = item;
      for (const field of ["title", "status", "type"]) {
        if (typeof row[field] !== "string" || !row[field].trim()) {
          throw new Error(`Malformed local item: ${field} must be a non-empty string.`);
        }
      }
      if (typeof row.body !== "string") {
        throw new Error("Malformed local item: body must be a string.");
      }
      for (const field of ["description", "jira_key", "jira_url"]) {
        if (row[field] !== undefined && typeof row[field] !== "string") {
          throw new Error(`Malformed local item: ${field} must be a string.`);
        }
      }
      if (row.tags !== undefined && (!Array.isArray(row.tags) || row.tags.some(tag => typeof tag !== "string"))) {
        throw new Error("Malformed local item: tags must be a string array.");
      }
      if (row.priority !== undefined && (!Number.isInteger(row.priority) || Number(row.priority) < 0 || Number(row.priority) > 4)) {
        throw new Error("Malformed local item: priority must be an integer from 0 to 4.");
      }
    }
    return result.items;
  } catch (error) {
    throw createCommandError(`Cannot certify complete local items: ${String(error)} ${COMPLETE_READ_RECOVERY}`);
  }
}

/**
 * Read the full tracker through the invocation client or a standalone SDK
 * read with extensions disabled and no page limit. The public SDK enforces
 * strict source reads and attaches a whole-corpus certificate; revalidation
 * also checks the fields this integration consumes before any writes.
 *
 * @param pmRoot - Explicit tracker root supplied by the host.
 * @returns Certified item rows with bodies and all lifecycle states.
 */
export async function readPmItems(pmRoot: JiraPersistenceTarget): Promise<PmItem[]> {
  let candidate: unknown;
  try {
    candidate = await bindJiraPersistence(pmRoot).readComplete();
  } catch (error) {
    throw createCommandError(`Cannot read complete local items: ${String(error)} ${COMPLETE_READ_RECOVERY}`);
  }
  return certifyPmItems(candidate);
}

/** Index every certified local ID and validated upstream identity, including terminal items. */
function indexJiraItems(items: readonly PmItem[]) {
  const ids = new Map<string, string | undefined>();
  const urls = new Set<string>();
  const byUrl = new Map<string, string>();
  for (const item of items) {
    const url = item.jira_url === undefined
      ? extractJiraKey(item.description)?.url ?? extractJiraKey(item.body)?.url
      : checkedJiraUrl(item.jira_url);
    const id = item.id!;
    ids.set(id, url);
    if (url) {
      urls.add(url);
      // The first item with a Jira identity is the one a relation points to.
      if (!byUrl.has(url)) byUrl.set(url, id);
    }
  }
  return { ids, urls, byUrl };
}

/** Index the SDK's durable create results by target, using the journal's exact step IDs. */
function recordedCreateSteps(journal: Awaited<ReturnType<JiraPersistence["transaction"]>>) {
  const result = new Map<string, string>();
  for (const [step, outcome] of Object.entries(journal?.results ?? {})) {
    if (outcome && typeof outcome === "object" && !Array.isArray(outcome) && outcome.op === "create" && typeof outcome.id === "string") {
      result.set(outcome.id, step);
    }
  }
  return result;
}

/** Read-only refusal: do not advertise SDK rollback for a plan that was never submitted. */
function atomicConflict(transactionId: string, reason: string): never {
  throw createCommandError(`Atomic Jira import refused transaction ${transactionId}: ${reason}`, EXIT_CODE.GENERIC_FAILURE);
}

type AtomicIssue = { issue: JiraIssue; item: IssueToItem };
type AtomicTarget = { entry: AtomicIssue; mutation: BulkItemCreateMutation; id: string };
type AtomicJournal = Awaited<ReturnType<JiraPersistence["transaction"]>>;
type AtomicLocal = ReturnType<typeof indexJiraItems>;

/** Recognize only successors fenced by this adapter, not arbitrary retired transactions. */
const JIRA_COMPENSATION_RETRY = "Jira import retry after create compensation";

/** Order issues by key, independent of fetch order and locale. */
function byIssueKey<T extends { issue: JiraIssue }>(issues: readonly T[]): T[] {
  return [...issues].sort((a, b) => a.issue.key < b.issue.key ? -1 : Number(a.issue.key > b.issue.key));
}

/**
 * Give a rebuilt create the relations that its journal recorded, when they are
 * among those planned now: an older version recorded none, and an issue that
 * was missing then can be in the tracker now. A recorded relation that Jira no
 * longer has is a different plan. An older plan can also lack the reason of a
 * closed item.
 */
function asRecorded(saved: unknown, mutation: BulkItemCreateMutation): BulkItemCreateMutation {
  const { parent, dep, ...own } = mutation.options as Record<string, unknown> & ItemRelations;
  const recorded = Object((saved as Partial<BulkItemCreateMutation>).options) as ItemRelations;
  const relations = {
    ...(parent !== undefined && recorded.parent === parent ? { parent } : {}),
    ...(recorded.dep?.every((entry) => dep?.includes(entry)) ? { dep: recorded.dep } : {}),
  };
  const { closeReason: _reason, ...earlier } = own;
  const candidates = [own, earlier].map((options) => ({ ...mutation, options: { ...options, ...relations } }) as BulkItemCreateMutation);
  return candidates.find((candidate) => isDeepStrictEqual(saved, candidate)) ?? mutation;
}

/**
 * Treat the public status receipt's retained plan as data, not write input.
 * Project the ordered SDK items back onto the freshly mapped request. Refuse
 * unrecognized or missing plans and never bypass SDK coordinator validation.
 */
function exactRetryTargets(
  transactionId: string, journal: NonNullable<AtomicJournal>, targets: readonly AtomicTarget[], local: AtomicLocal,
): AtomicTarget[] {
  const saved = journal.recoveryData;
  if (!saved || typeof saved !== "object" || Array.isArray(saved) || saved.kind !== "item-mutations-v1"
      || saved.createCompensation !== "delete" || !Array.isArray(saved.mutations)
      || saved.mutations.length !== journal.stepIds.length) {
    atomicConflict(transactionId, "cannot certify the retained ordered SDK plan.");
  }
  const remaining = new Map(targets.map(target => [target.id, target]));
  const ordered = saved.mutations.map(mutation => {
    const id = mutation && typeof mutation === "object" && !Array.isArray(mutation) ? mutation.id : undefined;
    const target = typeof id === "string" ? remaining.get(id) : undefined;
    const recorded = target && asRecorded(mutation, target.mutation);
    if (!recorded || !isDeepStrictEqual(mutation, recorded)) {
      atomicConflict(transactionId, "the journal does not match the supplied plan.");
    }
    remaining.delete(target.id);
    return { ...target, mutation: recorded };
  });
  if ([...remaining.values()].some(({ entry }) => !local.urls.has(entry.item.jiraUrl))) {
    atomicConflict(transactionId, "the journal does not match the supplied plan.");
  }
  return ordered;
}

/**
 * Decide the next action from one SDK journal state. Only the returned ordered
 * targets may reach the coordinator. Forward recovery protects retained
 * revisions, whereas compensation must be allowed to replace its own creates.
 */
async function planAtomicRetry(
  persistence: JiraPersistence, transactionId: string, journal: AtomicJournal, targets: readonly AtomicTarget[], local: AtomicLocal,
) {
  const phase = journal?.status;
  const recorded = recordedCreateSteps(journal);
  const started = new Set(journal?.startedStepIds);
  if (phase === "committed") {
    const origins = new Set<string>();
    for (const [id, step] of recorded) {
      if (!started.has(step)) continue;
      // Only verified creation provenance assigns a receipt to this Jira
      // site. Look it up by the recorded ID, not the current prefix.
      const origin = extractJiraKey(await persistence.createdDescription(id))?.url;
      if (!origin) atomicConflict(transactionId, "SDK history has no original Jira identity for a completed target.");
      origins.add(origin);
    }
    // Follow a possible successor receipt even for candidates already
    // represented locally. The fresh-slot case suppresses writes for those.
    const next = targets.map(({ entry }) => entry).filter(({ item }) => !origins.has(item.jiraUrl));
    return { kind: "settled", next, ownsReceipt: next.length < targets.length } as const;
  }
  const successor = deriveAtomicTransactionId(transactionId, ["compensated"]);
  const retirement = journal?.abandonment;
  if (retirement && (retirement.reason !== JIRA_COMPENSATION_RETRY || retirement.supersededBy !== successor)) {
    atomicConflict(transactionId, "the SDK journal was abandoned or its retirement is pending.");
  }

  const retired = phase === "abandoned";
  // The retired plan gates creation of a successor, not its later reads. A
  // published successor has its own authoritative phase and plan checks.
  if (retired && await persistence.transaction(successor)) return { kind: "successor", successor } as const;
  const rollback = phase === "compensating" || phase === "compensated" || retired;
  const replay = phase === "applying" || rollback;
  const pending = replay
    ? exactRetryTargets(transactionId, journal!, targets, local)
    : targets.filter(({ entry }) => !local.urls.has(entry.item.jiraUrl));
  const revisions = new Map<string, string>();
  for (const [index, target] of pending.entries()) {
    const url = target.entry.item.jiraUrl;
    const step = journal?.stepIds[index];
    const present = local.ids.has(target.id);
    if (!present) {
      if (rollback) {
        const [latest, preceding] = await persistence.lastItemEvents(target.id);
        const marker = `bulk-item-transaction ${transactionId} ${step}`;
        // An absent, never-written step may be retried. A retained deletion
        // needs matching verified apply and compensate audit entries. The SDK
        // still checks live ownership before deleting any existing item.
        if (latest ? latest.op !== "delete" || latest.message !== `${marker} compensate`
          || preceding?.op !== "create" || preceding.message?.split(" | ", 1)[0] !== `${marker} apply`
          : recorded.has(target.id)) {
          atomicConflict(transactionId, "a missing target has no verified SDK compensation. Inspect the SDK journal and item history.");
        }
      } else if (recorded.has(target.id)) {
        atomicConflict(transactionId, "a recorded target is missing or its Jira identity changed. Inspect the SDK journal.");
      }
      if (replay && !retired && local.urls.has(url)) {
        atomicConflict(transactionId, "no eligible targets remain for this step of the interrupted plan. Inspect the SDK journal.");
      }
      continue;
    }
    if (!replay || local.ids.get(target.id) !== url) {
      atomicConflict(transactionId, recorded.has(target.id)
        ? "a recorded target is missing or its Jira identity changed. Inspect the SDK journal."
        : "a planned item ID is occupied by a different local record.");
    }
    if (!step || !started.has(step)) {
      atomicConflict(transactionId, "a local record occupies a target the interrupted plan never started.");
    }
    if (journal?.completedStepIds.includes(step) && recorded.get(target.id) !== step) {
      atomicConflict(transactionId, "a local target does not match its recorded step in the ordered plan.");
    }
    if (!rollback) revisions.set(target.id, await persistence.revision(target.id));
  }
  if (retired) return { kind: "successor", successor } as const;
  if (rollback) return { kind: "retire", successor } as const;
  return { kind: "commit", pending, revisions } as const;
}

/** Whether this import creates the item of an issue: no item represents the issue yet, or the transaction's own id already does, as after an interrupted attempt. */
function createdHere(local: AtomicLocal, id: string, url: string): boolean {
  return !local.urls.has(url) || local.ids.get(id) === url;
}

/**
 * Plan the relations of an atomic batch. The issues are the ones this run
 * creates, each under the id the transaction gives it, so that every relation
 * is written in the same transaction as its item.
 */
function atomicRelationPlan(
  created: readonly AtomicIssue[], idOf: (entry: AtomicIssue) => string, local: AtomicLocal, baseUrl: string,
  registry: RelationshipKindRegistry, fieldMap: FieldMap | undefined,
): { relations: AtomicRelationPlan; leftOut: RelationLeftOut[] } {
  const withIds = created.map((entry) => ({ ...entry, id: idOf(entry) }));
  const plan = planItemRelations(withIds, (url) => local.byUrl.get(url), baseUrl, registry, fieldMap);
  const ordered = orderCreates(withIds, plan);
  return { relations: { order: ordered.order, edges: ordered.edges, options: relationOptions(ordered.edges) }, leftOut: ordered.leftOut };
}

/** The left-out relations of the items that a run created. Those of earlier runs were reported then. */
function leftOutOf(created: readonly AtomicIssue[], leftOut: readonly RelationLeftOut[]): RelationLeftOut[] {
  const keys = new Set(created.map(({ issue }) => issue.key));
  return leftOut.filter(({ key }) => keys.has(key));
}

/**
 * Reuse an interrupted SDK plan only at its original identity. Committed
 * journals are receipts, not an instruction to apply stale Jira payloads.
 * The relations of the created items are part of each create, so a resumed
 * plan is rebuilt from the same issues and gets the same relations.
 */
async function reconcileAtomicImport(
  persistence: JiraPersistence,
  jql: string,
  filtered: readonly AtomicIssue[],
  initialLocal: AtomicLocal,
  baseUrl: string,
  registry: RelationshipKindRegistry,
  fieldMap: FieldMap | undefined,
  opts: ImportRunOptions,
): Promise<{ created: number; relations: number; leftOut: RelationLeftOut[]; transactionId?: string }> {
  const { normalizeItemId } = await importPmSdk();
  const { id_prefix: prefix } = await persistence.readSettings();
  const idOf = (transactionId: string) => (entry: AtomicIssue) =>
    buildAtomicCreateMutation(entry.item, entry.issue.key, transactionId, prefix, normalizeItemId).id;
  const initialTransactionId = deriveAtomicTransactionId(jql, filtered.map(({ issue }) => issue.key));
  if (!await persistence.supportsReconciliation()) {
    // Preserve the advertised filesystem peer floor, without representing
    // this older coordinator's plan validation as target-revision checking.
    const pending = filtered.filter(({ issue, item }) => createdHere(initialLocal, idOf(initialTransactionId)({ issue, item }), item.jiraUrl));
    if (!pending.length) return { created: 0, relations: 0, leftOut: [] };
    console.error("Atomic Jira reconciliation is unavailable on this SDK. Using legacy filesystem replay and its plan-mismatch guard.");
    const { relations, leftOut } = atomicRelationPlan(pending, idOf(initialTransactionId), initialLocal, baseUrl, registry, fieldMap);
    const result = await importJiraAtomic(persistence, jql, pending, { ...opts, atomicTransactionId: initialTransactionId, relations });
    const fresh = pending.filter(({ item }) => !initialLocal.urls.has(item.jiraUrl));
    return {
      created: Math.max(0, result.created - (pending.length - fresh.length)),
      relations: fresh.reduce((count, { issue }) => count + relationCount(relations.options.get(issue.key) ?? {}), 0),
      leftOut: leftOutOf(fresh, leftOut),
      transactionId: initialTransactionId,
    };
  }
  let candidates = byIssueKey(filtered);
  let settledTransactionId: string | undefined;
  let nextTransactionId = initialTransactionId;
  let nextLocal = initialLocal;
  for (;;) {
    const transactionId = nextTransactionId;
    const journal = await persistence.transaction(transactionId);
    // A peer may have recorded a create while this invocation was reaching
    // the journal. Refresh the index before validating retained targets.
    const local = journal && journal.status !== "committed"
      ? indexJiraItems(await readPmItems(persistence))
      : nextLocal;
    // Every candidate is a target of the plan; the relations of an issue are
    // planned with the ids of the issues this transaction creates, so that an
    // interrupted plan is rebuilt exactly as it was first sent.
    const { relations, leftOut } = atomicRelationPlan(
      candidates.filter(({ issue, item }) => createdHere(local, idOf(transactionId)({ issue, item }), item.jiraUrl)),
      idOf(transactionId), local, baseUrl, registry, fieldMap);
    const targets = candidates.map((entry) => {
      const mutation = buildAtomicCreateMutation(entry.item, entry.issue.key, transactionId, prefix, normalizeItemId, relations.options.get(entry.issue.key));
      return { entry, mutation, id: mutation.id };
    });
    const plan = await planAtomicRetry(persistence, transactionId, journal, targets, local);
    nextLocal = local;
    if (plan.kind === "settled") {
      if (plan.ownsReceipt) settledTransactionId = transactionId;
      if (!plan.next.length) return { created: 0, relations: 0, leftOut: [], transactionId: settledTransactionId };
      candidates = plan.next;
      nextTransactionId = deriveAtomicTransactionId(transactionId, ["next"]);
      continue;
    }
    if (plan.kind === "successor") {
      nextTransactionId = plan.successor;
      continue;
    }
    if (plan.kind === "commit" && !plan.pending.length) return { created: 0, relations: 0, leftOut: [], transactionId: settledTransactionId };
    const author = opts.atomicAuthor ?? persistence.invocationAuthor ?? "pm-jira";
    try {
      validateWorkspaceTransactionIdentity({ pmRoot: persistence.pmRoot, transactionId, author });
    } catch (error) {
      throw createCommandError(`Atomic Jira import validation failed: ${String(error)}`, EXIT_CODE.USAGE);
    }
    if (plan.kind === "retire") {
      // The SDK reserves deleted IDs. Complete the old rollback under its
      // writer lock, then re-plan with the durable, fresh SDK identity.
      await persistence.supersedeTransaction(transactionId, plan.successor, author, JIRA_COMPENSATION_RETRY);
      nextLocal = indexJiraItems(await readPmItems(persistence));
      continue;
    }
    const { pending, revisions } = plan;
    // A new plan is committed in the planned order, so that every item a
    // relation points to exists first. A forward replay keeps the journal's
    // order, which was planned the same way.
    const positions = new Map(relations.order.map(({ issue }, index) => [issue.key, index]));
    const position = ({ entry }: AtomicTarget) => Number(positions.get(entry.issue.key));
    const steps = journal?.status === "applying" ? pending : [...pending].sort((a, b) => position(a) - position(b));
    const advanced = new Set<string>();
    const result = await commitAtomicCreates(persistence, transactionId, author, steps.map(({ mutation }) => mutation),
      opts.commitItemMutations, event => {
        if (event.transition === "step_recorded" && event.stepId) advanced.add(event.stepId);
      });
    const committed = await persistence.transaction(transactionId);
    if (committed?.status !== "committed") {
      atomicConflict(transactionId, "the SDK commit acknowledgement has no committed journal receipt.");
    }
    const acknowledged = recordedCreateSteps(committed);
    const started = new Set(committed.startedStepIds);
    const after = indexJiraItems(await readPmItems(persistence));
    for (const { id, entry } of pending) {
      const revision = revisions.get(id);
      const step = acknowledged.get(id);
      if (!step || !started.has(step) || after.ids.get(id) !== entry.item.jiraUrl ||
        (revision !== undefined && await persistence.revision(id) !== revision)) {
        throw createCommandError(`Atomic Jira import transaction ${transactionId} committed, but target readback changed. Inspect current items and the SDK journal.`, EXIT_CODE.GENERIC_FAILURE);
      }
    }
    const fresh = pending.filter(({ id }) => !revisions.has(id) && advanced.has(acknowledged.get(id)!));
    const created = fresh.length;
    const recorded = new Map(fresh.map(({ entry, mutation }) => [entry.issue.key, mutation.options as ItemRelations]));
    const written = [...recorded.values()].reduce((count, options) => count + relationCount(options), 0);
    // An interrupted plan continues as it was recorded, so a target that arrived since is not in it.
    const late = relations.edges.filter(({ holder, kind, target }) => {
      const options = recorded.get(holder);
      return options && !(kind === "parent" ? options.parent === target : options.dep?.includes(`id=${target},kind=${kind}`));
    }).map(({ holder, other, relation }) => ({ key: holder, other, relation, reason: "not in the interrupted plan" as const }));
    if (result.recovered && created > 0) {
      console.error(`Atomic import resumed transaction ${transactionId} from a prior interrupted run (recovered ${created} item${created === 1 ? "" : "s"}).`);
    }
    return { created, relations: written, leftOut: [...leftOutOf(fresh.map(({ entry }) => entry), leftOut), ...late], transactionId };
  }
}

/** The fields of an update. The type is sent with `--rich` only, and the description stays out while a linked item has words but no body: then nobody knows whether Jira's text was cleared. */
export interface JiraPlannedPayload {
  fields: Omit<JiraCreatePayload["fields"], "issuetype" | "description"> & Partial<Pick<JiraCreatePayload["fields"], "issuetype" | "description">>;
}

type AdfDocument = ReturnType<typeof plainTextToAdf>;

/** A tag as a Jira label, which cannot contain spaces. */
function jiraLabel(tag: string): string {
  return tag.replace(/\s+/g, "-");
}

/** The key of the issue that an item is linked to. Old items can have the marker in their body. */
function linkedKey(item: PmItem): string | undefined {
  return (extractJiraKey(item.description) ?? extractJiraKey(item.body))?.key;
}

/** What Jira gets as description: the body of a linked item, or the only text of another one. The link marker is no text of the item. */
function jiraText(item: PmItem): string {
  if (extractJiraKey(item.description)) return item.body ?? "";
  return extractJiraKey(item.body) ? item.body!.replace(JIRA_MARKER, "").trim() : item.body || item.description || "";
}

/** A title without the key that the import puts in front. Older exports sent it to Jira, so it can stand there more than once. */
function titleWithoutKey(title: string, key: string | undefined): string {
  if (!key) return title;
  let start = 0;
  while (title.startsWith(`[${key}] `, start)) start += key.length + 3;
  return title.slice(start);
}

/** Jira issue fields emitted after the local corpus has passed certification. */
export interface JiraCreatePayload {
  fields: {
    project?: { key: string };
    summary: string;
    description: ReturnType<typeof plainTextToAdf>;
    issuetype: { name: string };
    labels: string[];
    priority?: { name: string };
  };
}

/** Options of the payload transform: the project key, a `--map` and `richMapping`.
 * Without `richMapping` every item is a Task without a priority, the historical shape. */
export interface PayloadOptions {
  projectKey?: string;
  fieldMap?: FieldMap;
  // When true, derive issuetype + priority from the pm item (export depth).
  // Kept opt-in so the historical "always Task, no priority" shape is the
  // default and existing tests/consumers are unaffected.
  richMapping?: boolean;
}

/** Convert a pm item to a Jira create payload. `projectKey` is optional so the
 * transform stays pure/testable; the exporter requires it before POSTing.
 * Accepts either a bare projectKey (back-compat) or a PayloadOptions object. A missing
 * or blank title becomes "(untitled)", labels have their whitespace replaced by dashes,
 * and every Jira marker URL in the body is validated. */
export function itemToJiraPayload(
  item: PmItem,
  projectKeyOrOptions?: string | PayloadOptions
): JiraCreatePayload {
  const opts: PayloadOptions =
    typeof projectKeyOrOptions === "string"
      ? { projectKey: projectKeyOrOptions }
      : projectKeyOrOptions ?? {};
  const { projectKey, fieldMap, richMapping } = opts;

  const summary = titleWithoutKey((item.title ?? "(untitled)").trim(), linkedKey(item)) || "(untitled)";
  const bodyText = jiraText(item);
  for (const marker of bodyText.matchAll(JIRA_MARKERS)) checkedJiraUrl(marker[2]!);
  const issuetypeName = richMapping
    ? mapPmTypeToJira(item.type, fieldMap?.["issuetype"] ?? fieldMap?.["type"])
    : "Task";
  const fields: JiraCreatePayload["fields"] = {
    ...(projectKey ? { project: { key: projectKey } } : {}),
    summary,
    description: plainTextToAdf(bodyText),
    issuetype: { name: issuetypeName },
    labels: (item.tags ?? []).map(jiraLabel),
  };
  if (richMapping && item.priority !== undefined) {
    fields.priority = { name: mapPmPriorityToJira(item.priority) };
  }
  return { fields };
}

// ---------------------------------------------------------------------------
// Export plan — pure description of the Jira mutations an export WOULD make.
// Each entry is "create" (no provenance marker) or "update" (item already
// carries a Jira key, so a re-create would duplicate; we surface that instead
// of blindly POSTing). Offline-testable; powers --dry-run and the real push.
// ---------------------------------------------------------------------------

/** One Jira mutation an export would make: a POST for an item without Jira
 * provenance, or a PUT to the existing issue for an item that carries one, so a
 * re-export updates the issue instead of creating a duplicate. */
export interface ExportPlanEntry {
  op: "create" | "update";
  itemId?: string;
  existingKey?: string;
  method: "POST" | "PUT";
  endpoint: string;
  payload: JiraPlannedPayload;
  /** Set when `--map` names the issue type, which is then compared as it is and not through pm's types. */
  typeIsMapped?: boolean;
}

/** An export for one base URL and project, with exactly one entry per item. */
export interface ExportPlan {
  baseUrl: string;
  project?: string;
  entries: ExportPlanEntry[];
}

/** Build the export plan for items without touching the network. The Jira key of an
 * item is read from its description first and from its body second. */
export function buildExportPlan(
  items: PmItem[],
  baseUrl: string,
  opts: { projectKey?: string; fieldMap?: FieldMap; richMapping?: boolean } = {}
): ExportPlan {
  const cleanBase = jiraPlanBase(baseUrl);
  const entries: ExportPlanEntry[] = items.map((item) => {
    const provenance = extractJiraKey(item.description) ?? extractJiraKey(item.body);
    const payload: JiraPlannedPayload = itemToJiraPayload(item, {
      projectKey: opts.projectKey,
      fieldMap: opts.fieldMap,
      richMapping: opts.richMapping,
    });
    if (provenance) {
      // Without --rich every payload says Task, which must not turn an existing story into one.
      if (!opts.richMapping) delete payload.fields.issuetype;
      if (!item.body && item.description?.replace(JIRA_MARKER, "").trim()) delete payload.fields.description;
      return {
        op: "update",
        itemId: item.id,
        existingKey: provenance.key,
        method: "PUT",
        endpoint: `${cleanBase}/rest/api/3/issue/${provenance.key}`,
        payload,
        ...(opts.richMapping && (opts.fieldMap?.["issuetype"] ?? opts.fieldMap?.["type"]) ? { typeIsMapped: true } : {}),
      };
    }
    return {
      op: "create",
      itemId: item.id,
      method: "POST",
      endpoint: `${cleanBase}/rest/api/3/issue`,
      payload,
    };
  });
  return { baseUrl: cleanBase, project: opts.projectKey, entries };
}

// ---------------------------------------------------------------------------
// Per-item-isolated push runner. Drives the create + update phases of
// `pm jira export --push`, mirroring the import path's (and the sibling
// pm-linear exporter's) per-item failure isolation: a single failed item
// (invalid issuetype, a required custom field, a 4xx, a transient network
// error, ...) is CAUGHT, counted into `failed`, logged to stderr, and the
// loop CONTINUES — instead of a mid-batch `throw` that abandons every
// remaining item with no record of what already succeeded. Successful items
// are durable (counted/logged) before any later item can fail.
//
// The HTTP layer is injected (defaults to httpsPost/httpsPut) so the loop is
// unit-testable offline without hitting the network.
// ---------------------------------------------------------------------------

/** The HTTP calls and the error log the push loop uses. Tests pass fakes for them so
 * the loop runs offline. */
export interface ExportPushDeps {
  post: (url: string, authHeader: string, payload: string) => Promise<string>;
  put: (url: string, authHeader: string, payload: string) => Promise<string>;
  /** Reads an issue before its update, so that only changed fields are sent. Without it an update sends every field. */
  get?: (url: string, authHeader: string) => Promise<string>;
  /** Saves the link to a new issue in its item. Without it the next push creates the issue again. */
  link?: (itemId: string, issue: { key: string; url: string }, sent: string) => Promise<void>;
  /** Where per-item failures are logged. Injectable so tests don't have to
   * monkey-patch the global `console.error`. Defaults to `console.error`. */
  logError?: (message: string) => void;
}

/** One failure the push loop isolated instead of aborting the batch: the item id when
 * known, otherwise the endpoint or Jira key, and the error message. */
export interface ExportPushFailure {
  /** pm item id when known, else the create endpoint / existing Jira key. */
  ref: string;
  op: "create" | "update" | "link";
  message: string;
}

/** Counted outcome of a pushed export. `skipped` counts items that already carry a Jira
 * key and were neither created nor PUT because --update-existing was off. */
export interface ExportPushResult {
  created: number;
  updated: number;
  /** Linked items whose issue shows the same values already, so nothing was sent. */
  unchanged: number;
  /** Items already carrying a Jira key, not PUT because --update-existing was off. */
  skipped: number;
  /** Items whose create/update API call FAILED and were isolated. */
  failed: number;
  failures: ExportPushFailure[];
}

/** Prepared wire payloads may omit metadata-optional fields from the original export plan. */
type ExportPushEntry = Omit<ExportPlanEntry, "payload"> & { payload: { fields: Record<string, unknown> }; body?: string };

/** Compile one actual export entry using the same final-body builder as standalone previews. */
function compileExportCreate(entry: ExportPlanEntry, input: unknown): JiraCreateCompilation {
  const { priority, issuetype, project, ...mapped } = entry.payload.fields;
  return compileJiraCreate(input, {
    generatedFields: { project, issuetype, ...(priority === undefined ? {} : { priority }) }, mappedFields: mapped,
  });
}

/** Preview each create in an export plan; each bounded result hashes the exact body apply will send. */
export function previewJiraExport(plan: ExportPlan, contract: unknown): JiraCreatePreviewResult[] {
  return plan.entries.filter(entry => entry.op === "create").map(entry => compileExportCreate(entry, contract).preview);
}

/** Validate every create against metadata before writes, omitting optional empties and isolating HTTP failures. */
export async function runExportPush(
  plan: ExportPlan,
  opts: { authHeader: string; updateExisting: boolean; createContract?: unknown },
  { post, put, get, link, logError = (message) => { console.error(message); } }: ExportPushDeps = { post: httpsPost, put: httpsPut, get: httpsGet }
): Promise<ExportPushResult> {
  for (const entry of plan.entries) checkedJiraUrl(entry.endpoint);
  let entries: ExportPushEntry[] = plan.entries;
  // Prevalidate the complete batch before any POST/PUT. Recompile on each call;
  // a prior ready preview is never trusted as a durable execution plan.
  if (opts.createContract !== undefined) {
    if (!plan.entries.some(entry => entry.op === "create")) {
      const checked = compileJiraCreate(opts.createContract).preview;
      if (checked.kind === "refused") throw createPmCliExpectedError(checked.remediation, { exitCode: EXIT_CODE.USAGE,
        context: { code: checked.code, recovery: { suggested_retry: checked.remediation } } });
    }
    const guarded: ExportPushEntry[] = [];
    for (const entry of plan.entries) {
      if (entry.op !== "create") { guarded.push(entry); continue; }
      const compiled = compileExportCreate(entry, opts.createContract);
      if (compiled.preview.kind !== "ready") throw createPmCliExpectedError(compiled.preview.remediation!, {
        exitCode: EXIT_CODE.USAGE, context: { code: compiled.preview.code!, recovery: { suggested_retry: compiled.preview.remediation! } },
      });
      guarded.push({ ...entry, payload: JSON.parse(compiled.body) as { fields: Record<string, unknown> }, body: compiled.body });
    }
    entries = structuredClone(guarded);
  }
  const toCreate = entries.filter((e) => e.op === "create");
  const toUpdate = entries.filter((e) => e.op === "update");
  let created = 0;
  let updated = 0;
  let unchanged = 0;
  let failed = 0;
  const failures: ExportPushFailure[] = [];

  for (const entry of toCreate) {
    const ref = entry.itemId ?? entry.endpoint;
    try {
      if (!entry.payload) throw new Error("export entry has no payload");
      const answer = await post(entry.endpoint, opts.authHeader, entry.body ?? JSON.stringify(entry.payload));
      created++;
      if (link && entry.itemId) {
        const problem = await linkCreatedIssue(answer, plan.baseUrl, (issue) => link(entry.itemId!, issue, sentText(entry.payload.fields.description)));
        if (problem) {
          logError(`${ref}: ${problem}`);
          failures.push({ ref, op: "link", message: problem });
          failed++;
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logError(`Failed to create Jira issue for ${ref}: ${message}`);
      failures.push({ ref, op: "create", message });
      failed++;
      continue;
    }
  }

  if (opts.updateExisting) {
    for (const entry of toUpdate) {
      const ref = entry.existingKey ?? entry.itemId ?? entry.endpoint;
      try {
        if (!entry.payload?.fields) throw new Error("export entry has no fields to update");
        // Jira's edit-issue API rejects the immutable `project` field on a
        // PUT, so strip it; only mutable fields are sent.
        const { project: _project, ...mutableFields } = entry.payload.fields;
        const fields = get ? changedJiraFields(mutableFields, JSON.parse(await get(`${entry.endpoint}?fields=${UPDATE_COMPARE_FIELDS}`, opts.authHeader)) as JiraIssue, plan.baseUrl, entry.typeIsMapped) : mutableFields;
        if (Object.keys(fields).length === 0) { unchanged++; continue; }
        await put(entry.endpoint, opts.authHeader, JSON.stringify({ fields }));
        updated++;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logError(`Failed to update Jira issue ${ref}: ${message}`);
        failures.push({ ref, op: "update", message });
        failed++;
        continue;
      }
    }
  }

  // `skipped` keeps its existing meaning: provenance-matched items that were
  // NOT PUT because --update-existing was off (back-compat). Failures are a
  // distinct, separately-counted category.
  const skipped = opts.updateExisting ? 0 : toUpdate.length;

  return { created, updated, unchanged, skipped, failed, failures };
}

const UPDATE_COMPARE_FIELDS = "summary,description,status,priority,labels,components,assignee,fixVersions,issuetype,customfield_10020";

/** Link the issue that Jira named in its answer. Returns what is left to do by hand when that fails, because the issue exists and the next push would create another one. */
async function linkCreatedIssue(answer: string, baseUrl: string, link: (issue: { key: string; url: string }) => Promise<void>): Promise<string | undefined> {
  let key: unknown;
  try { ({ key } = JSON.parse(answer) as { key?: unknown }); } catch { /* The message below covers an answer that is no JSON. */ }
  if (typeof key !== "string" || !/^[A-Z][A-Z0-9]+-\d+$/.test(key)) return "Jira created an issue but did not name it. Look for it there and add the line \"Jira <KEY>: <url>\" to the item's description before the next push.";
  const issue = { key, url: `${baseUrl}/browse/${key}` };
  try { await link(issue); return undefined; }
  catch (error) { return `Created ${key}, but the item could not be linked to it: ${(error as Error).message} Add the line "${jiraProvenance(key, issue.url)}" to its description before the next push.`; }
}

/** The text of a description that was sent. A create contract can ask for a plain string. */
function sentText(description: unknown): string {
  return typeof description === "string" ? description : adfToPlainText(description as AdfDocument);
}

/** The fields of an update that differ from what Jira shows. Jira's values are read through the import, so formatting, issue types and tags that the import derived do not count as changes. */
function changedJiraFields(wanted: Record<string, unknown>, current: JiraIssue, baseUrl: string, typeIsMapped = false): Record<string, unknown> {
  const { summary, description, labels, issuetype, priority, ...others } = wanted as Partial<JiraCreatePayload["fields"]> & { labels: string[] };
  const shown = issueToItem(current, baseUrl), own = current.fields.labels ?? [];
  // pm keeps tags in lower case, so two spellings of a label are one tag. A label that Jira has keeps its spelling.
  const lower = (label: string) => label.toLowerCase();
  const shownLabels = new Set(own.map(lower)), derived = new Set(shown.tags.map((tag) => lower(jiraLabel(tag))));
  // The import names these by a prefix, so they are recognized after Jira changed the assignee or the sprint as well.
  const isLabel = (tag: string) => shownLabels.has(tag) || !(derived.has(tag) || /^(?:assignee|component|sprint):/.test(tag));
  const tags = new Set(labels.map(lower));
  const kept = own.filter((label) => tags.has(lower(label))), added = labels.filter((label) => isLabel(lower(label)) && !shownLabels.has(lower(label)));
  const text = (value: AdfDocument) => adfToPlainText(value).trim();
  return {
    ...others,
    ...(summary !== current.fields.summary ? { summary } : {}),
    ...(description && text(description) !== text(plainTextToAdf(shown.body)) ? { description } : {}),
    ...(kept.length < own.length || added.length > 0 ? { labels: [...kept, ...added] } : {}),
    ...(issuetype && issuetype.name !== (typeIsMapped ? current.fields.issuetype?.name : mapPmTypeToJira(shown.type)) ? { issuetype } : {}),
    ...(priority && priority.name !== mapPmPriorityToJira(shown.priority) ? { priority } : {}),
  };
}

// ---------------------------------------------------------------------------
// Export-on-write hook decision — pure + offline-testable. Decides whether the
// opt-in onWrite mirror should act for a given write event. It only acts when
// PM_JIRA_PUSH_ON_WRITE is truthy AND the event is a project-scoped item
// create/update (never a history-stream write, never a delete). This keeps the
// hook a strict no-op by default and trivially unit-testable.
// ---------------------------------------------------------------------------

/** Read-only decision describing whether the configured write mirror would act. */
export interface PushOnWriteDecision {
  shouldPush: boolean;
  reason: string;
}

function isTruthyEnv(value: string | undefined): boolean {
  if (!value) return false;
  const s = value.trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes" || s === "on";
}

/** Decide whether the onWrite hook would mirror a tracker write to Jira: only when
 * PM_JIRA_PUSH_ON_WRITE is truthy, the write is a project-scoped create or update, and
 * not a history or delete write. The reason explains a no-op so the hook log can. */
export function decidePushOnWrite(
  hookCtx: { path?: string; scope?: string; op?: string } | undefined,
  envLike: NodeJS.ProcessEnv = process.env
): PushOnWriteDecision {
  if (!isTruthyEnv(envLike["PM_JIRA_PUSH_ON_WRITE"])) {
    return { shouldPush: false, reason: "disabled (PM_JIRA_PUSH_ON_WRITE not set)" };
  }
  const op = hookCtx?.op ?? "";
  if (op.endsWith(":history")) {
    return { shouldPush: false, reason: "history-stream write ignored" };
  }
  if (op === "delete") {
    return { shouldPush: false, reason: "deletes are not mirrored" };
  }
  if (hookCtx?.scope && hookCtx.scope !== "project") {
    return { shouldPush: false, reason: `non-project scope (${hookCtx.scope})` };
  }
  if (op !== "create" && op !== "update") {
    return { shouldPush: false, reason: `unhandled op (${op || "none"})` };
  }
  return { shouldPush: true, reason: `mirror ${op}` };
}

/**
 * Opt-in onWrite gate used by the registered hook.
 *
 * **This does not write to Jira.** It evaluates whether a write *would* be
 * mirrored — {@link decidePushOnWrite} for the opt-in flag, scope and op, then
 * a credential check — and returns. The Jira write itself is not implemented,
 * so no pm write currently reaches Jira through this hook. The name and this
 * contract are stated plainly because the function is exported: a consumer
 * reading only the declaration would otherwise reasonably assume its writes
 * are being mirrored, and silently rely on a mirror that does not run. The
 * README documents the same absence of an automatic POST.
 *
 * What it does guarantee is the two conditions a future write must satisfy: a
 * stray write must never spam Jira, so an event that is not opted in, not
 * project-scoped, or not a create/update returns early; and a hook must never
 * throw into the user's command, so diagnostics failures are swallowed.
 * `diagnose` is injectable so that swallow path is a real, fail-able test
 * rather than an untestable catch.
 *
 * @param hookCtx - The write event, or undefined when the runtime omits it.
 * @param envLike - Environment inspected for the opt-in flag and credentials.
 * @param diagnose - Credential diagnostics function (defaults to {@link diagnoseCreds}).
 */
export function handlePushOnWrite(
  hookCtx: { path?: string; scope?: string; op?: string } | undefined,
  envLike: NodeJS.ProcessEnv = process.env,
  diagnose: typeof diagnoseCreds = diagnoseCreds,
): void {
  const decision = decidePushOnWrite(hookCtx, envLike);
  if (!decision.shouldPush) return;
  try {
    const diag = diagnose({}, envLike);
    if (!diag.ready) return;
  } catch {
    // Swallow — a hook must never break the user's pm command.
  }
}

// ---------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------

const PULL_FLAGS = [
  { long: "--project", value_name: "KEY", description: "Jira project key (e.g. PROJ). Alias: --project-key." },
  { long: "--project-key", value_name: "KEY", description: "Alias for --project (Jira project key filter)." },
  { long: "--jql", value_name: "query", description: "Custom JQL query (overrides --project default)" },
  { long: "--host", value_name: "url", description: "Jira base URL override (else JIRA_BASE_URL)" },
  { long: "--max-results", value_name: "n", description: "Max issues to fetch (default: 500)" },
  {
    long: "--status",
    value_name: "filter",
    description:
      "Filter by status: pm status (open|in_progress|closed|blocked, aliases: todo/wip/done) or raw Jira status",
  },
  { long: "--assignee", value_name: "user", description: "Filter by assignee (accountId, name, or currentUser())" },
  { long: "--issue-type", value_name: "type", description: "Filter by Jira issue type (e.g. Bug)" },
  { long: "--label", value_name: "label", description: "Filter by Jira label" },
  { long: "--updated-since", value_name: "date", description: 'Filter by updated date (e.g. "-7d" or "2026-01-01")' },
  { long: "--status-map", value_name: "map", description: 'Override status mapping, e.g. "QA=blocked,Done=closed"' },
  { long: "--map", value_name: "pairs", description: 'Override field mapping, e.g. "issuetype=Task,assignee=skip". Alias: --field-map.' },
  { long: "--field-map", value_name: "pairs", description: 'Alias for --map (override field mapping, e.g. "issuetype=Task,assignee=skip").' },
  { long: "--dry-run", value_type: "boolean" as const, description: "Preview the JQL + request without any network call" },
  { long: "--atomic", value_type: "boolean" as const, description: "Import all creates atomically under one workspace writer-locked, crash-recoverable transaction (pm-cli >=2026.7.20). Requests delete compensation on ordinary failure; interrupted runs retain work and resume" },
];

/**
 * Credentials that embedded callers of `jira-sync import` pass as `JIRA_BASE_URL` and so on. pm
 * refuses options that are not declared, accepts only lowercase names and matches any case. Help
 * hides them, because a token on a command line stays in the shell history.
 */
const CREDENTIAL_FLAGS = [
  { long: "--jira_base_url", value_name: "url", description: "Jira base URL from an embedded caller; on the command line use --host", visible: false },
  { long: "--jira_email", value_name: "email", description: "Jira account from an embedded caller; on the command line set JIRA_EMAIL", visible: false },
  { long: "--jira_api_token", value_name: "token", description: "Jira API token from an embedded caller; on the command line set JIRA_API_TOKEN", visible: false },
];

const EXPORT_FLAGS = [
  { long: "--project", value_name: "KEY", description: "Target Jira project key for created issues. Alias: --project-key." },
  { long: "--project-key", value_name: "KEY", description: "Alias for --project (target Jira project key)." },
  { long: "--host", value_name: "url", description: "Jira base URL override (else JIRA_BASE_URL)" },
  { long: "--map", value_name: "pairs", description: 'Override field mapping, e.g. "issuetype=Story". Alias: --field-map.' },
  { long: "--field-map", value_name: "pairs", description: 'Alias for --map (override field mapping).' },
  { long: "--rich", description: "Derive Jira issuetype + priority from pm item type/priority" },
  { long: "--update-existing", description: "PUT changed fields to issues that already carry a Jira key (else they are skipped)" },
  { long: "--dry-run", description: "Print the Jira mutations that would be made, without any network call" },
  { long: "--create-contract", value_name: "file", description: "Validate every create against a revisioned JSON contract before any POST" },
  { long: "--push", description: "POST the payloads to Jira (requires creds + --project)" },
];

const VALIDATE_FLAGS = [
  { long: "--host", value_name: "url", description: "Jira base URL override (else JIRA_BASE_URL)" },
];

/**
 * Local stand-in for the SDK's `defineExtension` identity helper.
 *
 * Declared here rather than imported so this package keeps a type-only
 * dependency on `@unbrained/pm-cli` and adds no runtime module edge. The
 * generic constraint is the SDK's own, so the extension object is contract-
 * checked against {@link ExtensionModule} exactly as the imported helper would.
 */
const defineExtension = <TModule extends ExtensionModule>(module: TModule): TModule => module;

export default defineExtension({
  name: "pm-jira",
  version: "2027.1.2",

  activate(api: ExtensionApi) {
    registerJqlSelectionCommand(api);
    registerCreatePreviewCommand(api);
    registerAdfCaptureCommand(api);
    // -----------------------------------------------------------------------
    // schema — declare Jira provenance fields so the workspace knows them
    // -----------------------------------------------------------------------
    api.registerItemFields([
      { name: "jira_key", type: "string", optional: true },
      { name: "jira_url", type: "string", optional: true },
    ]);

    // -----------------------------------------------------------------------
    // preflight — fail-fast credential validation gate (registerPreflight),
    // scoped to pm-jira's network-mutating command paths so it cannot contend
    // with another package's preflight override (an unscoped/global override
    // collides pairwise with every other installed package's override; pm health
    // reports extension_preflight_override_collision).
    //
    // Fires ONLY for the command paths isMutatingJiraInvocation recognizes and
    // ONLY when they are actually about to hit Jira. It validates that
    // JIRA_BASE_URL (or --host), JIRA_EMAIL and JIRA_API_TOKEN are present and
    // ABORTS the command with a clear, actionable error BEFORE any pm-store read
    // or Jira REST call happens.
    //
    // IMPORTANT runtime fact: the pm-cli preflight-override runtime wraps this
    // callback in a try/catch that SWALLOWS any throw into a non-fatal warning
    // (extension_preflight_override_failed) and lets the command proceed. So a
    // bare `throw` here can NOT fail-fast. To genuinely abort BEFORE the command
    // body runs we print the actionable message and `process.exit()` directly —
    // process termination bypasses the runtime's catch. Verified functionally.
    // -----------------------------------------------------------------------
    api.registerPreflight({
      commands: ["jira sync", "jira import", "jira export", "jira-sync import"],
      run: (ctx: PreflightOverrideContext) => {
        // `PreflightOverrideContext` declares `command`/`options` as required, but
        // the optional-chaining + `??` fallbacks are kept as defensive no-ops so
        // a future runtime that omits a field cannot turn a typed read into a
        // crash here (parity with the pre-typing behaviour).
        const command: string = ctx?.command ?? "";
        const options: Record<string, unknown> = ctx?.options ?? {};
        const env = command === "jira-sync import" ? legacyImporterEnv(options) : process.env;
        if (jiraPreflightShouldFailFast(command, options, env)) {
          const diag = diagnoseCreds(options, env);
          process.stderr.write(jiraPreflightErrorMessage(command, diag) + "\n");
          process.exit(EXIT_CODE.USAGE);
        }
        // Success / not-applicable: silent pass-through (no decision delta).
        return {};
      },
    });

    api.registerCommand({
      name: "jira plan-transition",
      description: "Plan a permitted Jira lifecycle transition without writes",
      intent: "Discover current-user transitions and required fields, returning a plan or actionable refusal",
      examples: ["pm jira plan-transition --issue PROJ-123 --to closed --json"],
      flags: [
        { long: "--issue", value_name: "key", description: "Jira issue key" },
        { long: "--to", value_name: "status", description: "Desired pm lifecycle status" },
        { long: "--transition", value_name: "id", description: "Disambiguate a permitted transition" },
        { long: "--fields", value_name: "json", description: "Explicit transition-screen values (JSON object)" },
        { long: "--status-map", value_name: "map", description: "JiraStatus=pm_status overrides" },
        { long: "--host", value_name: "url", description: "HTTPS Jira base URL" },
      ],
      async run(ctx) {
        return runTransitionPlan(ctx.options);
      },
    });

    // -----------------------------------------------------------------------
    // Command: pm jira sync (legacy name; kept for back-compat)
    // -----------------------------------------------------------------------
    api.registerCommand({
      name: "jira sync",
      description: "Sync Jira issues into pm items",
      intent: "Import or update pm items from a Jira project using the Jira REST API",
      examples: [
        "pm jira sync --project PROJ",
        "pm jira sync --project PROJ --max-results 200",
        "pm jira sync --jql 'project = PROJ AND assignee = currentUser()'",
        "pm jira sync --project PROJ --status open --dry-run",
        "pm jira sync --project PROJ --assignee currentUser() --updated-since -7d",
        "pm jira sync --project PROJ --issue-type Bug --status-map 'QA=blocked,Done=closed'",
        "pm jira sync --project PROJ --map 'issuetype=Task,assignee=skip'",
        "pm jira sync --project PROJ --atomic # recoverable batch import (pm-cli >=2026.7.20)",
      ],
      flags: PULL_FLAGS,
      async run(ctx) {
        return runImport(ctx.options, bindJiraHostInvocation(ctx));
      },
    });

    // -----------------------------------------------------------------------
    // importer — `pm jira import` (native import pipeline)
    // -----------------------------------------------------------------------
    api.registerFlags("jira import", PULL_FLAGS);
    api.registerFlags("jira export", EXPORT_FLAGS);
    api.registerFlags("jira-sync import", [...PULL_FLAGS, ...CREDENTIAL_FLAGS]);

    api.registerImporter("jira", async (ctx: ImportExportContext) => {
      return runImport(optionsOrEmpty(ctx.options), bindJiraHostInvocation(ctx));
    });

    // -----------------------------------------------------------------------
    // importer — `jira-sync` (legacy SDK invocation options)
    // Credentials may arrive via SDK options or the environment.
    // -----------------------------------------------------------------------
    api.registerImporter("jira-sync", async (ctx: ImportExportContext) => {
      const options = optionsOrEmpty(ctx.options);
      const persistence = bindJiraHostInvocation(ctx);
      const env = legacyImporterEnv(options);
      if (readBooleanOption(options, "atomic") || readBooleanOption(options, "dry-run")) {
        return runImportWithEnv(options, persistence, {}, env);
      }
      const creds = resolveCreds(options, env);
      const { project, customJql, maxResults, statusMap, fieldMap, statuses } = await readImportScope(options, persistence);

      if (!project && !customJql) {
        throw createCommandError(
          "jira-sync importer requires either options.project or options.jql",
          EXIT_CODE.USAGE
        );
      }

      const jql = buildJql(readJqlFilters(options));

      console.error(`[jira-sync] Fetching issues with JQL: ${jql}`);
      const issues = await fetchAllJiraIssues(
        creds.baseUrl,
        creds.authHeader,
        jql,
        maxResults,
        (fetched, jiraTotal) =>
          console.error(`[jira-sync] ${formatImportProgress(fetched, jiraTotal, maxResults)}`)
      );
      console.error(`[jira-sync] Importing ${issues.length} issues`);

      const syncExtras = issues.reduce((n, i) => (countIssueExtras(i).hasExtras ? n + 1 : n), 0);
      if (syncExtras > 0) {
        console.error(
          `[jira-sync] Note: ${syncExtras} issue(s) carry attachments/comments that are NOT imported.`
        );
      }

      const local = indexJiraItems(await readPmItems(persistence));
      const registry = (await importPmSdk()).resolveWorkspaceRelationshipKindRegistry();
      // Map each issue when its turn comes, so a malformed one cannot hold back those before it.
      const items = function* () {
        for (const issue of issues) yield { issue, item: issueToItem(issue, creds.baseUrl, { statusMap, fieldMap, statuses }) };
      };
      const { created, relations, leftOut, refusals, note } =
        await importOrdinaryItems(persistence, items(), local, creds.baseUrl, registry, fieldMap, "[jira-sync] ");
      console.error(`[jira-sync] Done. Imported ${created} issues${note}.`);
      return { imported: created, total: issues.length, ...relationReport(relations, leftOut), ...refusals };
    });

    // -----------------------------------------------------------------------
    // exporter — `pm jira export` (render pm items as Jira-create payloads)
    // Default: print the JSON payloads. With --push AND creds AND --project,
    // POST each payload to Jira's create-issue API.
    // -----------------------------------------------------------------------
    api.registerExporter("jira", async (ctx: ImportExportContext) => {
      const options = optionsOrEmpty(ctx.options);
      const push = readBooleanOption(options, "push");
      const dryRun = readBooleanOption(options, "dry-run");
      const rich = readBooleanOption(options, "rich");
      const updateExistingFlag = readBooleanOption(options, "update-existing");
      const project = readStringOptionAliased(options, "project", "project-key");
      const fieldMap = parseFieldMap(readStringOptionAliased(options, "map", "field-map"));
      const persistence = bindJiraHostInvocation(ctx);
      const items = await readPmItems(persistence);

      // --dry-run: build and PRINT the exact Jira mutations that WOULD be made
      // from the current pm items, without resolving creds or hitting the
      // network. Uses --host if given else a placeholder base so the endpoint
      // shape is still inspectable offline.
      if (dryRun) {
        const baseUrl =
          readStringOption(options, "host") ??
          (process.env["JIRA_BASE_URL"]?.trim() || JIRA_PREVIEW_BASE);
        const plan = buildExportPlan(items, baseUrl, {
          projectKey: project,
          fieldMap,
          richMapping: rich,
        });
        const creates = plan.entries.filter((e) => e.op === "create").length;
        const updates = plan.entries.filter((e) => e.op === "update").length;
        // Mirror what a real --push would do: updates are only applied with
        // --update-existing; otherwise they are skipped. Surface that here so
        // the preview matches the live behavior exactly.
        const updateVerb = updateExistingFlag ? "update" : "skip";
        console.error(`[dry-run] No network call will be made.`);
        console.error(
          `[dry-run] Would issue ${creates} create` +
            `${updateExistingFlag ? ` + ${updates} update` : ""} Jira mutation(s)` +
            `${updateExistingFlag ? "" : ` (and ${updates} skip — pass --update-existing to PUT them)`}.`
        );
        for (const entry of plan.entries.slice(0, 20)) {
          if (entry.op === "update") {
            console.error(
              `[dry-run]   ${updateVerb.toUpperCase()} ${entry.method} ${entry.endpoint} (existing ${entry.existingKey}) :: ${entry.payload.fields.summary}`
            );
          } else {
            console.error(
              `[dry-run]   CREATE ${entry.method} ${entry.endpoint} :: ${entry.payload.fields.summary}`
            );
          }
        }
        if (plan.entries.length > 20) {
          console.error(`[dry-run]   ... and ${plan.entries.length - 20} more`);
        }
        return { dryRun: true, pushed: false, updateExisting: updateExistingFlag, plan };
      }

      if (push) {
        // Resolve creds first so the missing-creds path returns a structured
        // createCommandError before we ever build payloads or hit the network.
        const creds = resolveCreds(options);
        if (!project) {
          throw createCommandError(
            "--push requires --project <KEY> (the target Jira project for new issues).",
            EXIT_CODE.USAGE
          );
        }
        const updateExisting = readBooleanOption(options, "update-existing");
        const plan = buildExportPlan(items, creds.baseUrl, {
          projectKey: project,
          fieldMap,
          richMapping: rich,
        });

        // Per-item failure isolation: a single bad item (invalid issuetype, a
        // required custom field, a 4xx, ...) is caught + counted + logged and
        // the batch CONTINUES, instead of a mid-batch throw that abandons every
        // remaining item. Errors are streamed to stderr by runExportPush.
        let createContract: unknown;
        const contractFile = readStringOption(options, "create-contract");
        if (contractFile !== undefined) {
          const input = readCreateContract(contractFile);
          if ("kind" in input) throw createCommandError(input.remediation, EXIT_CODE.USAGE);
          createContract = input.value;
        }
        const { created, updated, unchanged, skipped, failed, failures } = await runExportPush(
          plan,
          { authHeader: creds.authHeader, updateExisting, createContract },
          { post: httpsPost, put: httpsPut, get: httpsGet, link: (id, { key, url }, sent) => persistence.link(id, jiraProvenance(key, url), sent) }
        );

        console.error(
          `Created ${created} issue(s) in Jira project ${project}.` +
            (updateExisting
              ? ` Updated ${updated} existing issue(s), ${unchanged} had no changes.`
              : skipped > 0
                ? ` Skipped ${skipped} item(s) that already have a Jira key (pass --update-existing to PUT them).`
                : "") +
            (failed > 0 ? ` Failed ${failed} item(s) (see errors above).` : "")
        );

        if (failed > 0 && created === 0 && updated === 0) {
          // Nothing landed at all — surface a non-zero exit so callers/CI notice,
          // but only after the whole batch was attempted and reported.
          throw createCommandError(
            `pm jira export --push failed: all ${failed} item(s) errored (see above).`
          );
        }

        return { pushed: true, created, updated, unchanged, skipped, failed, failures, project };
      }

      const baseUrl =
        readStringOption(options, "host") ??
        (process.env["JIRA_BASE_URL"]?.trim() || JIRA_PREVIEW_BASE);
      const plan = buildExportPlan(items, baseUrl, {
        projectKey: project,
        fieldMap,
        richMapping: rich,
      });
      const payloads = plan.entries.map((e) => e.payload);
      // Route the human preview to STDERR so stdout stays a single stream
      // (the SDK host renders our return object to stdout). Writing the
      // payloads to stdout here used to interleave JSON (this preview) with
      // trailing YAML (the host-rendered return), corrupting `pm jira
      // export --json`. The returned object now carries the full plan entries
      // (op/method/endpoint/payload) — the same array-of-entries shape as
      // `pm github export`'s `plan` field — so machine consumers get the
      // complete, actionable export plan as clean parseable JSON.
      console.error(JSON.stringify(payloads, null, 2));
      return { exported: payloads.length, pushed: false, dryRun: true, plan: plan.entries };
    });

    // -----------------------------------------------------------------------
    // Command: pm jira validate — credential / readiness diagnostics.
    // Never performs a network call and never leaks the token or email; it
    // reports presence booleans + a redacted host preview. --json returns the
    // structured object (the global --json flag controls rendering).
    // -----------------------------------------------------------------------
    api.registerCommand({
      name: "jira validate",
      description: "Check Jira credential / base-URL readiness (no secrets leaked, no network)",
      intent: "Diagnose whether pm-jira has the env/config it needs to talk to Jira",
      examples: ["pm jira validate", "pm jira validate --json", "pm jira validate --host https://co.atlassian.net"],
      flags: VALIDATE_FLAGS,
      async run(ctx) {
        const diag = diagnoseCreds(optionsOrEmpty(ctx.options));
        const json = Boolean(ctx.global?.json);
        if (!json) {
          // Human-readable summary on stderr; the returned object is what pm
          // renders to stdout. Never print the token/email values.
          console.error(diag.ready ? "Jira credentials: READY" : "Jira credentials: NOT READY");
          console.error(`  base URL present: ${diag.baseUrlPresent} (source: ${diag.baseUrlSource})`);
          if (diag.hostPreview) console.error(`  host: ${diag.hostPreview}`);
          console.error(`  email present:    ${diag.emailPresent}`);
          console.error(`  token present:    ${diag.tokenPresent}`);
          if (!diag.ready) console.error(`  missing: ${diag.missing.join(", ")}`);
        }
        // Return the object: in --json mode pm serializes it; otherwise pm
        // renders a compact view. Either way we do not corrupt stdout.
        return diag;
      },
    });

    // -----------------------------------------------------------------------
    // hooks — opt-in export-on-write GATE (no Jira write is performed yet; see
    // handlePushOnWrite, which evaluates the conditions and returns).
    // Gated on PM_JIRA_PUSH_ON_WRITE being truthy AND full creds present. When
    // disabled or unconfigured it is a strict no-op. The pm hook runtime already
    // swallows any throw from a hook into a warning, so this can NEVER fail the
    // user's pm command; we additionally guard internally for clarity.
    // -----------------------------------------------------------------------
    api.hooks.onWrite(async (hookCtx: OnWriteHookContext) => {
      // `OnWriteHookContext` is structurally assignable to `handlePushOnWrite`'s
      // loose `{ path?; scope?; op? }` param, so it flows through unchanged —
      // no cast, and the runtime guard inside `decidePushOnWrite` stays.
      handlePushOnWrite(hookCtx, process.env);
    });
  },
});
