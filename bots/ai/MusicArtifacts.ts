/**
 * Songs a Brick makes are also kept as Music artifacts (game #1643): owned by whoever asked and listed in Your artifacts,
 * beside the song card and Files row the chat already has. Only what a music tool made in this reply: never a song the
 * person sent, and never one a search or an App only found. A guest's goes when guest artifacts do, which Orbit sees to,
 * as it does the largest song an artifact keeps (the super admin's "Media in one artifact").
 */
import type { AdminApiService } from '../server/AdminApiService';
import { fetchMedia, mediaFileName, type TurnMedia } from './ArtifactMedia';
import { appActionMakesFiles } from './ToolFileLinks';

const MAX_TITLE = 120;
const MAX_PROMPT_TITLE = 60;

/** Whether a tool's name says it makes songs ("generate_music", "create_song"): never a search for one, and never speech. */
export function makesSongs(toolName: string): boolean {
    const words = toolName.toUpperCase().split(/[^A-Z0-9]+/);
    return appActionMakesFiles(toolName) && (words.includes('MUSIC') || words.includes('SONG'));
}

/** A `title` the tool's answer gives, as a field of it or of the JSON its text holds. */
function titleIn(result: unknown, depth = 0): string | undefined {
    if (depth > 4 || result === null || result === undefined) return undefined;
    if (typeof result === 'string') {
        if (!result.trimStart().startsWith('{') && !result.trimStart().startsWith('[')) return undefined;
        try {
            return titleIn(JSON.parse(result), depth + 1);
        } catch {
            return undefined;
        }
    }
    if (typeof result !== 'object') return undefined;
    const own = (result as { title?: unknown }).title;
    if (typeof own === 'string' && own.trim()) return own.trim();
    for (const value of Object.values(result)) {
        const found = titleIn(value, depth + 1);
        if (found) return found;
    }
    return undefined;
}

/** A file name a person would recognise as a title; a machine's (an id, a long run of digits) says nothing. */
function titleFromLink(url: string): string | undefined {
    let last: string;
    try {
        last = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
    } catch {
        return undefined;
    }
    const stem = last.replace(/\.[a-z0-9]{2,5}$/i, '');
    const machine = !stem || /^[0-9a-f-]{16,}$/i.test(stem) || /\d{8,}/.test(stem) || (/^[A-Za-z0-9]{20,}$/.test(stem) && /\d/.test(stem));
    return machine ? undefined : stem.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim() || undefined;
}

/** What the song is called: the title asked for or answered, else its file's name, else the start of what was asked. */
export function songTitle(args: Record<string, unknown>, result: unknown, url: string, prompt: string | null): string {
    const asked = typeof args.title === 'string' ? args.title.trim() : '';
    const words = prompt?.replace(/\s+/g, ' ').trim() ?? '';
    const start = words.length > MAX_PROMPT_TITLE ? `${words.slice(0, MAX_PROMPT_TITLE).replace(/\s+\S*$/, '')}…` : words;
    return (asked || titleIn(result) || titleFromLink(url) || start || 'Song').slice(0, MAX_TITLE);
}

export interface KeepSongs {
    admin: Pick<AdminApiService, 'makeArtifact'>;
    maxBytes: number;
    timeoutMs: number;
    fetch?: typeof fetch;
}

/**
 * Saves the turn's songs that are not kept yet, each as its own Music artifact. Each is marked before anything is awaited,
 * so a reply written again never saves it twice. A song that cannot be saved is still in the chat: it is only logged.
 */
export async function keepSongs(turn: TurnMedia[], how: KeepSongs): Promise<void> {
    if (how.maxBytes <= 0) return;
    const songs = turn.filter((entry) => entry.song && !entry.song.kept);
    for (const entry of songs) entry.song!.kept = true;
    for (const entry of songs) {
        const { title, call } = entry.song!;
        try {
            const file = await fetchMedia(entry.url, how.maxBytes, how.timeoutMs > 0 ? how.timeoutMs : 30_000, how.fetch);
            if (!file.contentType.startsWith('audio/')) continue;
            await how.admin.makeArtifact(call, { title, kind: 'music', content: 'music' }, how.timeoutMs, [
                { name: mediaFileName('song', file.contentType), contentType: file.contentType, body: file.body },
            ]);
        } catch (error) {
            console.warn('[MusicArtifacts] A song was not saved to Your artifacts:', error instanceof Error ? error.message : 'unknown');
        }
    }
}
