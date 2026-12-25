/** What a Brick says about a song is held against what was measured, before the person gets it. General for any song. */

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
}

export const clock = (seconds: number): string => {
    const s = Math.round(seconds);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const tempoWords = (t: Tempo): string => (t.bpm === null ? 'no steady beat found' : t.sure ? `${t.bpm} BPM` : `UNSURE: ${t.bpm} BPM, ${t.note}`);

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
const PART = /\b(?:drops?|sections?|verse|chorus|intro|outro|break(?:down|beat)?|build|bridge|rhythm|tempo|beat|switch(?:es)?|changes?|part)\b/i;
const NOTE: Record<string, string> = { 'C#': 'Db', 'D#': 'Eb', 'F#': 'Gb', 'G#': 'Ab', 'A#': 'Bb' };
const sameKey = (a: string, b: string) => {
    const plain = (k: string) => k.replace(/^([A-G]#)/, (n) => NOTE[n] ?? n).toLowerCase();
    return plain(a) === plain(b);
};

/** The sentences that state something about the song that no measurement backs, with what the measurement says. Empty when all is well. */
export function unsupported(text: string, songs: Measured[], options: { page?: boolean } = {}): string[] {
    const wrong = new Set<string>();
    const nearby = (at: number) => text.slice(Math.max(0, at - 160), at + 160);
    const tempos = songs.flatMap((s) => s.sections.map((p) => p.tempo));
    const truth = songs.length
        ? songs.map((s) => s.sections.map((p) => `${clock(p.from)}-${clock(p.to)} ${tempoWords(p.tempo)}`).join(', ')).join(' | ')
        : 'nothing: use measure_song first';
    for (const pattern of TEMPO) {
        for (const found of text.matchAll(pattern)) {
            for (const said of [found[1], found[2]].filter(Boolean).map(Number)) {
                if (tempos.some((t) => t.sure && t.bpm !== null && Math.abs(t.bpm - said) <= 1.5)) continue;
                if (HEDGE.test(nearby(found.index))) continue;
                wrong.add(`It states ${said} BPM as a fact. Measured: ${truth}`);
            }
        }
    }
    for (const found of text.matchAll(KEY)) {
        const said = `${found[1]}${/#|♯|sharp/.test(found[2] ?? '') ? '#' : found[2] ? 'b' : ''} ${found[3]}`;
        if (songs.some((s) => s.key.sure && sameKey(s.key.key!, said)) || HEDGE.test(nearby(found.index))) continue;
        wrong.add(
            `It states the key ${said} as a fact. Measured: ${songs.map((s) => (s.key.sure ? s.key.key : `UNSURE, ${s.key.note}`)).join(' | ') || 'nothing'}`,
        );
    }
    // Times are only read in what is said in words; a page's own clock shows many
    if (!options.page && songs.length > 0) {
        const edges = songs.flatMap((s) => [0, s.seconds, ...s.sections.map((p) => p.from)]);
        for (const sentence of text.split(/(?<=[.!?])\s+|\n/)) {
            if (!PART.test(sentence) || HEDGE.test(sentence)) continue;
            for (const found of sentence.matchAll(/\b(\d{1,2}):(\d{2})\b/g)) {
                const at = Number(found[1]) * 60 + Number(found[2]);
                if (!edges.some((e) => Math.abs(e - at) <= 3))
                    wrong.add(
                        `It says something happens in the song at ${found[0]}. No change was measured there; measured changes: ${songs.map((s) => s.sections.map((p) => clock(p.from)).join(', ')).join(' | ')}`,
                    );
            }
        }
    }
    return [...wrong];
}
