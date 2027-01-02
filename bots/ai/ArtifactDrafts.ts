/**
 * A long file written in parts (#2346): the Brick first sends the file with a line `[[PART: name]]` where each large
 * section goes, then writes one section per call. The draft lives only here, in the bot server's store, so no card and no
 * link can open it. It is saved to Orbit, as one version, once no part is left.
 */
import { randomUUID } from 'crypto';
import type { TurnMedia } from './ArtifactMedia';
import { SOMEONE_UNKNOWN } from '../memory/Heard';
import type { ArtifactKind } from '../server/AdminApiService';
import { DELETE_IF_UNCHANGED } from '../server/ComputerEvidenceStore';

export const DRAFT_ID_PREFIX = 'draft-';
/** An unfinished draft is kept this long after its last part, for "Finish it". */
export const DRAFT_KEEP_SECONDS = 24 * 60 * 60;
/** The newest unfinished drafts kept for one person with one Brick. */
export const DRAFTS_KEPT = 3;
/** A draft past this is not taken: far above what Orbit saves, so it only stops a runaway. */
export const DRAFT_MAX_CHARS = 8 * 1024 * 1024;
/** Writes that save nothing, in a row, before the reply stops trying. */
export const DRAFT_MISSES = 2;

export interface ArtifactDraft {
    id: string;
    title: string;
    kind: ArtifactKind;
    content: string;
    summary: string | null;
    /** A game's card line and preview script, sent along when the file is saved. */
    preview?: { line?: string; play?: unknown[] };
    /** Set when the draft changes an artifact that exists: its current version stays as it is until the draft is whole. */
    of?: { id: string; baseVersion: number };
    /** The songs, images and videos named for it, kept with where they were, for the save that may come in a later reply. */
    media: TurnMedia[];
    mediaNames: Array<{ file: string; name: string }>;
    /** Songs, images and videos the change takes out of the file, by name, for the same save. */
    dropMedia?: string[];
    /** Parts written so far. */
    done: number;
    /**
     * Set once a save was asked of Orbit: hashes of the text sent and of the draft it came from, the version it was made on, and the artifacts
     * the chat already had. A lost answer is looked up by them, never saved twice, and nothing that was there before counts as the save.
     */
    sent?: { text: string; from: string; title?: string; meta?: string; base?: number; before: string[] };
    /** How many times the shared store has taken it: a save names the one it was made on, so a write made on an older one is refused. */
    rev?: number;
    /** The write that put it in the shared store. */
    wrote?: string;
    /** Writes of it that the shared store never answered: one may have landed, and what it left there is this server's own. Never stored. */
    unanswered?: string[];
    /** Who else was reading when it was started (#1993): it is named again only where each of them now there was there then. Unset: the person was alone. */
    audience?: string[];
    updatedAt: number;
}

export interface DraftStore {
    list(scope: string): Promise<ArtifactDraft[]>;
    /** False, with nothing written, when something else wrote or removed the draft since this one was read. */
    save(scope: string, draft: ArtifactDraft): Promise<boolean>;
    remove(scope: string, id: string): Promise<void>;
}

/**
 * Whether a draft may be named to the others who read this reply (`present`; undefined when the person is alone): only where every one
 * of them was there when it was started. Someone the bot cannot name can't be told apart from anyone, so nothing is named to them.
 */
export function mayNameTo(draft: Pick<ArtifactDraft, 'audience'>, present: readonly string[] | undefined): boolean {
    if (present === undefined) return true;
    const audience = draft.audience;
    return !!audience && present.every((id) => id !== SOMEONE_UNKNOWN && audience.includes(id));
}

const newestFirst = (a: ArtifactDraft, b: ArtifactDraft) => b.updatedAt - a.updatedAt;

/** For a server with no shared store: kept in this process. */
export class MemoryDraftStore implements DraftStore {
    private readonly scopes = new Map<string, Map<string, ArtifactDraft>>();

    constructor(private readonly maxScopes = 500, private readonly now: () => number = Date.now) {}

    async list(scope: string): Promise<ArtifactDraft[]> {
        const drafts = this.scopes.get(scope);
        if (!drafts) return [];
        const oldest = this.now() - DRAFT_KEEP_SECONDS * 1000;
        for (const [id, draft] of drafts) if (draft.updatedAt < oldest) drafts.delete(id);
        if (drafts.size === 0) this.scopes.delete(scope);
        return [...drafts.values()].sort(newestFirst);
    }

