/**
 * Jira Cloud issue import/export extension for pm-cli.
 * Pulls are fully fetched and mapped before writes; callers opt into atomic
 * SDK transactions. Exports require an explicit push flag to mutate Jira.
 */
import type { ExtensionApi } from "@unbrained/pm-cli/sdk/authoring";
import type { BulkItemCreateMutation, CommitItemMutationsOptions, CommitItemMutationsResult } from "@unbrained/pm-cli/sdk";
import { type FieldMap } from "./option-boundary.ts";
export type { FieldMap } from "./option-boundary.ts";
import { type PmSdkModule } from "./sdk-importer.ts";
import { type JiraPersistenceTarget } from "./persistence.ts";
export { bindJiraPersistence, JiraPersistence } from "./persistence.ts";
export type { JiraPersistenceTarget } from "./persistence.ts";
import { type ItemRelations, type RelationEdge, type RelationLeftOut } from "./relations.ts";
import type { JiraCreatePreviewResult } from "./create-preview.ts";
export { previewJiraCreate, compileJiraCreate as buildJiraCreateBody } from "./create-preview.ts";
export type { JiraCreateSources, JiraCreateCompilation, JiraCreateReference, JiraCreateValue, JiraCreateField, JiraCreateMetadata, JiraCreatePreviewInput, JiraCreateRefusal, JiraCreateDiagnostic, JiraCreatePreview, JiraCreatePreviewResult } from "./create-preview.ts";
export { captureAdfEvidence, replayAdfEvidence } from "./adf-evidence.ts";
export type { AdfJson, AdfSourceNode, AdfSource, AdfCaptureInput, AdfEvidenceNode, AdfEvidencePacket, AdfEvidenceRefusal, AdfCaptureResult, AdfReplayResult } from "./adf-evidence.ts";
export { explainJqlSelectionChanges } from "./jql-selection.ts";
export type { JqlSelectionPage, JqlVisibilityEvidence, JqlSelectionSnapshot, JqlSelectionOptions, JqlSelectionRefusalCode, JqlSelectionRefusal, JqlSelectionChange, JqlSelectionExplanation, JqlSelectionResult } from "./jql-selection.ts";
/** Host-owned semantic codes and expected-error factory resolved through the supported loader. */
declare const { createPmCliExpectedError, isPmCliExpectedError, EXIT_CODE, WorkspaceTransactionInterruptedError, validateWorkspaceTransactionIdentity }: typeof import("@unbrained/pm-cli/sdk");
export { EXIT_CODE };
/** Create a host-recognized expected failure, retaining the package's default exit code. */
export declare function createCommandError(message: string, exitCode?: number): import("@unbrained/pm-cli/sdk").PmCliExpectedError;
/** One link between two issues, as Jira lists it on each of them. */
export interface JiraIssueLink {
    /** The link type with its two directions: `inward` describes the inward issue, `outward` the outward issue. */
    type: {
        name: string;
        inward: string;
        outward: string;
    };
    /** The issue the link points to when it is the inward one. */
    inwardIssue?: {
        key: string;
    };
    /** The issue the link points to when it is the outward one. */
    outwardIssue?: {
        key: string;
    };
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
                content?: Array<{
                    type: string;
                    text?: string;
                }>;
            }>;
        } | null;
        status: {
            name: string;
            statusCategory: {
                key: string;
            };
        };
        priority?: {
            name: string;
        } | null;
        labels?: string[];
        components?: Array<{
            name: string;
        }>;
        assignee?: {
            displayName: string;
            emailAddress: string;
        } | null;
        duedate?: string | null;
        fixVersions?: Array<{
            name: string;
        }>;
        issuetype?: {
            name: string;
        } | null;
        customfield_10020?: Array<{
            name?: string;
        }> | {
            name?: string;
        } | null;
        parent?: {
            key: string;
        } | null;
        issuelinks?: JiraIssueLink[] | null;
        attachment?: Array<unknown> | null;
        comment?: {
            total?: number;
            comments?: Array<unknown>;
        } | null;
    };
}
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
export declare function mapJiraPriority(jiraPriority: string | undefined): PmPriority;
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
export declare function mapJiraStatus<S extends string = PmStatus>(jiraStatus: string, statusMap?: Record<string, S>): PmStatus | S;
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
export declare function mapJiraStatusCategory(categoryKey: string | undefined): PmStatus;
/**
 * Map a Jira issue type onto a pm item type.
 *
 * Defaults follow pm's common type vocabulary; a `--map issuetype=<pmType>`
 * override can replace the result for a custom workflow.
 *
 * @param jiraType - The Jira issue-type name.
 * @returns The pm item type.
 */
