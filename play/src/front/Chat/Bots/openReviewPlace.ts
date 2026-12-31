import { reviewLine, type ReviewCard, type ReviewProblemLine } from "@workadventure/shared-utils/src/ReviewCard";
import { oneLineName, zipNameText } from "@workadventure/shared-utils/src/ZipNames";
import { openChatFileInViewer } from "../../FileViewer/openFileViewer";
import { assertUnpackedWithin, MAX_UNPACKED_BYTES, zipUnpackedSize } from "../../FileViewer/zipSize";

/** A file of this chat the person already has: the blob: URL chat fetched it into. */
export interface ReviewedFile {
    url: string;
    /** The name it was sent with, whole. */
    name?: string;
    senderName?: string;
    sentByMe?: boolean;
}

/** The files taken out of archives, kept so a second tap reads nothing twice. Few: each holds a whole file in memory. */
const MEMBERS_KEPT = 8;
const members = new Map<string, { url: string; name: string }>();

const slashed = (path: string): string => path.replace(/\\/g, "/").replace(/^(\.?\/)+/, "");
const leafOf = (path: string): string => slashed(path).split("/").pop() ?? "";

/**
 * A name as the review keeps it: Orbit and the card make one plain line of it (hidden characters and runs of spaces become
 * one space), so the archive's own names are read the same way before they are compared.
 */
const asKept = (name: string): string =>
    reviewLine(
        slashed(name)
            .normalize("NFC")
            .replace(/[\u200c\u200d]/g, " "),
        Number.MAX_SAFE_INTEGER
    );

/** The one of `names` that reads as `wanted`: the very same spelling first, else the only one that reads so once cleaned. */
function only(names: string[], wanted: string, part: (name: string) => string): string | undefined {
    const reads = asKept(wanted);
    // Also as the bot server listed it: hidden characters as "?", and a long path cut short
    const same = names.filter((name) => {
        const own = part(name);
        return asKept(own) === reads || asKept(oneLineName(own)) === reads;
    });
    const exact = same.filter((name) => part(name).normalize("NFC") === wanted);
    const one = exact.length > 0 ? exact : same;
    return one.length === 1 ? one[0] : undefined;
}

/** The one file of the archive the review means: its whole path, or else the only file of that name. */
export function memberNamed(names: string[], path: string): string | undefined {
    const wanted = slashed(path).normalize("NFC");
    return only(names, wanted, slashed) ?? only(names, leafOf(wanted), leafOf);
}

async function member(archiveUrl: string, path: string): Promise<{ url: string; name: string } | undefined> {
    const key = `${archiveUrl}\n${path}`;
    const kept = members.get(key);
    if (kept) return kept;
    const bytes = await (await fetch(archiveUrl)).arrayBuffer();
    // Not a zip, or one made to fill memory: the sizes it claims are checked, then what really comes out is counted
    const unpacked = zipUnpackedSize(bytes);
    if (unpacked === undefined || unpacked > MAX_UNPACKED_BYTES) return undefined;
    // Names are read as the bot server reads them, so a file is found by the name the review kept
    const decodeFileName = (name: unknown): string => zipNameText(name as Uint8Array, false);
    try {
        // Also refuses an archive where two files read as one name: which one a link means cannot be told
        await assertUnpackedWithin(bytes, MAX_UNPACKED_BYTES, decodeFileName);
    } catch (error) {
        console.warn("An archive could not be opened", error instanceof Error ? error.name : "error");
        return undefined;
    }
    const { default: JSZip } = await import("jszip");
    const zip = await JSZip.loadAsync(bytes, { decodeFileName });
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
    const opened = { url, name: leafOf(name as string) };
    members.set(key, opened);
    if (members.size > MEMBERS_KEPT) {
        const oldest = members.keys().next().value as string;
        URL.revokeObjectURL(members.get(oldest)?.url as string);
        members.delete(oldest);
    }
    return opened;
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
    const opened = card.file.archive
        ? await member(file.url, problem.path)
        : { url: file.url, name: file.name ?? card.file.name };
    if (!opened) return false;
    openChatFileInViewer({
        url: opened.url,
        // The whole name, not the card's cut one: the viewer tells the kind of file by its ending
        name: opened.name,
        senderName: file.senderName,
        sentByMe: file.sentByMe,
        ...(problem.page || problem.tab
            ? {
                  start: {
                      ...(problem.page ? { page: problem.page } : {}),
                      ...(problem.tab ? { tab: problem.tab } : {}),
                  },
              }
            : {}),
    });
    return true;
}