    async save(scope: string, draft: ArtifactDraft): Promise<boolean> {
        const drafts = this.scopes.get(scope) ?? new Map<string, ArtifactDraft>();
        drafts.set(draft.id, draft);
        for (const old of [...drafts.values()].sort(newestFirst).slice(DRAFTS_KEPT)) drafts.delete(old.id);
        this.scopes.delete(scope);
        this.scopes.set(scope, drafts);
        while (this.scopes.size > this.maxScopes) this.scopes.delete(this.scopes.keys().next().value as string);
        return true;
    }

    async remove(scope: string, id: string): Promise<void> {
        this.scopes.get(scope)?.delete(id);
    }
}

export interface DraftRedis {
    hGetAll(key: string): Promise<Record<string, string>>;
    hDel(key: string, fields: string | string[]): Promise<unknown>;
    eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
}

/**
 * Writes the draft ARGV[1] = ARGV[2] into the hash KEYS[1] and renews its life to ARGV[3] seconds, as one step, only while what is
 * stored is still the one it was made on (ARGV[4], its count; empty for one never stored, which must not be there), or is what one of
 * the writer's own unanswered writes left (ARGV[5] on). Answers 1 when written.
 */
export const SAVE_IF_CURRENT = `
local held = redis.call('HGET', KEYS[1], ARGV[1])
local current
if held then
  local stored = cjson.decode(held)
  current = ARGV[4] ~= '' and tostring(stored.rev or 0) == ARGV[4]
  for i = 5, #ARGV do
    if stored.wrote == ARGV[i] then current = true end
  end
else
  current = ARGV[4] == ''
end
if not current then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[3]))
return 1
`;

const DRAFT_KEY = 'bots:artifact-drafts:';
/** How often drafts written while the shared store was away are offered to it again. */
const FLUSH_EVERY_MS = 30_000;
/** People whose removals are still owed to the shared store: a bound, so an outage can't grow this without end. */
const REMOVALS_KEPT = 500;

/**
 * In the shared store, so a draft survives a restart of this server (a release) and is found by whichever server
 * answers next. While the store is away, drafts are kept in this process.
 */
export class RedisDraftStore implements DraftStore {
    private readonly here = new MemoryDraftStore();
    /** Drafts removed that the shared store has not confirmed: never read back from it, and removed there once it answers. */
    private readonly removed = new Map<string, Set<string>>();
    /** Scopes with drafts only this process holds, written while the shared store was away: kept here until it takes them. */
    private readonly owed = new Set<string>();
    private retry?: ReturnType<typeof setTimeout>;

    constructor(private readonly redis: () => DraftRedis | null, private readonly timeoutMs = 2000) {}

