import type { ReviewCard, ReviewProblemLine } from "@workadventure/shared-utils/src/ReviewCard";
import { openChatFileInViewer } from "../../FileViewer/openFileViewer";
import { MAX_UNPACKED_BYTES, zipUnpackedSize } from "../../FileViewer/zipSize";

/** A file of this chat the person already has: the blob: URL chat fetched it into. */
export interface ReviewedFile {
    url: string;
    senderName?: string;
    sentByMe?: boolean;
}

/** The files taken out of archives, kept so a second tap reads nothing twice. Few: each holds a whole file in memory. */
const MEMBERS_KEPT = 8;
const members = new Map<string, string>();

const slashed = (path: string): string => path.replace(/\\/g, "/").replace(/^(\.?\/)+/, "");
const leafOf = (path: string): string => slashed(path).split("/").pop() ?? "";

/** The one file of the archive the review means: its whole path, or else the only file of that name. */
export function memberNamed(names: string[], path: string): string | undefined {
    const wanted = slashed(path).normalize("NFC");
    const exact = names.find((name) => slashed(name).normalize("NFC") === wanted);
    if (exact !== undefined) return exact;
    const leaf = leafOf(wanted);
    const same = names.filter((name) => leafOf(name).normalize("NFC") === leaf);
    return same.length === 1 ? same[0] : undefined;
}

async function memberUrl(archiveUrl: string, path: string): Promise<string | undefined> {
    const key = `${archiveUrl}\n${path}`;
    const kept = members.get(key);
    if (kept) return kept;
    const bytes = await (await fetch(archiveUrl)).arrayBuffer();
    // Not a zip, or one made to fill memory
    const unpacked = zipUnpackedSize(bytes);
    if (unpacked === undefined || unpacked > MAX_UNPACKED_BYTES) return undefined;
    const { default: JSZip } = await import("jszip");
    const zip = await JSZip.loadAsync(bytes);
    const name = memberNamed(
        Object.values(zip.files)
            .filter((entry) => !entry.dir)
            .map((entry) => entry.name),
        path
    );
    const entry = name === undefined ? undefined : zip.file(name);
    if (!entry) return undefined;
    // A download type: the bytes never get a page of their own at this origin
    const url = URL.createObjectURL(new Blob([await entry.async("arraybuffer")], { type: "application/octet-stream" }));
    members.set(key, url);
    if (members.size > MEMBERS_KEPT) {
        const oldest = members.keys().next().value as string;
        URL.revokeObjectURL(members.get(oldest) as string);
        members.delete(oldest);
    }
    return url;
}

/**
 * Opens the file a problem is in, at its page or tab, in the file viewer. `file` is the reviewed file as this chat has it.
 * Answers false when the place cannot be opened (the file is not in the archive, or the archive is not one that opens here).
 */
export async function openReviewPlace(
    card: ReviewCard,
    problem: ReviewProblemLine,
    file: ReviewedFile
): Promise<boolean> {
    const url = card.file.archive ? await memberUrl(file.url, problem.path) : file.url;
    if (!url) return false;
    openChatFileInViewer({
        url,
        name: card.file.archive ? problem.file : card.file.name,
        senderName: file.senderName,
        sentByMe: file.sentByMe,
        ...(problem.page || problem.tab
            ? {
                  start: {
                      ...(problem.page ? { page: problem.page } : {}),
                      ...(problem.tab ? { sheet: problem.tab - 1 } : {}),
                  },
              }
            : {}),
    });
    return true;
}
