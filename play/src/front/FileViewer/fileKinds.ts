import { CODE_EXTENSIONS } from "./codeHighlight";

/** The ways the file viewer can show a file. Each reader is loaded only when a file of its kind opens. */
export type FileViewerKind =
    | "pdf"
    | "image"
    | "markdown"
    | "text"
    | "json"
    | "code"
    | "csv"
    | "word"
    | "slides"
    | "oldword"
    | "excel"
    | "audio";

const KIND_BY_EXTENSION: Record<string, FileViewerKind> = {
    pdf: "pdf",
    md: "markdown",
    txt: "text",
    json: "json",
    csv: "csv",
    docx: "word",
    pptx: "slides",
    // Word 97 to 2003: the viewer opens to say it cannot show these, and offers the download.
    doc: "oldword",
    xlsx: "excel",
    xls: "excel",
    ods: "excel",
    jpg: "image",
    jpeg: "image",
    png: "image",
    gif: "image",
    webp: "image",
    bmp: "image",
    svg: "image",
    // Audio plays in the window's own player, from a chat's Files: its cards in the chat keep playing there.
    mp3: "audio",
    m4a: "audio",
    wav: "audio",
    ogg: "audio",
    oga: "audio",
    opus: "audio",
    aac: "audio",
    flac: "audio",
    weba: "audio",
    // Code (a script, a stylesheet) is shown as colored text: nothing in it runs. An HTML file is the one the viewer
    // runs, locked away from the game (htmlPage.ts), with its code one tap away.
    ...Object.fromEntries(CODE_EXTENSIONS.map((extension) => [extension, "code" as const])),
};

const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    webp: "image/webp",
    bmp: "image/bmp",
    svg: "image/svg+xml",
};

/**
 * The kinds a chat file card opens in the viewer. Pictures in chat keep the picture viewer, and videos and audio keep
 * playing in the chat, so they are not listed. Zip and PowerPoint 97–2003 (.ppt) files stay downloads.
 */
export const CHAT_VIEWER_KINDS: ReadonlySet<FileViewerKind> = new Set<FileViewerKind>([
    "pdf",
    "markdown",
    "text",
    "json",
    "code",
    "csv",
    "word",
    "slides",
    "oldword",
    "excel",
]);

/** The kinds a map's "Open file" shows in the viewer: the formats the map editor lets a map maker upload. */
export const MAP_VIEWER_KINDS: ReadonlySet<FileViewerKind> = new Set<FileViewerKind>(["pdf", "image"]);

/** The kinds that are text the viewer decodes itself (no reader library). */
export const TEXT_KINDS: ReadonlySet<FileViewerKind> = new Set<FileViewerKind>([
    "markdown",
    "text",
    "json",
    "code",
    "csv",
]);

/** The kinds a browser has no viewer for, so "Open in new tab" has nothing to open (Ctrl or Cmd click saves them). */
export const NO_BROWSER_VIEWER_KINDS: ReadonlySet<FileViewerKind> = new Set<FileViewerKind>([
    ...TEXT_KINDS,
    "word",
    "slides",
    "oldword",
    "excel",
]);

/** The lower-case extension of a file name. A "#" or "?" in a name ("Invoice #12.pdf") is part of the name. */
export function extensionOf(name: string | undefined): string {
    if (!name) return "";
    const lastDot = name.lastIndexOf(".");
    const lastSlash = name.lastIndexOf("/");
    return lastDot > lastSlash ? name.slice(lastDot + 1).toLowerCase() : "";
}