    private async within<T>(call: Promise<T>): Promise<T> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const limit = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error(`the shared store did not answer in ${this.timeoutMs} ms`)), this.timeoutMs);
        });
        try {
            return await Promise.race([call, limit]);
        } finally {
            clearTimeout(timer);
            call.catch(() => undefined);
        }
    }

    private later(): void {
        if (this.retry) return;
        this.retry = setTimeout(() => {
            this.retry = undefined;
            const client = this.redis();
            if (client) void this.flush(client);
            else this.later();
        }, FLUSH_EVERY_MS);
        this.retry.unref?.();
    }

    /** One write to the shared store, refused (false) when what is stored there has moved on from the one this draft was made on. */
    private async put(client: DraftRedis, scope: string, draft: ArtifactDraft): Promise<boolean> {
        const unanswered = draft.unanswered ?? [];
        // Past every count an unanswered write may have left there
        const rev = (draft.rev ?? 0) + unanswered.length + 1;
        const wrote = randomUUID();
        const args = [draft.id, JSON.stringify({ ...draft, rev, wrote, unanswered: undefined }), String(DRAFT_KEEP_SECONDS), draft.rev === undefined ? '' : String(draft.rev), ...unanswered];
        draft.unanswered = [...unanswered, wrote];
        const written = await this.within(client.eval(SAVE_IF_CURRENT, { keys: [DRAFT_KEY + scope], arguments: args }));
        if (!Number(written)) {
            draft.unanswered = unanswered;
            return false;
        }
        draft.rev = rev;
        draft.wrote = wrote;
        delete draft.unanswered;
        return true;
    }

    /** Offers the shared store what only this process holds. A draft something newer has passed there is let go. */
    private async flush(client: DraftRedis): Promise<void> {
        try {
            for (const scope of [...this.owed]) {
                for (const draft of await this.here.list(scope)) {
                    await this.put(client, scope, draft);
                    if ((await this.here.list(scope)).includes(draft)) await this.here.remove(scope, draft.id);
                }
                if (!(await this.here.list(scope)).length) this.owed.delete(scope);
            }
            for (const scope of [...this.removed.keys()]) await this.forget(client, scope);
        } catch (error) {
            console.warn('[ArtifactDrafts] Could not yet give the shared store the drafts kept here:', error instanceof Error ? error.message : error);
            this.later();
        }
    }

    /**
     * The person's drafts, and what the shared store held for each when it was read. A draft past its day is left out and dropped:
     * the store forgets a person's drafts together, a day after the last one written, so each one's own day is kept here.
     */
    private async read(scope: string): Promise<{ drafts: ArtifactDraft[]; stored: Map<string, string> }> {
        const client = this.redis();
        if (client && this.owed.size) await this.flush(client);
        const drafts = new Map((await this.here.list(scope)).map((draft) => [draft.id, draft]));
        const stored = new Map<string, string>();
        if (client) {
            try {
                const oldest = Date.now() - DRAFT_KEEP_SECONDS * 1000;
                const expired: Array<[string, string]> = [];
                for (const value of Object.values(await this.within(client.hGetAll(DRAFT_KEY + scope)))) {
                    const draft = JSON.parse(value) as ArtifactDraft;
                    draft.rev ??= 0;
                    if (this.removed.get(scope)?.has(draft.id)) continue;
                    if (draft.updatedAt < oldest) {
                        expired.push([draft.id, value]);
                        continue;
                    }
                    stored.set(draft.id, value);
                    const known = drafts.get(draft.id);
                    if (!known || known.updatedAt < draft.updatedAt) drafts.set(draft.id, draft);
                }
                await this.drop(client, scope, expired);
                await this.forget(client, scope);
            } catch (error) {
                console.warn('[ArtifactDrafts] Could not read drafts from the shared store:', error instanceof Error ? error.message : error);
            }
        }
        return { drafts: [...drafts.values()].sort(newestFirst), stored };
    }

    /** Drops drafts from the shared store only as they were read: one another server has written since stays. */
    private async drop(client: DraftRedis, scope: string, drafts: Array<[string, string]>): Promise<void> {
        if (!drafts.length) return;
        await this.within(client.eval(DELETE_IF_UNCHANGED, { keys: [DRAFT_KEY + scope], arguments: drafts.flat() }));
    }

    /** Removes from the shared store what is still owed a removal there. */
    private async forget(client: DraftRedis, scope: string): Promise<void> {
        const ids = [...(this.removed.get(scope) ?? [])];
        if (!ids.length) return;
        await this.within(client.hDel(DRAFT_KEY + scope, ids));
        for (const id of ids) this.removed.get(scope)?.delete(id);
        if (this.removed.get(scope)?.size === 0) this.removed.delete(scope);
    }

    async list(scope: string): Promise<ArtifactDraft[]> {
        return (await this.read(scope)).drafts;
    }

    async save(scope: string, draft: ArtifactDraft): Promise<boolean> {
        const client = this.redis();
        // What is kept here of this draft is replaced by this write: it is not offered to the shared store first
        await this.here.remove(scope, draft.id);
        if (client) {
            try {
                const { drafts, stored } = await this.read(scope);
                const older = drafts.filter((other) => other.id !== draft.id).slice(DRAFTS_KEPT - 1);
                await this.drop(client, scope, older.flatMap((other): Array<[string, string]> => (stored.has(other.id) ? [[other.id, stored.get(other.id)!]] : [])));
                return await this.put(client, scope, draft);
            } catch (error) {
                console.warn('[ArtifactDrafts] Could not keep a draft in the shared store:', error instanceof Error ? error.message : error);
            }
        }
        await this.here.save(scope, draft);
        this.owed.add(scope);
        this.later();
        return true;
    }

    async remove(scope: string, id: string): Promise<void> {
        await this.here.remove(scope, id);
        const owed = this.removed.get(scope) ?? new Set<string>();
        this.removed.set(scope, owed.add(id));
        if (this.removed.size > REMOVALS_KEPT) this.removed.delete(this.removed.keys().next().value as string);
        const client = this.redis();
        // Still owed until the shared store confirms it, whether or not anyone asks about this person again
        if (!client) return this.later();
        try {
            await this.forget(client, scope);
        } catch (error) {
            console.warn('[ArtifactDrafts] Could not remove a draft from the shared store:', error instanceof Error ? error.message : error);
            this.later();
        }
    }
}

/**
 * A marker, with its inside taken only up to a fixed length, so a broken one is never scanned again and again. The name inside is
 * checked against its own limit by `partName`.
 */
const PART = String.raw`\[\[PART:([^\]\r\n]{1,200})\]\]`;
const PART_NAME_MAX = 60;

/** The name a marker holds, or undefined when what it holds is not one. */
function partName(inside: string): string | undefined {
    const name = inside.trim();
    return name && name.length <= PART_NAME_MAX ? name : undefined;
}

