import { get } from "svelte/store";
import { lowerChatSheet } from "../Chat/ChatSheetStore";
import { windowAudioElement } from "../FileViewer/audioWaves";
import { coWebsites, openedByPersonCoWebsite } from "../Stores/CoWebsiteStore";
import { bringOpenHereInFront } from "../Stores/SideWindowInFrontStore";
import {
    FileViewerCoWebsite,
    type FileViewerSong,
    type FileViewerSource,
    type LoadedSong,
} from "../WebRtc/CoWebsite/FileViewerCoWebsite";
import { fetchArtifact, type ArtifactChat } from "./ArtifactApi";
import { songKey } from "./artifactCard";
import { fileNameOf } from "./artifactDownload";
import { yourMusicList } from "./chatArtifactsList";

/** How long a "Just you" song's page may take before its file is asked for anyway. */
const PAGE_WAIT_MS = 10_000;

/**
 * A "Just you" artifact serves the files beside its page only once the page was opened, in a frame: it is opened in one
 * that shows nothing and runs nothing.
 */
function openPrivatePage(address: string): Promise<void> {
    return new Promise((resolve) => {
        const frame = document.createElement("iframe");
        frame.setAttribute("sandbox", "");
        frame.style.display = "none";
        const done = () => {
            clearTimeout(timeout);
            frame.removeEventListener("load", done);
            frame.remove();
            resolve();
        };
        const timeout = setTimeout(done, PAGE_WAIT_MS);
        frame.addEventListener("load", done);
        frame.src = address;
        document.body.appendChild(frame);
    });
}

/** The artifact's song. The page holds the file itself where it can, so the player's stage moves with it. */
export async function loadSong(
    id: string,
    chat: ArtifactChat | undefined,
    version: number,
    signal?: AbortSignal
): Promise<LoadedSong> {
    const { artifact, version: shown } = await fetchArtifact(id, chat, version);
    const song = shown.song;
    if (!shown.url || !song) throw new Error("This artifact has no song to play");
    if (shown.urlLifeMs !== undefined) await openPrivatePage(shown.url);
    const address = new URL(encodeURIComponent(song.name), shown.url).href;
    let url = address;
    try {
        const response = await fetch(address, { signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        url = URL.createObjectURL(await response.blob());
    } catch (error) {
        if (signal?.aborted) throw error;
        // It still plays from its address, without the stage
        console.warn("Could not read a song to hold it", error);
    }
    const ending = song.name.split(".").pop() ?? "mp3";
    return {
        url,
        fileName: fileNameOf(artifact.title, ending),
        sizeBytes: song.sizeBytes,
        madeAt: shown.createdAt,
        title: artifact.title,
        maker: artifact.makerName,
        version: shown.number,
    };
}

/**
 * Opens a Music artifact in the music player (game #1643), playing. The one that is open comes back as it is, unless
 * another version of it was asked for, or it is now opened from Your artifacts or from elsewhere: only the first lists
 * your songs. The same song then carries on from where it was.
 */
export function openSong(
    opened: { id: string; title: string; maker: string; version: number },
    chat: ArtifactChat | undefined,
    fromYours: boolean
): void {
    const key = songKey(opened.id);
    lowerChatSheet();
    const existing = get(coWebsites).find(
        (coWebsite): coWebsite is FileViewerCoWebsite =>
            coWebsite instanceof FileViewerCoWebsite && coWebsite.source.key === key
    );
    const open = existing?.source.audio?.song;
    if (existing && open && open.version === opened.version && !!open.yourMusic === fromYours) {
        if (get(coWebsites).length > 1) {
            coWebsites.remove(existing);
            coWebsites.add(existing);
        }
        bringOpenHereInFront();
        return;
    }
    // The window plays its songs through one element, so what it is at is this song's place
    const at = open && open.version === opened.version ? windowAudioElement().currentTime : 0;
    // Only one audio plays at a time, so the window holds one song: another takes its place
    for (const other of get(coWebsites)) {
        if (other instanceof FileViewerCoWebsite && other.source.audio) coWebsites.remove(other);
    }

    let loading: Promise<LoadedSong> | undefined;
    let held: string | undefined;
    const songs = fromYours ? yourMusicList() : undefined;
    const song: FileViewerSong = {
        ...opened,
        load: (signal) => {
            loading ??= loadSong(opened.id, chat, opened.version, signal).then(
                (loaded) => {
                    held = loaded.url;
                    return loaded;
                },
                (error: unknown) => {
                    loading = undefined;
                    throw error;
                }
            );
            return loading;
        },
        release: () => {
            if (held?.startsWith("blob:")) URL.revokeObjectURL(held);
            held = undefined;
            loading = undefined;
        },
        yourMusic: songs
            ? {
                  songs,
                  open: (artifact) =>
                      openSong(
                          {
                              id: artifact.id,
                              title: artifact.title,
                              maker: artifact.makerName,
                              version: artifact.version,
                          },
                          undefined,
                          true
                      ),
              }
            : undefined,
    };
    const download = async () => {
        const { url, fileName } = await song.load();
        // Asked for only now: the message menu's code is large, and every artifact row and card loads this module
        const { saveMessageFiles } = await import("../Chat/Components/Room/MessageActions/availableActions");
        // The same save as a chat file: the share sheet on phones
        await saveMessageFiles([{ url, name: fileName }]);
    };
    const source: FileViewerSource = {
        key,
        name: opened.title,
        audio: { url: "", startPlaying: true, startAt: at > 0 ? at : undefined, song },
        load: async (signal) => (await fetch((await song.load(signal)).url, { signal })).arrayBuffer(),
        download,
    };
    coWebsites.add(openedByPersonCoWebsite(new FileViewerCoWebsite(source)));
    songs?.refresh().catch((error) => console.error(error));
}
