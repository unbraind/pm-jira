/** Bounded file input shared by the Jira preview and selection adapters. */
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
/** Read a bounded regular JSON file, retaining failure details for the calling adapter. */
export function readContractJson(file, maxBytes) {
    let fd;
    try {
        fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    }
    catch {
        return { error: "open" };
    }
    let failure;
    try {
        if (!fstatSync(fd).isFile())
            return { error: "not_regular" };
        const buffer = Buffer.alloc(maxBytes + 1);
        let bytes = 0;
        while (bytes < buffer.length) {
            const count = readSync(fd, buffer, bytes, buffer.length - bytes, null);
            if (count === 0)
                break;
            bytes += count;
        }
        if (bytes === buffer.length)
            return { error: "limit" };
        try {
            return { value: JSON.parse(buffer.subarray(0, bytes).toString("utf8")) };
        }
        catch {
            return { error: "json" };
        }
    }
    catch {
        failure = { error: "read" };
    }
    finally {
        closeSync(fd);
    }
    return failure;
}
//# sourceMappingURL=contract-file.js.map