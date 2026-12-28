/** Filesystem persistence binding for the currently supported public PM SDK. */
import { isAbsolute, resolve } from "node:path";
import type { CommitItemMutationsOptions, CommitItemMutationsResult, PmClient } from "@unbrained/pm-cli/sdk";
import type { ImportExportContext } from "@unbrained/pm-cli/sdk/authoring";
import { importPmSdk, type PmSdkModule } from "./sdk-importer.ts";

/** Only registered dispatch, never a public coordinates argument, may bind a host client. */
const dispatchClients = new WeakMap<JiraPersistence, PmClient>();

/** Coordinates on a standalone call. The SDK field conveys no workspace authority. */
type JiraInvocation = Pick<ImportExportContext, "pm_root" | "sdk" | "global">;

/** Direct SDK callers can supply a tracker root or reuse an existing binding. */
export type JiraPersistenceTarget = string | JiraPersistence | JiraInvocation;

/**
 * Pin one filesystem tracker before asynchronous work can change the process cwd.
 * The SDK owns validation, locks, history, completeness and batch recovery.
 * This binding adds no database emulation and makes no snapshot-isolation claim.
 */
export class JiraPersistence {
  /** Absolute tracker identity, shared by every SDK persistence operation. */
  readonly pmRoot: string;

  /** Declared author for transaction validation and standalone filesystem writes. */
  readonly invocationAuthor?: string;

  /** Observable scope of this implementation; no native database support is claimed. */
  readonly capabilities = Object.freeze({
    backend: "filesystem",
    completeRead: "certified-corpus",
    batchWrite: "recoverable-compensation",
  } as const);

  /** Bind synchronously, without accessing the tracker or loading extensions. */
  constructor(target: string | JiraInvocation) {
    if (typeof target === "string") {
      this.pmRoot = resolve(target);
    } else {
      this.pmRoot = resolve(target.pm_root);
      this.invocationAuthor = target.global.author;
    }
    Object.freeze(this);
  }

  /** Read all bodies and lifecycle states using the SDK completeness contract. */
  async readComplete() {
    const host = dispatchClients.get(this);
    if (host) return host.listAllComplete({ includeBody: true });
    const sdk = await importPmSdk();
    return sdk.listAllComplete({ includeBody: true }, {
      pmRoot: this.pmRoot, cwd: this.pmRoot, noExtensions: true,
    });
  }

  /** Read authoritative settings for this tracker, including its identifier prefix. */
  async readSettings() {
    const sdk = await importPmSdk();
    return sdk.readSettings(this.pmRoot);
  }

  /** Create through the SDK with the same extension behavior as ordinary imports. */
  async create(options: Parameters<PmSdkModule["create"]>[0]) {
    return (await writer(this)).create(options);
  }

  /** Change a field of an item this import created, such as its parent or its links, through the same authority that created it. */
  async update(id: string, options: Parameters<PmSdkModule["update"]>[1]) {
    return (await writer(this)).update(id, options);
  }

  /** Save the link to a new Jira issue in its item. The item's own words stay behind the marker. If Jira got the description because there is no body, it becomes the body as well, where later changes are pushed from. */
  async link(id: string, marker: string, sent: string): Promise<void> {
    const { PmClient } = await importPmSdk();
    const client = dispatchClients.get(this) ?? new PmClient({ pmRoot: this.pmRoot, cwd: this.pmRoot, noExtensions: true, author: this.invocationAuthor });
    const { item } = await client.get(id, { depth: "deep" });
    const seeded = sent.trim() && !item.body && sent.trim() === item.description?.trim();
    await client.update(id, { description: item.description ? `${marker}\n\n${item.description}` : marker, ...(seeded ? { body: item.description } : {}) });
  }

  /** Older filesystem peers lack the public journal or revision reader. */
  async supportsReconciliation(): Promise<boolean> {
    const host = dispatchClients.get(this);
    if (host?.itemTransactions && typeof host.readItemRevision === "function") return true;
    const sdk = await importPmSdk();
    return typeof sdk.readWorkspaceTransaction === "function" && typeof sdk.readItemRevision === "function";
  }

  /** Read the validated journal through the same authority that owns this binding. */
  async transaction(transactionId: string) {
    const host = dispatchClients.get(this);
    if (host?.itemTransactions) return (await host.itemTransactions.status(transactionId))?.journal;
    return (await importPmSdk()).readWorkspaceTransaction(this.pmRoot, transactionId);
  }

