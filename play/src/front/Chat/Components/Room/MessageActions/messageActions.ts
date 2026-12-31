import type { ChatMessage, ChatMessageContent, ChatMessageType } from "../../../Connection/ChatConnection";
import { isSvgAttachmentUrl } from "../../../../Utils/AttachmentUrls";
import { botIdFromChatId } from "../../../Bots/BotChatStatus";
import { isPageFile } from "../../../../FileViewer/htmlPage";
import { unwrapLinks } from "../../../LinkPreview/ChatLinks";

/** The reactions offered in one tap, in the order they are shown (phones show all, the desktop bar the first three). */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🎉"] as const;
export const DESKTOP_QUICK_REACTIONS = QUICK_REACTIONS.slice(0, 3);

const MEDIA_TYPES: ReadonlySet<ChatMessageType> = new Set(["image", "file", "audio", "video", "gallery"]);
const TEXT_TYPES: ReadonlySet<ChatMessageType> = new Set(["text", "proximity"]);
const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"]);

export interface SaveableFile {
    url: string;
    name: string;
}

function extensionOf(url: string): string | undefined {
    const path = url.split("?")[0].split("#")[0];
    const lastSegment = path.split("/").pop() ?? "";
    if (!lastSegment.includes(".")) return undefined;
    return lastSegment.split(".").pop()?.toLowerCase();
}

function fileNameFromUrl(url: string): string {
    // A data: URL (an SVG picture) has no name in it: its last "/" is inside the MIME type.
    if (url.startsWith("data:")) return isSvgAttachmentUrl(url) ? "image.svg" : "file";
    const path = url.split("?")[0].split("#")[0];
    const lastSegment = path.split("/").pop();
    if (!lastSegment) return "file";
    try {
        return decodeURIComponent(lastSegment);
    } catch {
        return lastSegment;
    }
}

export function isImageUrl(url: string): boolean {
    if (isSvgAttachmentUrl(url)) return true;
    const extension = extensionOf(url);
    return extension !== undefined && IMAGE_EXTENSIONS.has(extension);
}

/**
 * Every file a message carries, with the name it was uploaded under where we know it.
 * A gallery keeps its first file in `url` and the others in `urls`; `fileNames` lists all names in that order.
 */
export function getSaveableFiles(type: ChatMessageType, content: ChatMessageContent): SaveableFile[] {
    if (!MEDIA_TYPES.has(type)) return [];
    if (content.deferred && content.url === undefined) {
        return [{ url: content.deferred.address, name: content.filename ?? content.body }];
    }
    const files: SaveableFile[] = [];
    // A URL listed twice is saved once. Names stay paired by position in the full list, as the gallery shows them.
    [content.url, ...(content.urls ?? [])].forEach((url, index, all) => {
        if (!url || all.indexOf(url) !== index) return;
        let knownName = content.fileNames?.[index] ?? (index === 0 ? content.filename : undefined);
        // A Matrix file has no filename field: its body is the file name and its URL has no extension.
        if (!knownName && index === 0 && looksLikeFileName(content.body ?? "")) knownName = content.body.trim();
        files.push({ url, name: knownName && knownName.trim() !== "" ? knownName : fileNameFromUrl(url) });
    });
    return files;
}

function looksLikeFileName(text: string): boolean {
    return /^[^\n/\\]{1,200}\.[a-z0-9]{2,5}$/i.test(text.trim());
}

/** Plain text of a message body, which may hold HTML (Matrix). Parsing with DOMParser runs no script. */
export function bodyToPlainText(body: string): string {
    if (!/[<&]/.test(body)) return body.trim();
    const documentFromBody = new DOMParser().parseFromString(unwrapLinks(body, true), "text/html");
    return (documentFromBody.body.textContent ?? "").trim();
}

/** The text "Copy text" copies: the message, or the caption sent with a file. Undefined when there is none. */
export function getCopyableText(type: ChatMessageType, content: ChatMessageContent): string | undefined {
    if (!TEXT_TYPES.has(type) && !MEDIA_TYPES.has(type)) return undefined;
    // A forwarded message copies the note and the forwarded words, as they read in the chat
    if (content.forwarded) {
        // Already the words as they were written: read as plain text, not as HTML a second time
        const parts = [content.forwarded.note, content.forwarded.words]
            .map((part) => unwrapLinks(part).trim())
            .filter((part) => part !== "");
        return parts.length > 0 ? parts.join("\n\n") : undefined;
    }
    const text = bodyToPlainText(content.body ?? "");
    if (text === "") return undefined;
    // A Matrix file's body is its file name, not a caption.
    if (MEDIA_TYPES.has(type) && getSaveableFiles(type, content).some((file) => file.name === text)) return undefined;
    return text;
}

/**
 * The words of a message as they were written (a text, or the caption sent with a file), for forwarding: the same words the message itself shows,
 * so a forwarded copy reads like the original. Not read as HTML (a code span with a tag in it keeps its tag). Undefined when there are none.
 */
export function getForwardableWords(type: ChatMessageType, content: ChatMessageContent): string | undefined {
    if (!TEXT_TYPES.has(type) && !MEDIA_TYPES.has(type)) return undefined;
    const text = (content.plainBody ?? content.body ?? "").trim();
    if (text === "") return undefined;
    // A Matrix file's body is its file name, not a caption.
    if (MEDIA_TYPES.has(type) && getSaveableFiles(type, content).some((file) => file.name === text)) return undefined;
    return text;
}

