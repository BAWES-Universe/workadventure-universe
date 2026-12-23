import { mimeTypeManager } from "./MimeType";
import { isValidPlayAuthToken, playGameIdentifier } from "./PlayAuthToken";

/**
 * The one player upload taken without a room token: a guest talking to the Brick for guests before they have entered a
 * room, where there is no room token yet. It takes a guest's own game session (not a signed-in one), an upload marked for
 * the guest Brick, one file at a time, and only a picture, a document or a sound. The size is the uploader's own setting,
 * as for every upload. Every other upload needs a room token, as before.
 */

/** What the guest Brick reads or hears: pictures, documents and sound (a voice note is .m4a, .weba or .oga). */
const GUEST_BRICK_EXTENSIONS: ReadonlySet<string> = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "avif", "heic", "heif", "bmp",
  "pdf", "docx", "xlsx", "xls", "pptx", "ppsx", "txt", "md", "csv", "json",
  "m4a", "weba", "oga", "ogg", "opus", "mp3", "wav", "aac", "flac",
]);

/** Whether an upload that names no room token is a guest's upload for the guest Brick. */
export function isGuestBrickUpload(token: string | undefined, secretKey: string, purpose: unknown, fileCount: number): boolean {
  return (
    purpose === "guest-brick" &&
    fileCount === 1 &&
    playGameIdentifier(token, secretKey) !== null &&
    !isValidPlayAuthToken(token, secretKey)
  );
}

/** Whether the guest Brick takes a file of this name before its guest is in a room. The name decides what it is served as. */
export function guestBrickTakesFile(filename: string): boolean {
  const extension = mimeTypeManager.getExtensionByFileName(filename);
  return !!extension && GUEST_BRICK_EXTENSIONS.has(extension);
}
