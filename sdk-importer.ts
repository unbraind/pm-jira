/**
 * sdk-importer.ts — the `@unbrained/pm-cli/sdk` loader and its process cache.
 *
 * This lives outside `index.ts` on purpose. The resolver cache is process-wide,
 * so once a real resolve succeeds the import-failure, not-a-function and
 * "prior attempt failed" branches in `resolveCommitItemMutations` become
 * unreachable in the same process, and the caller-supplied `importSdk`
 * parameter cannot reach them either because it returns before the cache logic
 * runs. Covering those branches therefore needs a seam that swaps the loader
 * and clears the cache.
 *
 * Keeping that seam here rather than in `index.ts` keeps it off the package's
 * entry point: `package.json` points `main` and `types` at `dist/index.js` and
 * `dist/index.d.ts`, so nothing here appears in the published API surface or
 * its declarations. The package's own tests import this module directly.
 */

import type * as PmSdk from "@unbrained/pm-cli/sdk";

/** The namespace resolved by the peer SDK loader. */
export type PmSdkModule = typeof PmSdk;

/** Default loader for the peer SDK, shared by expected errors, ordinary creates and atomic imports. */
function defaultImportPmSdk(): Promise<PmSdkModule> {
  // eslint-disable-next-line no-restricted-syntax -- The lazy peer loader preserves SDK resolution diagnostics and the loader seam.
  return import("@unbrained/pm-cli/sdk");
}

/** The loader in effect. Production always uses {@link defaultImportPmSdk}. */
let importer: () => Promise<PmSdkModule> = defaultImportPmSdk;

/**
 * Load the pm SDK through the loader currently in effect.
 *
 * @returns The resolved SDK module namespace.
 */
export function importPmSdk(): Promise<PmSdkModule> {
  return importer();
}

/**
 * Replace the SDK loader.
 *
 * NOT PART OF THE SUPPORTED API, and not reachable through the package entry
 * point — the double-underscore name and this module's placement are both the
 * contract. Passing `undefined` restores the default loader. Callers are
 * responsible for clearing any cache keyed on the previous loader.
 *
 * @param replacement - Replacement loader, or `undefined` to restore the default.
 */
export function __setPmSdkImporterForTests(replacement?: () => Promise<unknown>): void {
  importer = replacement ? () => replacement() as Promise<PmSdkModule> : defaultImportPmSdk;
}