/** The lower-case extension a link's path ends with, without its host, query or fragment. */
export function extensionOfLink(link: string | undefined): string {
    const path = link?.split(/[?#]/)[0].replace(/^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/]*/i, "");
    return extensionOf(path);
}

/** The file name a link ends with, without its query or fragment ("file" when it ends with none). */
export function fileNameOfLink(link: string): string {
    const lastSegment = link.split("?")[0].split("#")[0].split("/").pop() ?? "";
    try {
        return decodeURIComponent(lastSegment) || "file";
    } catch {
        return lastSegment || "file";
    }
}

/** The kind of reader a file name asks for, or undefined when the viewer has none for it. */
export function fileKindOf(name: string | undefined): FileViewerKind | undefined {
    return KIND_BY_EXTENSION[extensionOf(name)];
}

/** The kind of reader a link asks for, or undefined when the viewer has none for it. */
export function fileKindOfLink(link: string | undefined): FileViewerKind | undefined {
    return KIND_BY_EXTENSION[extensionOfLink(link)];
}

/** Whether a tap on a chat card for this file opens the viewer (otherwise the card stays a download). */
export function chatFileOpensInViewer(name: string | undefined): boolean {
    const kind = fileKindOf(name);
    return kind !== undefined && CHAT_VIEWER_KINDS.has(kind);
}

export function imageMimeTypeOf(name: string | undefined): string {
    return IMAGE_MIME_BY_EXTENSION[extensionOf(name)] ?? "application/octet-stream";
}

export interface FileBadge {
    /** The short text on the badge. */
    label: string;
    color: string;
    /** The file's kind in words, after the badge on a chat card ("Markdown · 3 KB"). */
    kindName: string;
}

const BADGE_BY_KIND: Record<FileViewerKind, FileBadge> = {
    pdf: { label: "PDF", color: "#E53935", kindName: "PDF" },
    image: { label: "IMG", color: "#5b6b82", kindName: "Picture" },
    markdown: { label: "MD", color: "#5b6b82", kindName: "Markdown" },
    text: { label: "TXT", color: "#5b6b82", kindName: "Text" },
    json: { label: "JSON", color: "#5b6b82", kindName: "JSON" },
    code: { label: "CODE", color: "#5b6b82", kindName: "Code" },
    csv: { label: "CSV", color: "#1e7145", kindName: "CSV" },
    slides: { label: "PPTX", color: "#BF400C", kindName: "PowerPoint" },
    word: { label: "DOCX", color: "#2b579a", kindName: "Word" },
    oldword: { label: "DOC", color: "#2b579a", kindName: "Word" },
    excel: { label: "XLSX", color: "#1e7145", kindName: "Excel" },
    audio: { label: "MP3", color: "#c2571a", kindName: "Audio" },
};

/**
 * The badge of a file the viewer opens, from its kind. A spreadsheet's badge shows its own ending (XLSX, XLS, ODS), and
 * so does code (JS, TS) and a web page (HTML, which is a "Web page file"). Audio says its ending in words too ("MP3 · 2.1 MB"), as its name is often just "Audio".
 */
export function badgeOfKind(kind: FileViewerKind, name?: string): FileBadge {
    const badge = BADGE_BY_KIND[kind];
    if (kind !== "excel" && kind !== "code" && kind !== "audio") return badge;
    const extension = extensionOf(name).toUpperCase();
    if (kind === "audio") return { ...badge, label: extension || badge.label, kindName: extension || badge.kindName };
    // An HTML file runs as a page, so it is not called code.
    if (extension === "HTML" || extension === "HTM") return { ...badge, label: extension, kindName: "Web page file" };
    return { ...badge, label: extension || badge.label };
}

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
    return signature.every((value, index) => bytes[offset + index] === value);
}

/** Text in a Unicode form: UTF-8 (with or without a byte order mark) or UTF-16 with one. Other bytes are not text. */
export function textEncodingOf(bytes: Uint8Array): "utf-8" | "utf-16le" | "utf-16be" {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
    return "utf-8";
}

function looksLikeText(bytes: Uint8Array): boolean {
    // A zero byte in the first few kilobytes is a binary file (UTF-16 text has them by design, and says so up front).
    if (textEncodingOf(bytes) !== "utf-8") return true;
    if (bytes.subarray(0, 8192).includes(0)) return false;
    // Text in an older code page (Windows-1252, Windows-1256, as some spreadsheets export) is not UTF-8: it would show
    // as broken letters, so it opens as "Can't preview" with the download instead. A letter cut at the end of the
    // part checked is not an error.
    try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, 65536), { stream: bytes.length > 65536 });
        return true;
    } catch {
        return false;
    }
}

/**
 * Whether the bytes are what the name says. A file that is not (a renamed web page, a cut-off download, a locked
 * file) is shown as "Can't preview this file" instead of being handed to a reader.
 */
export function bytesMatchKind(kind: FileViewerKind, name: string, bytes: Uint8Array): boolean {
    if (bytes.length === 0) return false;
    if (kind === "pdf") {
        // The header may follow a few bytes of junk, within the first kilobyte (what PDF readers accept).
        const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
        return head.includes("%PDF-");
    }
    if (TEXT_KINDS.has(kind)) return looksLikeText(bytes);
    // A Word or PowerPoint file is a zip with a local file header.
    if (kind === "word" || kind === "slides") return startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]);
    if (kind === "oldword") return false;
    if (kind === "excel") {
        // .xlsx and .ods are zip files ("PK"). .xls is an old Office file; a password-locked .xlsx is one too.
        if (extensionOf(name) === "xls") return startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
        return startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]);
    }
    switch (extensionOf(name)) {
        case "png":
            return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47]);
        case "jpg":
        case "jpeg":
            return startsWith(bytes, [0xff, 0xd8, 0xff]);
        case "gif":
            return startsWith(bytes, [0x47, 0x49, 0x46, 0x38]);
        case "webp":
            return startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8);
        case "bmp":
            return startsWith(bytes, [0x42, 0x4d]);
        case "svg": {
            const head = new TextDecoder("utf-8").decode(bytes.subarray(0, 4096));
            return /<svg[\s>]/i.test(head);
        }
        default:
            return false;
    }
}

/** "2.4 MB", "310 KB": the size shown on a chat card. */
export function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    const megabytes = bytes / (1024 * 1024);
    return `${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`;
}