export declare function mapJiraIssueType(jiraType: string | undefined): string;
/**
 * Reverse-map a pm priority to its Jira priority name (for export).
 *
 * @param priority - The pm priority (1–4) or numeric value.
 * @returns The Jira priority name.
 */
export declare function mapPmPriorityToJira(priority: PmPriority | number | undefined): string;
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
export declare function normalizePmStatusInput(value: string | undefined): PmStatus | undefined;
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
export declare function resolveStatusFilter(value: string | undefined): StatusFilterResolution;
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
export declare function parseFieldMap(raw: string | undefined): FieldMap | undefined;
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
export declare function parseStatusMap(raw: string | undefined): Record<string, PmStatus> | undefined;
/** Parse the map for a project, whose own statuses are targets, too. */
export declare function parseStatusMap(raw: string | undefined, statuses: ProjectStatuses): Record<string, string> | undefined;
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
export declare function jqlQuote(value: string): string;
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
export declare function jqlQuoteAlways(value: string): string;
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
export declare function buildJql(filters: JqlFilters): string;
/**
 * Read the convenience JQL filters off a loose options bag.
 *
 * Tolerates both kebab- and camel-case keys (the pm CLI normalizes flags to
 * camelCase).
 *
 * @param options - The raw option object from the command handler.
 * @returns The resolved JQL filters.
 */
export declare function readJqlFilters(options: Record<string, unknown>): JqlFilters;
/**
 * Flatten a Jira Atlassian Document Format (ADF) description to plain text.
 *
 * Recursively walks the `content`/`text` nodes; returns an empty string for a
 * null/missing description.
 *
 * @param node - An ADF node, a leaf text node, or null/undefined.
 * @returns The concatenated plain text.
 */
export declare function adfToPlainText(node: JiraIssue["fields"]["description"] | {
    type: string;
    content?: unknown[];
    text?: string;
} | null | undefined): string;
/**
 * Render a plain-text body as a minimal ADF document.
 *
 * Wraps the text in a single paragraph so it can be POSTed to the Jira create
 * API. An empty body becomes a single space (Jira rejects an empty paragraph).
 *
 * @param text - The plain text to wrap.
 * @returns A minimal ADF doc.
 */
export declare function plainTextToAdf(text: string): {
    type: "doc";
    version: 1;
    content: Array<{
        type: "paragraph";
        content: Array<{
            type: "text";
            text: string;
        }>;
    }>;
};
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
export declare function jiraProvenance(key: string, browseUrl: string): string;
/**
 * Recover the Jira key and URL from a description's provenance marker.
 *
 * @param text - The text to scan (typically the item description).
 * @returns The key and URL, or `undefined` when no marker is present.
 */
export declare function extractJiraKey(text: string | undefined): {
    key: string;
    url: string;
} | undefined;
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
export declare function readStringOption(options: Record<string, unknown>, kebab: string): string | undefined;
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
export declare function readStringOptionAliased(options: Record<string, unknown>, ...kebabs: string[]): string | undefined;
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
export declare function readNumberOption(options: Record<string, unknown>, kebab: string): number | undefined;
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
export declare function readBooleanOption(options: Record<string, unknown>, kebab: string): boolean;
/**
 * Read the first non-empty string value under any of the given keys.
 *
 * @param options - The raw option object.
 * @param keys - The kebab-case keys to try, in priority order.
 * @returns The first non-empty value, or `undefined`.
 */
export declare function optionString(options: Record<string, unknown>, ...keys: string[]): string | undefined;
/**
 * Read the first finite numeric value under any of the given keys.
 *
 * @param options - The raw option object.
 * @param defaultValue - Returned when none of the keys yield a number.
 * @param keys - The kebab-case keys to try, in priority order.
 * @returns The first parsed number, or the default.
 */