/**
 * The text a sender typed under a picture or video. A Matrix file's body is its name when it equals the file name
 * (or when there is no caption at all): that is not text to show under the picture.
 */
export function getMediaCaption(content: ChatMessageContent): string | undefined {
    const body = content.body?.trim() ?? "";
    if (body === "") return undefined;
    if (content.filename !== undefined && content.filename.trim() === body) return undefined;
    return content.body;
}

export type ReplySummary =
    | { kind: "text"; text: string }
    | { kind: "photos"; count: number; thumbnail: string; caption: string | undefined }
    | { kind: "files"; count: number; name: string; caption: string | undefined }
    | { kind: "video"; caption: string | undefined }
    | { kind: "audio"; caption: string | undefined; voice: boolean };

/** What a reply quotes, in a form the reply box and the quote can show: text, photos (with a thumbnail) or files. */
export function summarizeForReply(type: ChatMessageType, content: ChatMessageContent): ReplySummary {
    const caption = getCopyableText(type, content);
    if (!MEDIA_TYPES.has(type)) return { kind: "text", text: caption ?? "" };
    const files = getSaveableFiles(type, content);
    if (type === "video") return { kind: type, caption };
    if (type === "audio") return { kind: type, caption, voice: content.isVoice === true };
    const images = files.filter((file) => isImageUrl(file.url));
    if (type === "image" || (images.length > 0 && images.length === files.length)) {
        return { kind: "photos", count: Math.max(files.length, 1), thumbnail: files[0]?.url ?? "", caption };
    }
    return { kind: "files", count: Math.max(files.length, 1), name: files[0]?.name ?? "", caption };
}

/**
 * The one line a chat list row or a desktop notification shows for a message. Text stays as it is; a picture, video
 * or voice message says what it is (or shows its caption) instead of its file name. A document keeps its name.
 * The text comes back as it was sent: the row turns it into one plain line, the notification shows it as it is.
 * It works from the message alone: a file's URL is loaded later, so it is not there yet when a message arrives.
 */
export function previewLine(
    type: ChatMessageType,
    content: ChatMessageContent,
    labels: {
        photo: string;
        photos: (count: number) => string;
        files: (count: number) => string;
        video: string;
        voice: string;
        audio: string;
    }
): string {
    // A forwarded message has no words in its body: its note, else what was forwarded, is the line
    if (!MEDIA_TYPES.has(type))
        return content.forwarded ? content.forwarded.note.trim() || content.forwarded.words : content.body ?? "";
    const body = (getMediaCaption(content) ?? content.forwarded?.note ?? "").trim();
    // A gallery's body can be the name of any of its files.
    const caption = content.fileNames?.some((name) => name.trim() === body) ? "" : body;
    if (caption !== "") return caption;
    switch (type) {
        case "image":
            return labels.photo;
        case "gallery": {
            const names = content.fileNames ?? [content.url, ...(content.urls ?? [])].filter((url) => !!url);
            const count = Math.max(names.length, 1 + (content.urls?.length ?? 0));
            // Several files are not all pictures: say so when we know it from their names.
            if (!names.every((name) => name && isImageUrl(name))) return labels.files(count);
            return count > 1 ? labels.photos(count) : labels.photo;
        }
        case "video":
            return labels.video;
        case "audio":
            return content.isVoice === true ? labels.voice : labels.audio;
        default:
            return content.filename?.trim() || content.fileNames?.[0] || (content.body ?? "");
    }
}

/** True when every saveable file is an image, so the menu can say "Save photo" instead of "Save file". */
export function areAllPhotos(files: SaveableFile[]): boolean {
    return files.length > 0 && files.every((file) => isImageUrl(file.url));
}

/**
 * Whether a message's web page file is a card that runs nothing until it is tapped: a Brick sent it, or nearby chat no
 * longer knows who did (they left before it arrived, so it could have been one).
 */
export function showsPageAsCard(message: Pick<ChatMessage, "isMyMessage" | "brickDirect" | "sender">): boolean {
    if (message.isMyMessage) return false;
    const { sender } = message;
    return (
        message.brickDirect === true ||
        sender?.isBot === true ||
        // Nearby chat's stand-in for a sender it does not know
        sender?.uuid === "0" ||
        botIdFromChatId(sender?.chatId) !== undefined
    );
}

/** Whether such a card is the whole message: then it has no bubble behind it, as a Brick's artifact card has none. */
export function pageCardStandsAlone(
    message: Pick<ChatMessage, "isMyMessage" | "brickDirect" | "sender">,
    type: ChatMessageType,
    content: ChatMessageContent
): boolean {
    if (type !== "file" || !showsPageAsCard(message) || content.mediaGone || content.mediaFailed) return false;
    const { filename } = content;
    const hasCaption = Boolean(content.body?.trim()) && content.body !== filename;
    return filename !== undefined && isPageFile(filename) && !hasCaption;
}

/** The web page file of such a message, for its "Code" action: its card has no button of its own for that. */
export function pageCodeFile(
    message: Pick<ChatMessage, "isMyMessage" | "brickDirect" | "sender">,
    type: ChatMessageType,
    content: ChatMessageContent
): SaveableFile | undefined {
    if (type !== "file" || !showsPageAsCard(message) || content.mediaGone || content.mediaFailed) return undefined;
    // The same address as the card's, so the window is the one that card shows as open
    const url = content.deferred?.address ?? content.url;
    const name = content.filename ?? getSaveableFiles(type, content)[0]?.name;
    return url !== undefined && name !== undefined && isPageFile(name) ? { url, name } : undefined;
}
