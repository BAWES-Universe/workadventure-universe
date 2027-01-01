import { derived, get, type Readable } from "svelte/store";
import { coWebsites, openedByPersonCoWebsite } from "../Stores/CoWebsiteStore";
import { lowerChatSheet } from "../Chat/ChatSheetStore";
import { bringOpenHereInFront } from "../Stores/SideWindowInFrontStore";
import {
    FileViewerCoWebsite,
    type FileViewerAudio,
    type FileViewerSource,
} from "../WebRtc/CoWebsite/FileViewerCoWebsite";
import { openSendTo } from "../Artifacts/sendToStore";
import { saveMessageFiles, sendFileTo } from "../Chat/Components/Room/MessageActions/availableActions";
import { extensionOf, fileKindOf, fileKindOfLink, MAP_VIEWER_KINDS, textEncodingOf } from "./fileKinds";
import { isLaterAddress, resolveFileAddress } from "./laterFiles";
import { fetchStoredFile } from "./storedFile";

/** The keys of the files the viewer has open now, for the cards of those files. */
export const openFileViewerKeys: Readable<ReadonlySet<string>> = derived(coWebsites, ($coWebsites) => {
    const keys = new Set<string>();
    for (const coWebsite of $coWebsites) {
        if (coWebsite instanceof FileViewerCoWebsite) keys.add(coWebsite.source.key);
    }
    return keys;
});

async function readBytes(response: Response): Promise<ArrayBuffer> {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.arrayBuffer();
}

/** Opens a link in a new tab as a person's own click would, with no access back to the game. */
function openLinkInNewTab(link: string): void {
    window.open(link, "_blank", "noopener,noreferrer");
}

