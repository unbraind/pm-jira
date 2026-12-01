/** Filesystem persistence binding for the currently supported public PM SDK. */
import { resolve } from "node:path";
import type { CommitItemMutationsOptions, CommitItemMutationsResult, PmClient } from "@unbrained/pm-cli/sdk";
import type { ImportExportContext } from "@unbrained/pm-cli/sdk/authoring";
import { importPmSdk, type PmSdkModule } from "./sdk-importer.ts";

/** Extension coordinates and the SDK client created by the invoking host. */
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

  /** Invocation client carries the active extension schema and mutation author. */
  readonly hostClient?: PmClient;
  /** Explicit host author for filesystem coordinators on older SDKs. */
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
      this.hostClient = target.sdk?.client;
      this.invocationAuthor = target.global.author;
    }
    Object.freeze(this);
  }

  /** Read all bodies and lifecycle states using the SDK completeness contract. */
  async readComplete() {
    if (this.hostClient) return this.hostClient.listAllComplete({ includeBody: true });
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
    if (this.hostClient) return this.hostClient.create(options);
    const { PmClient } = await importPmSdk();
    return new PmClient({ pmRoot: this.pmRoot, cwd: this.pmRoot, author: this.invocationAuthor }).create(options);
  }

  /** Commit through the resolved SDK coordinator without a per-call root override. */
  commit(options: Omit<CommitItemMutationsOptions, "pmRoot">,
    coordinator: (options: CommitItemMutationsOptions) => Promise<CommitItemMutationsResult>) {
    return coordinator({ ...options, pmRoot: this.pmRoot });
  }
}

/** Reuse a binding or synchronously pin a path at the public operation boundary. */
export function bindJiraPersistence(target: JiraPersistenceTarget): JiraPersistence {
  return target instanceof JiraPersistence ? target : new JiraPersistence(target);
}
