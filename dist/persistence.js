/** Filesystem persistence binding for the currently supported public PM SDK. */
import { isAbsolute, resolve } from "node:path";
import { importPmSdk } from "./sdk-importer.js";
const invocationClients = new WeakMap();
/**
 * Pin one filesystem tracker before asynchronous work can change the process cwd.
 * The SDK owns validation, locks, history, completeness and batch recovery.
 * This binding adds no database emulation and makes no snapshot-isolation claim.
 */
export class JiraPersistence {
    /** Absolute tracker identity, shared by every SDK persistence operation. */
    pmRoot;
    /** Invocation client carries the active extension schema and mutation author. */
    get hostClient() {
        return invocationClients.get(this);
    }
    /** Explicit host author for filesystem coordinators on older SDKs. */
    invocationAuthor;
    /** Observable scope of this implementation; no native database support is claimed. */
    capabilities = Object.freeze({
        backend: "filesystem",
        completeRead: "certified-corpus",
        batchWrite: "recoverable-compensation",
    });
    /** Bind synchronously, without accessing the tracker or loading extensions. */
    constructor(target) {
        if (typeof target === "string") {
            this.pmRoot = resolve(target);
        }
        else {
            this.pmRoot = resolve(target.pm_root);
            this.invocationAuthor = target.global.author;
        }
        Object.freeze(this);
    }
    /** Read all bodies and lifecycle states using the SDK completeness contract. */
    async readComplete() {
        if (this.hostClient)
            return this.hostClient.listAllComplete({ includeBody: true });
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
    async create(options) {
        if (this.hostClient)
            return this.hostClient.create(options);
        const { PmClient } = await importPmSdk();
        return new PmClient({ pmRoot: this.pmRoot, cwd: this.pmRoot, author: this.invocationAuthor }).create(options);
    }
    /** Commit through the resolved SDK coordinator without a per-call root override. */
    commit(options, coordinator) {
        return coordinator({ ...options, pmRoot: this.pmRoot });
    }
}
/** Reuse a binding or synchronously pin a path at the public operation boundary. */
export function bindJiraPersistence(target) {
    return target instanceof JiraPersistence ? target : new JiraPersistence(target);
}
/** Reuse the client of the SDK dispatch that entered a registered Jira handler. */
export function bindJiraHostInvocation(target) {
    const binding = new JiraPersistence(target);
    // Only registered dispatch supplies a client guaranteed to match the
    // absolute pm_root. A public caller can pair the root with a different client.
    const client = target.sdk?.client;
    if (client && isAbsolute(target.pm_root))
        invocationClients.set(binding, client);
    return binding;
}
//# sourceMappingURL=persistence.js.map