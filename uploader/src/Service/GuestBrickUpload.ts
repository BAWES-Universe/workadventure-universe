import { mimeTypeManager } from "./MimeType";
import { isValidPlayAuthToken, playGameIdentifier } from "./PlayAuthToken";

/**
 * A signed-out guest's upload for the Brick for guests: their own game session (not a signed-in one) and an upload marked
 * for the guest Brick. One set of rules holds for every such upload, with or without a room token: one file at a time, and
 * only a picture, a document or a sound. The size is the uploader's own setting, as for every upload. It is also the one
 * player upload taken without a room token, since a guest who has not entered a room has none yet.
 */

/** What the guest Brick reads or hears: pictures, documents and sound (a voice note is .m4a, .weba or .oga). */
const GUEST_BRICK_EXTENSIONS: ReadonlySet<string> = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "avif", "heic", "heif", "bmp",
  "pdf", "docx", "xlsx", "xls", "pptx", "ppsx", "txt", "md", "csv", "json",
  "m4a", "weba", "oga", "ogg", "opus", "mp3", "wav", "aac", "flac",
]);

/** Whether an upload is a signed-out guest's upload for the guest Brick. */
export function isGuestBrickUpload(token: string | undefined, secretKey: string, purpose: unknown): boolean {
  return (
    purpose === "guest-brick" &&
    playGameIdentifier(token, secretKey) !== null &&
    !isValidPlayAuthToken(token, secretKey)
  );
}

/** Whether the guest Brick takes a file of this name from a guest. The name decides what it is served as. */
export function guestBrickTakesFile(filename: string): boolean {
  const extension = mimeTypeManager.getExtensionByFileName(filename);
  return !!extension && GUEST_BRICK_EXTENSIONS.has(extension);
}
