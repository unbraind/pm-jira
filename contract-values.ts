/** Shared value predicates for strict Jira JSON contracts. */

/** Require every mandatory key and reject all unexpected enumerable keys. */
export function keys(value: Record<string, unknown>, required: string[], optional: string[] = []): boolean {
  return required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

/** Reject sparse, oversized or property-bearing arrays. */
export function dense(value: unknown, max: number): value is unknown[] {
  return Array.isArray(value) && value.length <= max && Object.keys(value).length === value.length &&
    Array.from({ length: value.length }, (_, i) => Object.hasOwn(value, i)).every(Boolean);
}

/** Bound text without changing whitespace or admitting control characters. */
export function payloadText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}