/** The names of the parts still to be written, in the order they stand in the file. */
export function partsOf(content: string): string[] {
    return [...content.matchAll(new RegExp(PART, 'g'))].map((match) => partName(match[1])).filter((name): name is string => name !== undefined);
}

/**
 * The file with one part written: the first marker of that name becomes the text. A comment the Brick wrapped the
 * marker in goes with it, so the part is never left commented out. Undefined when no part has that name.
 */
export function fillPart(content: string, name: string, text: string): string | undefined {
    const wanted = name.trim().replace(/^\[\[PART:/i, '').replace(/\]\]$/, '').trim().toLowerCase();
    const marker = new RegExp(`(?:<!--[ \\t]*${PART}[ \\t]*-->|\\/\\*[ \\t]*${PART}[ \\t]*\\*\\/|(?<![:\\\\])\\/\\/[ \\t]*${PART}[ \\t]*(?=\\r?\\n|$)|${PART})`, 'g');
    for (const match of content.matchAll(marker)) {
        const found = partName(match[1] ?? match[2] ?? match[3] ?? match[4]);
        if (found?.toLowerCase() !== wanted) continue;
        return content.slice(0, match.index) + text + content.slice((match.index as number) + match[0].length);
    }
    return undefined;
}

/** The draft a call that could not be read was writing, from its raw arguments. */
export function draftIdIn(raw: unknown): string | undefined {
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw ?? '');
    return /"id"\s*:\s*"(draft-[a-z0-9-]{8,64})"/i.exec(text)?.[1];
}

export function newDraftId(): string {
    return `${DRAFT_ID_PREFIX}${randomUUID()}`;
}

/** A draft as far as it got, for the card that says so. */
export interface DraftProgress {
    id: string;
    title: string;
    kind: ArtifactKind;
    done: number;
    total: number;
}

export function progressOf(draft: ArtifactDraft): DraftProgress {
    return { id: draft.id, title: draft.title, kind: draft.kind, done: draft.done, total: draft.done + partsOf(draft.content).length };
}

const locks = new Map<string, Promise<unknown>>();

/** Runs one draft step of a scope at a time in this process. */
export function withDraftLock<T>(scope: string, step: () => Promise<T>): Promise<T> {
    const next = (locks.get(scope) ?? Promise.resolve()).then(step, step);
    const settled = next.catch(() => undefined);
    locks.set(scope, settled);
    void settled.then(() => {
        if (locks.get(scope) === settled) locks.delete(scope);
    });
    return next;
}

/** What one reply did with drafts: the ones it left unfinished, and the ones it stopped trying to write. */
export interface DraftTurn {
    open: Map<string, DraftProgress>;
    misses: Map<string, number>;
    stopped: Set<string>;
}

export function newDraftTurn(): DraftTurn {
    return { open: new Map(), misses: new Map(), stopped: new Set() };
}

/** What a reply that ran out of tries says, in the person's language where it is Arabic. */
export function unfinishedLine(draft: Pick<DraftProgress, 'title' | 'done'>, arabic: boolean): string {
    if (arabic) {
        return draft.done > 0 ? `لم أتمكن من إكمال ${draft.title}. ما أنجزته محفوظ.` : `لم أتمكن من إكمال ${draft.title}.`;
    }
    const kept = draft.done === 0 ? '' : draft.done === 1 ? ' The part I finished is kept.' : ` The ${draft.done} parts I finished are kept.`;
    return `I couldn't finish ${draft.title}.${kept}`;
}

/** The same line where the file can't be named: someone is reading who was not there when it was started. */
export function namelessUnfinishedLine(arabic: boolean): string {
    return arabic ? 'لم أتمكن من إكماله.' : "I couldn't finish it.";
}

/** The line at the end of the prompt while a draft of theirs is unfinished. */
export function unfinishedNote(drafts: ArtifactDraft[]): string {
    if (drafts.length === 0) return '';
    const lines = drafts.map((draft) => {
        const left = partsOf(draft.content);
        if (left.length === 0) return `"${draft.title}" (id ${draft.id}): every part is written but it is not saved yet; change_artifact with that id saves it`;
        return `"${draft.title}" (id ${draft.id}): ${draft.done} of ${draft.done + left.length} parts written; still to write: ${left.join(', ')}`;
    });
    return (
        `UNFINISHED FILES you were writing in parts for them (nobody can open these yet): ${lines.join('. ')}. ` +
        'If they ask you to finish one, write its remaining parts with change_artifact (id, part, content), one part per call. ' +
        'If a part is long, write it as smaller [[PART: name]] lines first. Do not start it again and do not mention it unless they do.'
    );
}
