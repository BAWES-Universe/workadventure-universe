interface StorageRow {
    id: string | null;
    name: string | null;
    bytes: number;
}

interface ComputerStorage extends StorageRow {
    machineBytes: number | null;
    copyBytes: number | null;
    payer: "universe" | "person" | "unknown";
    state: "resting" | "working" | "cold" | null;
}

interface FileInventory extends StorageRow {
    chatBytes: number;
    resultBytes: number;
    pageBytes: number;
    unknown: boolean;
}

export interface StorageDetails {
    /** Missing on older answers. Null means unavailable, never an empty reading. */
    computerStorage?: ComputerStorage[] | null;
    fileInventory?: FileInventory[] | null;
}

type Raw = Record<string, unknown>;
const size = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

function computer(row: StorageRow, { machineBytes, copyBytes, payer, state }: Raw): ComputerStorage {
    const known = size(machineBytes) && size(copyBytes) && machineBytes + copyBytes === row.bytes;
    return {
        ...row,
        machineBytes: known ? machineBytes : null,
        copyBytes: known ? copyBytes : null,
        payer: payer === "universe" || payer === "person" ? payer : "unknown",
        state: known && (state === "resting" || state === "working" || state === "cold") ? state : null,
    };
}

function files(row: StorageRow, { chatBytes, resultBytes, pageBytes, unknown }: Raw): FileInventory | null {
    if (!size(chatBytes) || !size(resultBytes) || !size(pageBytes) || typeof unknown !== "boolean") return null;
    if (chatBytes + resultBytes + pageBytes !== row.bytes) return null;
    return { ...row, chatBytes, resultBytes, pageBytes, unknown };
}

function readRows<T extends StorageRow>(value: unknown, parse: (row: StorageRow, data: Raw) => T | null): T[] | null {
    if (!Array.isArray(value)) return null;
    const rows: T[] = [];
    for (const raw of value) {
        if (!raw || typeof raw !== "object" || !size(raw.bytes)) return null;
        // Only an attributed Brick can be opened. Never manufacture a target from its display name.
        const id = typeof raw.id === "string" && raw.id.trim() ? raw.id : null;
        const name = id && typeof raw.name === "string" && raw.name.trim() ? raw.name : null;
        const row = parse({ id, name, bytes: raw.bytes }, raw);
        if (!row) return null;
        rows.push(row);
    }
    return rows.sort((a, b) => b.bytes - a.bytes);
}

export function storageDetails(value: Raw, total: unknown): StorageDetails {
    const result: StorageDetails = {};
    if (value.computerStorage !== undefined) {
        const rows = readRows(value.computerStorage, computer);
        // Keep the authoritative Usage total if a malformed breakdown would disagree with it.
        result.computerStorage = size(total) && rows?.reduce((sum, row) => sum + row.bytes, 0) === total ? rows : null;
    }
    if (value.fileInventory !== undefined) {
        const rows = readRows(value.fileInventory, files);
        result.fileInventory = size(rows?.reduce((sum, row) => sum + row.bytes, 0)) ? rows : null;
    }
    return result;
}
