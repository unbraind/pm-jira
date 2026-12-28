/** Value-bearing option inventory; regression tests reconcile it with actual registrations. */
export declare const JIRA_OPTION_TABLE: Readonly<Record<string, readonly string[]>>;
/** A parsed `--map` as a flat record: each recognized Jira field key holds its pm target, which is `skip` or `ignore` to drop the field. */
export type FieldMap = Record<string, string>;
/**
 * Whether a `--map` marks any of the given fields as skipped ("skip"/"ignore").
 *
 * @param fieldMap - The parsed field map (may be undefined).
 * @param keys - The jira-side field keys to check.
 * @returns True when at least one key is mapped to skip/ignore.
 */
export declare function fieldMapSkips(fieldMap: FieldMap | undefined, ...keys: string[]): boolean;
/**
 * Validate the whole supplied bag before defaults, alias selection, I/O or credentials.
 * Only undefined denotes an omitted option. Every string is trimmed once and must
 * remain nonempty; known options also enforce their scalar type. The returned
 * shallow snapshot is immutable, so later caller edits cannot bypass validation.
 * Reusing that snapshot does not repeat validation; raw bags are always rechecked.
 */
export declare function parseJiraOptions(input: unknown): Record<string, unknown>;
//# sourceMappingURL=option-boundary.d.ts.map