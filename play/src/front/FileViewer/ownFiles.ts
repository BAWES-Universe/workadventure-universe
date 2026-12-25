/**
 * Whether a nearby chat file sits where our uploader keeps files. Its address comes with the message: a page at any
 * other address is not fetched until the person asks for it.
 */
let known: Promise<string[]> | undefined;

function absolute(address: string): string {
    return new URL(address, window.location.href).href;
}

async function addresses(): Promise<string[]> {
    // Read when first needed: the chat's cards load without the game's settings (in tests).
    const { UPLOADER_URL } = await import("../Enum/EnvironmentVariable");
    const own = absolute(`${(UPLOADER_URL ?? "").replace(/\/+$/, "")}/upload-file/`);
    try {
        const response = await fetch(`${UPLOADER_URL}/config`);
        const config = (await response.json()) as { fileAddresses?: unknown };
        const listed = Array.isArray(config.fileAddresses) ? config.fileAddresses : [];
        return [own, ...listed.filter((item): item is string => typeof item === "string").map(absolute)];
    } catch {
        // Ask again next time: the uploader's own path is all that is sure until then.
        known = undefined;
        return [own];
    }
}

export async function isOurFile(address: string): Promise<boolean> {
    known ??= addresses();
    const file = absolute(address);
    return (await known).some((prefix) => file.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`));
}
