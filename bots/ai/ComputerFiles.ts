/**
 * The chat files that go to a Brick's computer (Khalid, 23 Dec): a file the person attaches goes with the job they order, or into the one already running. There is no card to
 * tap. The game names a file by its short id (`f12`); Orbit checks it against its own record (theirs, this direct chat, at most 25 MB) and copies it onto the computer.
 */

/** The files of the message a turn answers: how many they attached, and the ids Orbit gave them (a file Orbit did not take has none). */
export interface MessageFiles {
    count: number;
    ids: Promise<string[]>;
    /** They picked and sent these themselves: not a forward. */
    own?: boolean;
    /** Those of them the computer has been given in this turn. */
    given?: Set<string>;
}

/**
 * The files one call may give the computer, the one to give first. What they attached goes before an older file the model names (it is what the message is about); among several attached, one the model
 * names is picked. One already given this turn is not given again, so naming another file reaches it: of the attached ones any that was given (`given`), and of all of them, named or attached, those this
 * job has had (`had`). A file named for one job after it went to another still goes to it.
 */
export function filesInOrder(attached: readonly string[], named: readonly string[], given?: ReadonlySet<string>, had?: ReadonlySet<string>): string[] {
    const fresh = attached.filter((ref) => !given?.has(ref) && !had?.has(ref));
    const wanted = named.filter((ref) => !had?.has(ref));
    const picked = wanted.find((ref) => fresh.includes(ref));
    return [...new Set([...(picked ? [picked] : []), ...fresh, ...wanted])];
}

/** How long a start waits for Orbit to give a just-sent file its id. */
export const MESSAGE_FILE_WAIT_MS = 15_000;

const REF = /^f[1-9][0-9]{0,8}$/;

/** The file ids a model named (`files` of `use_computer` and `tell_computer_job`): only well-formed ones, each once. */
export function fileRefs(raw: unknown): string[] {
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
    const refs = list.map((one) => (typeof one === 'string' ? one.trim().toLowerCase() : '')).filter((one) => REF.test(one));
    return [...new Set(refs)];
}

// A whole line that is a file's note, with its id once Orbit gave one (`fileNote`)
const NOTE_LINE = /^\[file(?: (f[1-9][0-9]{0,8}))? · [^\]\n]*\]$/gm;

/**
 * The ids in the file notes of a history line (`[file f3 · "plan.pdf" · PDF]`). Notes are added after the person's words, one a line, so the last `count` note lines are the
 * message's own. One with no id yet (`[file · "new.pdf" · PDF]`) gives none: an id in their own words never stands in for it.
 */
export function fileIdsInNotes(line: string, count: number): string[] {
    if (count <= 0) return [];
    return [...line.matchAll(NOTE_LINE)].slice(-count).flatMap((match) => (match[1] ? [match[1]] : []));
}

/** The ids of the message's files, or those there are none for yet after `waitMs`. */
export async function attachedIds(files: MessageFiles | undefined, waitMs: number = MESSAGE_FILE_WAIT_MS): Promise<string[]> {
    if (!files || files.count <= 0) return [];
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<string[]>((resolve) => {
        timer = setTimeout(() => resolve([]), waitMs);
        timer.unref?.();
    });
    try {
        return await Promise.race([files.ids, late]);
    } finally {
        clearTimeout(timer);
    }
}

/** What the model is told of the `files` argument. */
export const FILES_ARG = {
    type: 'array',
    items: { type: 'string' },
    description:
        'Ids like "f12" of files THEY sent in this chat that the job needs: always include one they attached or mentioned, and, when the job redoes or builds on earlier work (their song, their document), that file even if they sent it earlier in the chat. The computer gets a copy first, and it cannot see any file that is not named here. A file attached to their latest message goes without being named.',
};