export declare function optionInt(options: Record<string, unknown>, defaultValue: number, ...keys: string[]): number;
/**
 * Whether any of the given boolean keys reads as enabled.
 *
 * @param options - The raw option object.
 * @param keys - The kebab-case keys to check.
 * @returns True when at least one key is truthy.
 */
export declare function optionEnabled(options: Record<string, unknown>, ...keys: string[]): boolean;
/**
 * Validate and snapshot an option bag; only undefined denotes an omitted bag.
 * Present null, false, zero or empty strings are typed usage errors, preserving
 * the distinction between omitted configuration and unusable supplied input.
 */
export declare function optionsOrEmpty(options: Record<string, unknown> | undefined | null | false | "" | 0): Record<string, unknown>;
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
/** Resolve the HTTPS endpoint and separate Jira credentials, using a redacted usage refusal for invalid input. */
export declare function resolveCreds(options: Record<string, unknown>, envLike?: NodeJS.ProcessEnv): JiraCreds;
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
/**
 * Translate a lifecycle intent using only transitions available to the current user now.
 * Pass the issue GET response and GET transitions?expand=transitions.fields response.
 * Missing metadata, ambiguous targets and indirect paths refuse before any write.
 * Required values must be supplied explicitly, even when Jira advertises a default.
 * This checks screen membership, set operations and allowed values, not server validators.
 */
export declare function planJiraTransition(intent: JiraTransitionIntent, issueResponse: unknown, transitionResponse: unknown): JiraTransitionPlan;
/**
 * Discover current status and permitted transitions using two authenticated GETs.
 * Errors are redacted typed refusals. No tracker access, git subprocess or POST occurs.
 */
export declare function discoverJiraTransitionPlan(intent: JiraTransitionIntent, options?: Record<string, unknown>): Promise<JiraTransitionPlan>;
/** Parse CLI intent once and let the host render the compact result as TOON or JSON. */
export declare function runTransitionPlan(options: Record<string, unknown>): Promise<JiraTransitionPlan>;
/** Credential readiness of one invocation, reported without any secret value: only
 * booleans, the source of the base URL, the names of the missing variables and a
 * hostname-only preview that is safe to print. */
export interface CredDiagnostics {
    ready: boolean;
    baseUrlPresent: boolean;
    emailPresent: boolean;
    tokenPresent: boolean;
    baseUrlSource: "option" | "env" | "none";
    hostPreview?: string;
    missing: string[];
}
/** Decide whether the Jira credentials are present for an invocation, taking the base
 * URL from --host ahead of JIRA_BASE_URL. Makes no network call and never returns
 * the token or the email. */
export declare function diagnoseCreds(options: Record<string, unknown>, envLike?: NodeJS.ProcessEnv): CredDiagnostics;
/** True when the command will reach Jira over the network, which is when the
 * credential gate applies. A dry run never counts, whatever the command. */
export declare function isMutatingJiraInvocation(command: string, options: Record<string, unknown>): boolean;
/** True when a mutating invocation lacks ready credentials; the caller then stops
 * it before any work and reports {@link jiraPreflightErrorMessage}. */
export declare function jiraPreflightShouldFailFast(command: string, options: Record<string, unknown>, envLike?: NodeJS.ProcessEnv): boolean;
/** Build the actionable fail-fast message. Mirrors resolveCreds' guidance and
 * never echoes any secret value — only the names of the missing variables. */
export declare function jiraPreflightErrorMessage(command: string, diag: CredDiagnostics): string;
/** Classify a non-2xx Jira REST response into an actionable error message.
 * Auth failures (401/403) get a dedicated, prescriptive message that names the
 * likely root causes (expired/revoked token, wrong email, MFA/API-token
 * mismatch, missing scopes) and points at the token-management URL — so a
 * generic "Jira API error 401" never leaves a user guessing. Other status codes
 * fall through to the compact body preview, the first 200 characters when the
 * body is text. Pure + offline-testable. */
