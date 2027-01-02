import { resolveFileAddress } from "../FileViewer/laterFiles";
import { sanitizeInlineMimeType } from "../Utils/InlineMimeType";
import { fetchStoredFile } from "../FileViewer/storedFile";

/**
 * A file made from a chat file's address, under the name it has: the same read Save does. Its type is kept only when it is a
 * passive one (a picture, song or video); a document type such as HTML goes on as a plain file.
 */
export async function fileFromAddress(url: string, name: string): Promise<File> {
    const response = await fetchStoredFile(await resolveFileAddress(url), { mode: "cors", credentials: "omit" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    return new File([blob], name, { type: sanitizeInlineMimeType(blob.type) });
}
