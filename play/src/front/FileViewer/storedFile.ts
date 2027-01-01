/**
 * The file buckets' public links send no CORS header: a picture from one shows, but a script cannot read its bytes, so
 * the viewer, a preview or a save would fail. The file server reads the same file for us, and answers only for links it
 * gave out itself. Undefined for a link it cannot have given out.
 */
export function storedFileLink(link: string, uploaderUrl: string | undefined): string | undefined {
    if (!uploaderUrl || !/^https?:\/\//i.test(link) || /[?#]/.test(link)) return undefined;
    return `${uploaderUrl.replace(/\/+$/, "")}/stored-file?link=${encodeURIComponent(link)}`;
}

/** `fetch`, asking the file server when the browser will not hand over a file's bytes from its own address. */
export const fetchStoredFile: typeof fetch = async (input, init) => {
    try {
        return await fetch(input, init);
    } catch (error) {
        if (typeof input !== "string" || init?.signal?.aborted) throw error;
        // Read only now: the viewer and "Send to" are also loaded where the game's settings are not
        const { UPLOADER_URL } = await import("../Enum/EnvironmentVariable");
        const other = storedFileLink(input, UPLOADER_URL);
        if (!other) throw error;
        const response = await fetch(other, init);
        if (!response.ok) throw error;
        return response;
    }
};
