/** Shared value predicates for strict Jira JSON contracts. */
/** Require every mandatory key and reject all unexpected enumerable keys. */
export function keys(value, required, optional = []) {
    return required.every(key => Object.hasOwn(value, key)) &&
        Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}
/** Reject sparse, oversized or property-bearing arrays. */
export function dense(value, max) {
    return Array.isArray(value) && value.length <= max && Object.keys(value).length === value.length &&
        Array.from({ length: value.length }, (_, i) => Object.hasOwn(value, i)).every(Boolean);
}
/** Bound text without changing whitespace or admitting control characters. */
export function payloadText(value, max) {
    return typeof value === "string" && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}
//# sourceMappingURL=contract-values.js.map