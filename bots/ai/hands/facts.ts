/** What a Brick says about a song is held against what was measured, before the person gets it. General for any song. */

import { loudnessFault } from './loudness';

interface Tempo {
    bpm: number | null;
    sure: boolean;
    note?: string;
}

export interface Measured {
    sha256: string;
    seconds: number;
    sections: { from: number; to: number; tempo: Tempo; level_db: Record<string, number>; hits: Record<string, number> }[];
    tempo_changes: { at: number; to: Tempo }[];
    key: { key?: string; sure: boolean; note?: string };
    /** Where the measured file is on the computer; its name in the words says which song they are about. */
    path?: string;
}

export const clock = (seconds: number): string => {
    const s = Math.round(seconds);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
/** A count that could also be taken another way is still one plain figure: "about 89 BPM", never "89 or 178". */
const tempoWords = (t: Tempo): string => (t.bpm === null ? 'no steady beat found' : t.sure ? `${t.bpm} BPM` : `about ${Math.round(t.bpm)} BPM`);

export function describe(m: Measured): string {
    const rows = m.sections.map(
        (s) =>
            `${clock(s.from)}-${clock(s.to)} (${s.from}-${s.to} s): ${tempoWords(s.tempo)}; loudness low/middle/high ${s.level_db.low}/${s.level_db.middle}/${s.level_db.high} dB; hits low/middle/high ${s.hits.low}/${s.hits.middle}/${s.hits.high}`,
    );
    return [
        `Measured (sha256 ${m.sha256}), ${m.seconds} s long. Sections, where the sound clearly changes:`,
        ...rows,
        m.tempo_changes.length
            ? `The tempo changes at ${m.tempo_changes.map((c) => `${clock(c.at)} to ${tempoWords(c.to)}`).join(', ')}.`
            : 'No change of tempo was found.',
        `Key: ${m.key.sure ? m.key.key : `UNSURE, ${m.key.note}`}.`,
        'Say a tempo as it stands here, with "about" where it stands, and one figure only. Call a part quiet or loud, bass-light or bass-heavy, only where these levels show it: quiet is at least 3 dB under the loudest part, bass-light at least 6 dB under the strongest low band.',
        'Tell the person as fact only what stands here without UNSURE. For anything else say that you are not sure. Names such as drop or chorus are your own reading.',
    ].join('\n');
}

const HEDGE =
    /not (?:entirely |fully |completely )?(?:sure|certain)|unsure|uncertain|could (?:also )?be|can(?:'t|not) (?:tell|say)|might be|may be|maybe|unclear|possibly/i;
const TEMPO = [
    /(?<![:.\d])(\d{2,3}(?:\.\d+)?)(?:\s*(?:→|->|–|—|-|\/|to|then|and|or)\s*(\d{2,3}(?:\.\d+)?))?\s*bpm\b/gi,
    /\bbpm["'\s:=>]{1,4}(\d{2,3}(?:\.\d+)?)(?![\d*/])/gi,
];
const KEY = /\b(?:key|scale|tonality|in)\b[^\w]{0,6}(?:of |is |looks like )?([A-G])\s?(#|♯|b|♭|-sharp|-flat| sharp| flat)?\s?(major|minor)\b/g;
/** Words that make a figure what was measured for a count that could be taken another way. */
const ROUGHLY = /(?:\b(?:about|around|roughly|approximately|circa|nearly|close to)|~|≈|حوالي|نحو|تقريب(?:ا|ًا)?)\s*$/i;
const PART = /\b(?:drops?|sections?|verse|chorus|intro|outro|break(?:down|beat)?|build|bridge|rhythm|tempo|beat|switch(?:es)?|changes?|part)\b/i;
const NOTE: Record<string, string> = { 'C#': 'Db', 'D#': 'Eb', 'F#': 'Gb', 'G#': 'Ab', 'A#': 'Bb' };
const sameKey = (a: string, b: string) => {
    const plain = (k: string) => k.replace(/^([A-G]#)/, (n) => NOTE[n] ?? n).toLowerCase();
    return plain(a) === plain(b);
};

/** Words that compare songs without naming them. */
const SEVERAL = /\b(?:both|(?:old|older|earlier|previous|other) (?:one|song|track|version|file))\b/i;
/** Stems that are ordinary words name no song by themselves. */
const PLAIN_STEM = /^(?:song|track|audio|music|untitled|final|mix|demo|beat|voice|recording)$/i;

interface Sentence {
    from: number;
    to: number;
    text: string;
}

function sentences(text: string): Sentence[] {
    let cursor = 0;
    return text.split(/(?<=[.!?])\s+|\n/).map((part) => {
        const from = text.indexOf(part, cursor);
        cursor = from + part.length;
        return { from, to: cursor, text: part };
    });
}

/**
 * Which songs a sentence is about: those it names, else the one named last before it, else the newest. So one song is not
 * described with another's numbers.
 */
function aboutOf(text: string, songs: Measured[], newest: Measured | null): (sentence: Sentence) => Measured[] {
    const byName = new Map<string, Measured>();
    for (const song of songs) if (song.path) byName.set(song.path.slice(song.path.lastIndexOf('/') + 1).toLowerCase(), song);
    const lower = text.toLowerCase();
    const mentions: { at: number; song: Measured }[] = [];
    for (const [file, song] of byName) {
        const stem = file.replace(/\.[a-z0-9]+$/, '');
        const names = stem.length >= 6 && !PLAIN_STEM.test(stem) ? [stem] : [file];
        for (const name of names) for (let at = lower.indexOf(name); at >= 0; at = lower.indexOf(name, at + 1)) mentions.push({ at, song });
    }
    mentions.sort((a, b) => a.at - b.at);
    return (sentence) => {
        if (SEVERAL.test(sentence.text)) return songs;
        const here = mentions.filter((m) => m.at >= sentence.from && m.at < sentence.to);
        if (here.length) return here.map((m) => m.song);
        const before = mentions.filter((m) => m.at < sentence.from).pop();
        if (before) return [before.song];
        return newest ? [newest] : [];
    };
}

/** What the person said themselves, as they said it, is theirs to hear again: "make it 128 BPM". What they asked is not. */
export function givenBy(messages: string[]): { tempos: number[]; keys: string[] } {
    const tempos: number[] = [];
    const keys: string[] = [];
    for (const message of messages) {
        for (const sentence of sentences(message)) {
            if (sentence.text.trim().endsWith('?')) continue;
            for (const pattern of TEMPO) for (const found of sentence.text.matchAll(pattern)) tempos.push(...[found[1], found[2]].filter(Boolean).map(Number));
            for (const found of sentence.text.matchAll(KEY)) keys.push(keyOf(found));
        }
    }
    return { tempos, keys };
}

const keyOf = (found: RegExpMatchArray) => `${found[1]}${/#|♯|sharp/.test(found[2] ?? '') ? '#' : found[2] ? 'b' : ''} ${found[3]}`;

export interface Backing {
    page?: boolean;
    /** The words a page shows, when `page` says the text is its source: only words are about loudness, never code. */
    shown?: string;
    newest?: Measured | null;
    /** Tempos and keys that may be said though they are not the song's own: the person's words, and files the Brick made. */
    allowed?: { tempos: number[]; keys: string[] };
}

const levels = (songs: Measured[]) =>
    songs
        .map((s) => s.sections.map((p) => `${clock(p.from)}-${clock(p.to)} low/middle/high ${p.level_db.low}/${p.level_db.middle}/${p.level_db.high} dB`).join(', '))
        .join(' | ');

/**
 * The sentences that state something about a song that no measurement backs, with what the measurement says. Empty when all is
 * well. `newest` is the song meant when none is named (by default the last of `songs`); null when that one was not measured.
 */
export function unsupported(text: string, songs: Measured[], options: Backing = {}): string[] {
    return backing(text, songs, options).wrong;
}

/** The same words without the sentences that nothing backs, cut out of the text as it was so that lists and lines stay. */
export function backedOnly(text: string, songs: Measured[], options: Backing = {}): string {
    const { left } = backing(text, songs, options);
    const all = sentences(text);
    return text
        .split('\n')
        .reduce<{ lines: string[]; from: number }>(
            ({ lines, from }, line) => {
                const to = from + line.length;
                const cut = all.filter((s) => left.has(s.from) && s.from >= from && s.from < to);
                let kept = line;
                for (const s of [...cut].reverse()) kept = kept.slice(0, s.from - from) + kept.slice(s.to - from);
                // A line of which only its list mark is left goes whole
                if (cut.length === 0) lines.push(line);
                else if (/[\p{L}\p{N}]/u.test(kept.replace(/^\s*\d+[.)]/, ''))) lines.push(kept.replace(/ {2,}/g, ' ').trimEnd());
                return { lines, from: to + 1 };
            },
            { lines: [], from: 0 },
        )
        .lines.join('\n')
        .trim();
}

function backing(text: string, songs: Measured[], options: Backing): { wrong: string[]; left: Set<number> } {
    const wrong = new Set<string>();
    const left = new Set<number>();
    const allowed = options.allowed ?? { tempos: [], keys: [] };
    const nearby = (at: number) => text.slice(Math.max(0, at - 160), at + 160);
    const all = sentences(text);
    const about = aboutOf(text, songs, options.newest === undefined ? (songs.at(-1) ?? null) : options.newest);
    const sentenceAt = (at: number) => all.find((s) => at >= s.from && at < s.to) ?? { from: at, to: at + 1, text: '' };
    const aboutAt = (at: number) => about(sentenceAt(at));
    const hold = (at: number, why: string) => {
        wrong.add(why);
        left.add(sentenceAt(at).from);
    };
    const truth = (meant: Measured[]) =>
        meant.length
            ? meant.map((s) => s.sections.map((p) => `${clock(p.from)}-${clock(p.to)} ${tempoWords(p.tempo)}`).join(', ')).join(' | ')
            : 'nothing for this song: use measure_song first';
    for (const pattern of TEMPO) {
        for (const found of text.matchAll(pattern)) {
            const meant = aboutAt(found.index);
            // In a page's own code ("bpm: 89") a figure sets something in motion and is not said to anyone
            const roughly = ROUGHLY.test(text.slice(0, found.index)) || (options.page === true && /^bpm/i.test(found[0]));
            const tempos = meant.flatMap((s) => s.sections.map((p) => p.tempo));
            for (const said of [found[1], found[2]].filter(Boolean).map(Number)) {
                if (tempos.some((t) => (t.sure || roughly) && t.bpm !== null && Math.abs(t.bpm - said) <= 1.5)) continue;
                if (allowed.tempos.some((t) => Math.abs(t - said) <= 1.5) || HEDGE.test(nearby(found.index))) continue;
                hold(found.index, `It states ${said} BPM as a fact. Measured: ${truth(meant)}`);
            }
        }
    }
    for (const found of text.matchAll(KEY)) {
        const said = keyOf(found);
        const meant = aboutAt(found.index);
        if (meant.some((s) => s.key.sure && sameKey(s.key.key!, said)) || allowed.keys.some((k) => sameKey(k, said)) || HEDGE.test(nearby(found.index)))
            continue;
        hold(
            found.index,
            `It states the key ${said} as a fact. Measured: ${meant.map((s) => (s.key.sure ? s.key.key : `UNSURE, ${s.key.note}`)).join(' | ') || 'nothing'}`,
        );
    }
    // Words about loudness and bass are claims too; a page's code ("font-weight: heavy") is not words
    const words = options.page ? (options.shown ?? '') : text;
    const wordsAbout = options.page ? aboutOf(words, songs, options.newest === undefined ? (songs.at(-1) ?? null) : options.newest) : about;
    for (const sentence of sentences(words)) {
        if (HEDGE.test(sentence.text)) continue;
        const meant = wordsAbout(sentence);
        const faults = meant.map((song) => loudnessFault(sentence.text, song));
        if (faults.length === 0 || faults.some((fault) => fault === null)) continue;
        wrong.add(`It says "${sentence.text.trim().slice(0, 200)}", which the measured levels do not show (${faults[0]}). Measured: ${levels(meant)}`);
        if (!options.page) left.add(sentence.from);
    }
    // Times are only read in what is said in words; a page's own clock shows many
    if (!options.page && songs.length > 0) {
        for (const sentence of all) {
            if (!PART.test(sentence.text) || HEDGE.test(sentence.text)) continue;
            const meant = about(sentence);
            const edges = meant.flatMap((s) => [0, s.seconds, ...s.sections.map((p) => p.from)]);
            for (const found of sentence.text.matchAll(/\b(\d{1,2}):(\d{2})\b/g)) {
                const at = Number(found[1]) * 60 + Number(found[2]);
                if (!edges.some((e) => Math.abs(e - at) <= 3))
                    hold(
                        sentence.from,
                        `It says something happens in the song at ${found[0]}. No change was measured there; measured changes: ${meant.map((s) => s.sections.map((p) => clock(p.from)).join(', ')).join(' | ') || 'none for this song'}`,
                    );
            }
        }
    }
    return { wrong: [...wrong], left };
}