export declare function classifyHttpError(statusCode: number | undefined, body: unknown): string;
/** Report fetched issues without inventing a total for Cloud cursor searches. */
export declare function formatImportProgress(fetched: number, jiraTotal: number | undefined, maxResults: number): string;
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
export declare function issueToItem(issue: JiraIssue, baseUrl: string, optionsOrStatusMap?: IssueMapOptions | Record<string, string>): IssueToItem;
/** One Jira issue that the tracker refused, with the reason it gave. */
export interface ImportFailure {
    /** Jira key of the refused issue. */
    ref: string;
    op: "create";
    message: string;
}
/** What an import did with relations: how many it wrote and left out, and at most {@link LEFT_OUT_LIMIT} of those with their reasons. Absent when the issues had none. */
export interface RelationReport {
    relations?: number;
    relations_left_out?: {
        count: number;
        relations: RelationLeftOut[];
    };
}
/**
 * The bound `commitItemMutations` signature the atomic path calls. Resolved
 * once per process via a dynamic `import("@unbrained/pm-cli/sdk")`; injectable
 * through {@link ImportRunOptions.commitItemMutations} for tests.
 */
type CommitItemMutations = (options: CommitItemMutationsOptions) => Promise<CommitItemMutationsResult>;
/**
 * Clear the cached `commitItemMutations` resolution.
 *
 * NOT PART OF THE SUPPORTED API. Paired with
 * `__setPmSdkImporterForTests` in `sdk-importer.ts`: swapping the loader is
 * only observable once the cache keyed on the previous loader is dropped.
 */
export declare function __resetCommitItemMutationsCacheForTests(): void;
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
export declare function resolveCommitItemMutations(importSdk?: () => Promise<Partial<PmSdkModule>>): Promise<CommitItemMutations>;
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
export declare function deriveAtomicTransactionId(jql: string, issueKeys: readonly string[]): string;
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
export declare function buildAtomicCreateMutation(item: IssueToItem, jiraKey: string, transactionId: string, idPrefix: string, normalizeItemId: (input: string, prefix: string) => string, relations?: ItemRelations): BulkItemCreateMutation;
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
export declare function importJiraAtomic(pmRoot: JiraPersistenceTarget, jql: string, filtered: readonly {
    issue: JiraIssue;
    item: IssueToItem;
}[], opts: ImportRunOptions): Promise<{
    created: number;
    recovered: boolean;
    transactionId: string;
}>;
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
export declare function countIssueExtras(issue: JiraIssue): IssueExtras;
/** Build an enhanced Cloud request, encoding the opaque cursor without offsets. */
export declare function buildSearchRequest(baseUrl: string, jql: string, nextPageToken: string | undefined, maxResults: number): JiraSearchRequest;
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
    readSettings?: (pmRoot: string) => Promise<{
        id_prefix?: string;
    }>;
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
export declare function runImport(options: Record<string, unknown>, pmRoot: JiraPersistenceTarget, opts?: ImportRunOptions): Promise<{
    success: boolean;
    dryRun: boolean;
    jql: string;
    request: JiraSearchRequest;
    maxResults: number;
    project: string;
    atomic: boolean;
    statusFilter?: string | undefined;
    statusFilterMode?: "jira" | "none" | "pm" | undefined;
    pmStatusFilter?: PmStatus | undefined;
} | {
    failed?: number;
    failures?: ImportFailure[];
    relations?: number;
    relations_left_out?: {
        count: number;
        relations: RelationLeftOut[];
    };
    success: boolean;
    synced: number;
    imported: number;
    total: number;
    project: string;
    atomic?: boolean | undefined;
    transactionId?: string | undefined;
    summary: string;
}>;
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
export declare function mapPmTypeToJira(pmType: string | undefined, override?: string): string;
/**
 * Certify an unknown whole-corpus result with the public SDK, then validate
 * every field consumed by Jira payload construction and provenance matching.
 * The SDK certificate validates identifiers and receipts; it does not validate
 * the remaining item fields. No plan or write may consume an unchecked row.
 *
 * @param candidate - Complete-list answer to verify before using any item.
 * @returns Full, intact item rows including terminal work.
 */
export declare function certifyPmItems(candidate: unknown): Promise<PmItem[]>;
/**
 * Read the full tracker through the invocation client or a standalone SDK
 * read with extensions disabled and no page limit. The public SDK enforces
 * strict source reads and attaches a whole-corpus certificate; revalidation
 * also checks the fields this integration consumes before any writes.
 *
 * @param pmRoot - Explicit tracker root supplied by the host.
 * @returns Certified item rows with bodies and all lifecycle states.
 */
