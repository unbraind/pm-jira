type ContractReadFailure = "open" | "not_regular" | "limit" | "json" | "read";
/** Read a bounded regular JSON file, retaining failure details for the calling adapter. */
export declare function readContractJson(file: string, maxBytes: number): {
    value: unknown;
} | {
    error: ContractReadFailure;
};
export {};
//# sourceMappingURL=contract-file.d.ts.map