function downloadBytes(name: string, bytes: ArrayBuffer): void {
    // Always a download type: the file's bytes never get a navigable blob of their own type.
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.rel = "noopener";
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// A text file opens in a new tab as plain text, whatever it holds: the browser shows it, and never runs it.
const PLAIN_TEXT = "text/plain";
const NEW_TAB_MIME_BY_EXTENSION: Record<string, string> = {
    pdf: "application/pdf",
    md: PLAIN_TEXT,
    txt: PLAIN_TEXT,
    csv: PLAIN_TEXT,
    json: PLAIN_TEXT,
};

/**
 * Hands a chat file to the browser's own viewer as a top-level tab, so drawing and signing stay one click away.
 * `tab` is a tab that was opened during the click; the file goes into it once it is read.
 */
function openBytesInNewTab(name: string, bytes: ArrayBuffer, tab: Window | null = null): void {
    const mimeType = NEW_TAB_MIME_BY_EXTENSION[extensionOf(name)];
    if (!mimeType) {
        tab?.close();
        downloadBytes(name, bytes);
        return;
    }
    // A text file says which Unicode form it is in up front: the tab is told the same, or UTF-16 would show as noise.
    const type = mimeType === PLAIN_TEXT ? `${PLAIN_TEXT};charset=${textEncodingOf(new Uint8Array(bytes))}` : mimeType;
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    if (tab) tab.location.href = url;
    else openLinkInNewTab(url);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Saves bytes the window already holds the way a chat file is saved: the share sheet on phones. */
async function saveReadFile(name: string, bytes: ArrayBuffer): Promise<void> {
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
    try {
        await saveMessageFiles([{ url, name }]);
    } finally {
        URL.revokeObjectURL(url);
    }
}

/** "Send to…" for bytes the window already holds. */
function sendReadFile(name: string, bytes: ArrayBuffer): void {
    openSendTo({
        fileName: name,
        makeFile: () => Promise.resolve(new File([bytes], name, { type: "application/octet-stream" })),
    });
}

/** Ctrl or Cmd click on a chat card: the file in the browser's own viewer, in a new tab. */
export function openChatFileInNewTab(file: { url: string; name: string }): void {
    // The tab opens now, inside the click: a tab opened after the file is read could be blocked as a pop-up.
    const tab = NEW_TAB_MIME_BY_EXTENSION[extensionOf(file.name)] ? window.open("about:blank", "_blank") : null;
    // The new tab must not reach back to the game.
    if (tab) tab.opener = null;
    fetchStoredFile(file.url)
        .then(readBytes)
        .then((bytes) => openBytesInNewTab(file.name, bytes, tab))
        .catch((error) => {
            tab?.close();
            console.warn("Could not open a chat file in a new tab", error);
        });
}

export interface ChatFileToOpen {
    /** The blob: URL chat already fetched the file into (with the sign-in token, so none goes into a link). */
    url: string;
    name: string;
    /** For a file the chat shows as a card: see `FileViewerSource.card`. */
    card?: FileViewerSource["card"];
    senderName?: string;
    sentByMe?: boolean;
    /** For an audio file: see `FileViewerAudio`. */
    inChat?: FileViewerAudio["inChat"];
    startPlaying?: boolean;
    startAt?: number;
    /** For an HTML file: see `FileViewerSource.showCode`. */
    showCode?: boolean;
    /** Opens at this place: a PDF's page, or a workbook's tab as the file numbers its tabs (both from 1). */
    start?: { page?: number; tab?: number };
}

/**
 * Opens a chat file in the window. Calling it again for the file that is open brings that panel back instead, except
 * a song asked to play (from its chat card): that one opens afresh, so it plays from where it was asked. On a phone
 * the chat sheet drops to its lowest height either way, so the file shows above it.
 */
export function openChatFileInViewer(file: ChatFileToOpen): void {
    const key = `chat:${file.url}`;
    lowerChatSheet();
    const existing = get(coWebsites).find(
        (coWebsite) => coWebsite instanceof FileViewerCoWebsite && coWebsite.source.key === key
    );
    // A code toggle or a link to a specific page or tab needs a fresh panel.
    const onCode = existing instanceof FileViewerCoWebsite && existing.source.showCode === true;
    if (existing && (file.showCode || onCode || file.start)) coWebsites.remove(existing);
    else if (existing && !(existing instanceof FileViewerCoWebsite && existing.source.audio && file.startPlaying)) {
        // Already open: with other panels open, it moves to the end, where the container shows the newest panel.
        if (get(coWebsites).length > 1) {
            coWebsites.remove(existing);
            coWebsites.add(existing);
        }
        // Tapped again with Orbit in front of the window: the window comes forward with the file.
        bringOpenHereInFront();
        return;
    }
    const isAudio = fileKindOf(file.name) === "audio";
    // Only one audio plays at a time, so the window holds one song: another takes its place.
    if (isAudio) {
        for (const other of get(coWebsites)) {
            if (other instanceof FileViewerCoWebsite && other.source.audio) coWebsites.remove(other);
        }
    }
    // A file the chat held back is reached through its message, which goes when the chat builds its list again. Once
    // the window has read it, its buttons work from what it read.
    const held = isLaterAddress(file.url);
    const source: FileViewerSource = {
        key,
        name: file.name,
        card: file.card,
        senderName: file.senderName,
        sentByMe: file.sentByMe,
        showCode: file.showCode,
        ...(file.start ? { start: file.start } : {}),
        audio: isAudio
            ? {
                  url: file.url,
                  inChat: file.inChat,
                  startPlaying: file.startPlaying,
                  startAt: file.startAt,
                  openOther: openChatFileInViewer,
              }
            : undefined,
        // A file the chat still holds back is fetched as the window asks for it.
        load: async (signal) => readBytes(await fetchStoredFile(await resolveFileAddress(file.url), { signal })),
        // The same save as the card's Download button and the message menu: the share sheet on phones.
        download: (bytes) =>
            held && bytes ? saveReadFile(file.name, bytes) : saveMessageFiles([{ url: file.url, name: file.name }]),
        // The same pick of who and what as the card's menu: the file is read again when Send is pressed
        sendTo: (bytes) =>
            held && bytes ? sendReadFile(file.name, bytes) : sendFileTo({ url: file.url, name: file.name }),
        openInNewTab: (bytes) => {
            if (bytes) openBytesInNewTab(file.name, bytes);
        },
    };
    coWebsites.add(openedByPersonCoWebsite(new FileViewerCoWebsite(source)));
}

export interface MapFileToOpen {
    /** The file's link with the map storage pass (`?token=`) that lets this player read it. */
    link: string;
    width?: number;
    closable?: boolean;
    hideUrl?: boolean;
}

/** The file name a map file link ends with. */
export function mapFileName(link: string): string {
    const path = link.split(/[?#]/)[0];
    const last = path.substring(path.lastIndexOf("/") + 1) || "file";
    try {
        return decodeURIComponent(last);
    } catch {
        return last;
    }
}

/**
 * A map object's or zone's file, for the viewer. The caller adds it to the panels like any other co-website, and
 * keeps the object's or zone's own options (width, can be closed, Hide URL, triggers).
 */
export function createMapFileViewer({ link, width, closable, hideUrl }: MapFileToOpen): FileViewerCoWebsite {
    const name = mapFileName(link);
    const source: FileViewerSource = {
        key: `map:${link.split(/[?#]/)[0]}`,
        name,
        // The map storage allows this fetch from the game (it answers with CORS headers).
        load: async (signal) => readBytes(await fetch(link, { signal })),
        // Hide URL keeps the address out of reach, so a file that could not be read has no link to fall back to.
        download: (bytes) => {
            if (bytes) downloadBytes(name, bytes);
            else if (!hideUrl) openLinkInNewTab(link);
        },
        downloadNeedsFile: hideUrl,
        // Hide URL keeps the address out of reach, as the panel's copy and open buttons did.
        openInNewTab: hideUrl ? undefined : () => openLinkInNewTab(link),
        openInNewTabFromLink: true,
    };
    return new FileViewerCoWebsite(source, width, closable, hideUrl);
}

/** Whether the viewer can show a map file with this link (a PDF or a picture). */
export function mapFileOpensInViewer(link: string): boolean {
    const kind = fileKindOfLink(link);
    return kind !== undefined && MAP_VIEWER_KINDS.has(kind);
}