  /** Read a full authoritative item hash without deriving it from list projections. */
  async revision(id: string) {
    const host = dispatchClients.get(this);
    if (host?.readItemRevision) return (await host.readItemRevision(id)).item_hash;
    return (await (await importPmSdk()).readItemRevision(id, { pmRoot: this.pmRoot, cwd: this.pmRoot })).item_hash;
  }

  /** Read the original provenance description from a verified first item version. */
  async createdDescription(id: string): Promise<string | undefined> {
    const host = dispatchClients.get(this);
    const client = host ?? new (await importPmSdk()).PmClient({
      pmRoot: this.pmRoot, cwd: this.pmRoot, noExtensions: true,
    });
    return (await client.get(id, { at: "1", full: true })).item.description;
  }

  /** Read the last two verified audit entries, including an item's retained tombstone. */
  async lastItemEvents(id: string): Promise<Pick<NonNullable<Awaited<ReturnType<PmSdkModule["runHistory"]>>["history"]>[number], "op" | "message">[]> {
    const host = dispatchClients.get(this);
    const sdk = await importPmSdk();
    const options = { verify: true, compact: false, order: "newest_first", limit: "2" } as const;
    try {
      const result = host
        ? await host.run("history", { id, options }) as Awaited<ReturnType<PmSdkModule["runHistory"]>>
        : await sdk.runHistory(id, options, { path: this.pmRoot });
      if (!result.verification?.ok || !result.history?.length) throw new Error("Cannot verify the SDK item audit history.");
      return result.history;
    } catch (error) {
      if (sdk.isPmCliExpectedError(error) && error.exitCode === sdk.EXIT_CODE.NOT_FOUND) return [];
      throw error;
    }
  }

  /** Finish an interrupted rollback and persist the replacement identity through the SDK. */
  async supersedeTransaction(transactionId: string, supersededBy: string, author: string, reason: string) {
    const host = dispatchClients.get(this);
    if (host?.itemTransactions) return (await host.itemTransactions.supersede(transactionId, supersededBy, { reason })).journal;
    const sdk = await importPmSdk();
    return (await sdk.abandonItemTransaction({ pmRoot: this.pmRoot, transactionId, supersededBy, author, reason })).journal;
  }

  /** Run an explicitly selected filesystem coordinator with our pinned root. */
  commit(options: Omit<CommitItemMutationsOptions, "pmRoot">,
    coordinator: (options: CommitItemMutationsOptions) => Promise<CommitItemMutationsResult>) {
    return coordinator({ ...options, pmRoot: this.pmRoot });
  }

  /** Prefer the host coordinator, falling back only to the compatible filesystem SDK. */
  async commitWithHost(options: Omit<CommitItemMutationsOptions, "pmRoot">,
    coordinator: () => Promise<(options: CommitItemMutationsOptions) => Promise<CommitItemMutationsResult>>,
    override?: (options: CommitItemMutationsOptions) => Promise<CommitItemMutationsResult>) {
    const host = dispatchClients.get(this);
    if (!override && host?.commitItemMutations) {
      const { author: _author, ...batch } = options;
      return host.commitItemMutations(batch);
    }
    return this.commit(options, override ?? await coordinator());
  }
}

/** The client of the host that dispatched a call, or one for the tracker alone. */
async function writer(binding: JiraPersistence): Promise<PmClient> {
  const { PmClient } = await importPmSdk();
  return dispatchClients.get(binding) ?? new PmClient({ pmRoot: binding.pmRoot, cwd: binding.pmRoot, author: binding.invocationAuthor });
}

/** Reuse a binding or synchronously pin a path at the public operation boundary. */
export function bindJiraPersistence(target: JiraPersistenceTarget): JiraPersistence {
  return target instanceof JiraPersistence ? target : new JiraPersistence(target);
}

/** Attach the trusted dispatcher client without accepting it on standalone coordinates. */
export function bindJiraHostInvocation(ctx: JiraInvocation): JiraPersistence {
  const binding = bindJiraPersistence(ctx);
  if (ctx.sdk?.client && isAbsolute(ctx.pm_root)) dispatchClients.set(binding, ctx.sdk.client);
  return binding;
}