export declare function readPmItems(pmRoot: JiraPersistenceTarget): Promise<PmItem[]>;
type AtomicIssue = {
    issue: JiraIssue;
    item: IssueToItem;
};
/** The fields of an update. The type is sent with `--rich` only, and the description stays out while a linked item has words but no body: then nobody knows whether Jira's text was cleared. */
export interface JiraPlannedPayload {
    fields: Omit<JiraCreatePayload["fields"], "issuetype" | "description"> & Partial<Pick<JiraCreatePayload["fields"], "issuetype" | "description">>;
}
/** Jira issue fields emitted after the local corpus has passed certification. */
export interface JiraCreatePayload {
    fields: {
        project?: {
            key: string;
        };
        summary: string;
        description: ReturnType<typeof plainTextToAdf>;
        issuetype: {
            name: string;
        };
        labels: string[];
        priority?: {
            name: string;
        };
    };
}
/** Options of the payload transform: the project key, a `--map` and `richMapping`.
 * Without `richMapping` every item is a Task without a priority, the historical shape. */
export interface PayloadOptions {
    projectKey?: string;
    fieldMap?: FieldMap;
    richMapping?: boolean;
}
/** Convert a pm item to a Jira create payload. `projectKey` is optional so the
 * transform stays pure/testable; the exporter requires it before POSTing.
 * Accepts either a bare projectKey (back-compat) or a PayloadOptions object. A missing
 * or blank title becomes "(untitled)", labels have their whitespace replaced by dashes,
 * and every Jira marker URL in the body is validated. */
export declare function itemToJiraPayload(item: PmItem, projectKeyOrOptions?: string | PayloadOptions): JiraCreatePayload;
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
export declare function buildExportPlan(items: PmItem[], baseUrl: string, opts?: {
    projectKey?: string;
    fieldMap?: FieldMap;
    richMapping?: boolean;
}): ExportPlan;
/** The HTTP calls and the error log the push loop uses. Tests pass fakes for them so
 * the loop runs offline. */
export interface ExportPushDeps {
    post: (url: string, authHeader: string, payload: string) => Promise<string>;
    put: (url: string, authHeader: string, payload: string) => Promise<string>;
    /** Reads an issue before its update, so that only changed fields are sent. Without it an update sends every field. */
    get?: (url: string, authHeader: string) => Promise<string>;
    /** Saves the link to a new issue in its item. Without it the next push creates the issue again. */
    link?: (itemId: string, issue: {
        key: string;
        url: string;
    }, sent: string) => Promise<void>;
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
/** Preview each create in an export plan; each bounded result hashes the exact body apply will send. */
export declare function previewJiraExport(plan: ExportPlan, contract: unknown): JiraCreatePreviewResult[];
/** Validate every create against metadata before writes, omitting optional empties and isolating HTTP failures. */
export declare function runExportPush(plan: ExportPlan, opts: {
    authHeader: string;
    updateExisting: boolean;
    createContract?: unknown;
}, { post, put, get, link, logError }?: ExportPushDeps): Promise<ExportPushResult>;
/** Read-only decision describing whether the configured write mirror would act. */
export interface PushOnWriteDecision {
    shouldPush: boolean;
    reason: string;
}
/** Decide whether the onWrite hook would mirror a tracker write to Jira: only when
 * PM_JIRA_PUSH_ON_WRITE is truthy, the write is a project-scoped create or update, and
 * not a history or delete write. The reason explains a no-op so the hook log can. */
export declare function decidePushOnWrite(hookCtx: {
    path?: string;
    scope?: string;
    op?: string;
} | undefined, envLike?: NodeJS.ProcessEnv): PushOnWriteDecision;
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
export declare function handlePushOnWrite(hookCtx: {
    path?: string;
    scope?: string;
    op?: string;
} | undefined, envLike?: NodeJS.ProcessEnv, diagnose?: typeof diagnoseCreds): void;
declare const _default: {
    name: string;
    version: string;
    activate(api: ExtensionApi): void;
};
export default _default;
//# sourceMappingURL=index.d.ts.map