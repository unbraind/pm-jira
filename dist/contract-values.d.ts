/** Shared value predicates for strict Jira JSON contracts. */
/** Require every mandatory key and reject all unexpected enumerable keys. */
export declare function keys(value: Record<string, unknown>, required: string[], optional?: string[]): boolean;
/** Reject sparse, oversized or property-bearing arrays. */
export declare function dense(value: unknown, max: number): value is unknown[];
/** Bound text without changing whitespace or admitting control characters. */
export declare function payloadText(value: unknown, max: number): value is string;
//# sourceMappingURL=contract-values.d.ts.map