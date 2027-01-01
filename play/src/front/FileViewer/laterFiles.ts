/**
 * A chat file that is not downloaded yet (a big web page file waits for its "Load" tap) still has Save, Send to and
 * Forward: they hold its address here and it is fetched when one of them needs it.
 */
const PREFIX = "later-file:";

const waiting = new Map<string, () => Promise<string | undefined>>();

/** The address that stands for a file not downloaded yet. */
export function laterAddress(id: string, fetchAddress: () => Promise<string | undefined>): string {
    const address = `${PREFIX}${id}`;
    waiting.set(address, fetchAddress);
    return address;
}

/** Lets go of a file when the message holding it goes. A newer message under the same id keeps its own. */
export function forgetLaterAddress(id: string, fetchAddress: () => Promise<string | undefined>): void {
    const address = `${PREFIX}${id}`;
    if (waiting.get(address) === fetchAddress) waiting.delete(address);
}

export function isLaterAddress(address: string): boolean {
    return address.startsWith(PREFIX);
}

/** Only the open sheet holds this reference if the timeline is rebuilt. No read until the person sends. */
export function captureFileAddress(address: string): () => Promise<string> {
    if (!isLaterAddress(address)) return () => Promise.resolve(address);
    const fetchAddress = waiting.get(address);
    return async () => {
        const resolved = await fetchAddress?.();
        if (resolved === undefined) throw new Error("The file could not be fetched");
        return resolved;
    };
}

export function resolveFileAddress(address: string): Promise<string> {
    return captureFileAddress(address)();
}
