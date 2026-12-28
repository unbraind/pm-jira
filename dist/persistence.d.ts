import type { CommitItemMutationsOptions, CommitItemMutationsResult } from "@unbrained/pm-cli/sdk";
import type { ImportExportContext } from "@unbrained/pm-cli/sdk/authoring";
import { type PmSdkModule } from "./sdk-importer.ts";
/** Coordinates on a standalone call. The SDK field conveys no workspace authority. */
type JiraInvocation = Pick<ImportExportContext, "pm_root" | "sdk" | "global">;
/** Direct SDK callers can supply a tracker root or reuse an existing binding. */
export type JiraPersistenceTarget = string | JiraPersistence | JiraInvocation;
/**
 * Pin one filesystem tracker before asynchronous work can change the process cwd.
 * The SDK owns validation, locks, history, completeness and batch recovery.
 * This binding adds no database emulation and makes no snapshot-isolation claim.
 */
export declare class JiraPersistence {
    /** Absolute tracker identity, shared by every SDK persistence operation. */
    readonly pmRoot: string;
    /** Declared author for transaction validation and standalone filesystem writes. */
    readonly invocationAuthor?: string;
    /** Observable scope of this implementation; no native database support is claimed. */
    readonly capabilities: Readonly<{
        readonly backend: "filesystem";
        readonly completeRead: "certified-corpus";
        readonly batchWrite: "recoverable-compensation";
    }>;
    /** Bind synchronously, without accessing the tracker or loading extensions. */
    constructor(target: string | JiraInvocation);
    /** Read all bodies and lifecycle states using the SDK completeness contract. */
    readComplete(): Promise<import("@unbrained/pm-cli/sdk").PmCompleteListResult>;
    /** Read authoritative settings for this tracker, including its identifier prefix. */
    readSettings(): Promise<import("@unbrained/pm-cli/sdk").PmSettings>;
    /** Create through the SDK with the same extension behavior as ordinary imports. */
    create(options: Parameters<PmSdkModule["create"]>[0]): Promise<import("@unbrained/pm-cli/sdk").CreateResult>;
    /** Change a field of an item this import created, such as its parent or its links, through the same authority that created it. */
    update(id: string, options: Parameters<PmSdkModule["update"]>[1]): Promise<import("@unbrained/pm-cli/sdk").UpdateResult>;
    /** Save the link to a new Jira issue in its item. The item's own words stay behind the marker. If Jira got the description because there is no body, it becomes the body as well, where later changes are pushed from. */
    link(id: string, marker: string, sent: string): Promise<void>;
    /** Older filesystem peers lack the public journal or revision reader. */
    supportsReconciliation(): Promise<boolean>;
    /** Read the validated journal through the same authority that owns this binding. */
    transaction(transactionId: string): Promise<import("@unbrained/pm-cli/sdk").WorkspaceTransactionJournal | undefined>;
    /** Read a full authoritative item hash without deriving it from list projections. */
    revision(id: string): Promise<string>;
    /** Read the original provenance description from a verified first item version. */
    createdDescription(id: string): Promise<string | undefined>;
    /** Read the last two verified audit entries, including an item's retained tombstone. */
    lastItemEvents(id: string): Promise<Pick<NonNullable<Awaited<ReturnType<PmSdkModule["runHistory"]>>["history"]>[number], "op" | "message">[]>;
    /** Finish an interrupted rollback and persist the replacement identity through the SDK. */
    supersedeTransaction(transactionId: string, supersededBy: string, author: string, reason: string): Promise<import("@unbrained/pm-cli/sdk").WorkspaceTransactionJournal>;
    /** Run an explicitly selected filesystem coordinator with our pinned root. */
    commit(options: Omit<CommitItemMutationsOptions, "pmRoot">, coordinator: (options: CommitItemMutationsOptions) => Promise<CommitItemMutationsResult>): Promise<CommitItemMutationsResult>;
    /** Prefer the host coordinator, falling back only to the compatible filesystem SDK. */
    commitWithHost(options: Omit<CommitItemMutationsOptions, "pmRoot">, coordinator: () => Promise<(options: CommitItemMutationsOptions) => Promise<CommitItemMutationsResult>>, override?: (options: CommitItemMutationsOptions) => Promise<CommitItemMutationsResult>): Promise<CommitItemMutationsResult>;
}
/** Reuse a binding or synchronously pin a path at the public operation boundary. */
export declare function bindJiraPersistence(target: JiraPersistenceTarget): JiraPersistence;
/** Attach the trusted dispatcher client without accepting it on standalone coordinates. */
export declare function bindJiraHostInvocation(ctx: JiraInvocation): JiraPersistence;
export {};
//# sourceMappingURL=persistence.d.ts.map