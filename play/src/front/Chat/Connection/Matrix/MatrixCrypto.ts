import type { initRustCrypto as startRust } from "./MatrixCryptoRuntime";
import { downloadMatrixCrypto } from "./downloadMatrixCrypto";

let pending: ReturnType<typeof downloadMatrixCrypto> | undefined;
let attempt = 0;

// Only cache the module, never an account's keys or initialized crypto client.
export function loadMatrixCrypto() {
    return (pending ??= downloadMatrixCrypto(attempt++));
}

// Let the connection observe a failed prefetch even if it finished before the
// map opened. Only that connection schedules the next attempt.
export async function waitForMatrixCrypto() {
    const download = loadMatrixCrypto();
    try {
        await download;
    } catch (error) {
        if (pending === download) pending = undefined;
        throw error;
    }
}

// The SDK's original startup, key migration, and verification setup stay in the SDK.
export async function initRustCrypto(...args: Parameters<typeof startRust>) {
    const crypto = await loadMatrixCrypto();
    return crypto.initRustCrypto(...args);
}
