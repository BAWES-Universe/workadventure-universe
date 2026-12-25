/**
 * Words about how loud a part of a song is, or how much bass it has, held against what was measured. They are claims like a tempo
 * is: "a quiet, bass-light opening" is either so or it is not. Levels are compared within the song, never to an outside scale.
 *
 * The steps: 3 dB is commonly given as the smallest change in level that is plainly heard, and 6 dB is half the amplitude.
 */

export interface Levels {
    seconds: number;
    sections: { from: number; to: number; level_db: Record<string, number> }[];
}

/** A stretch is called quiet or loud against the loudest part; "quietest" and "loudest" must be within this of the extreme. */
export const PLAINLY_HEARD_DB = 3;
const THE_SAME_DB = 1;
/** "No bass" and "bass-light": far under the strongest bass of the song. */
export const HALVED_DB = 6;

type Claim = 'quiet' | 'loud' | 'quietest' | 'loudest' | 'bass-light' | 'bass-heavy' | 'most bass';

const BASS: [Claim, RegExp][] = [
    ['most bass', /\b(?:most|heaviest|strongest|biggest|deepest)\s+bass\b|أقوى (?:باس|بيس)/i],
    [
        'bass-light',
        /\bbass[- ]?(?:light|free|less|thin)\b|\b(?:little|no|without|light on|low on|thin|weak|not much|barely any|hardly any)\s+bass\b|\bbass\s+(?:is\s+|stays\s+|feels\s+)?(?:light|thin|weak|quiet|soft|missing|absent)\b|(?:الباس|البيس)\s+(?:خفيف|ضعيف|هادئ)|(?:بدون|قليل)\s+(?:باس|بيس)/i,
    ],
    [
        'bass-heavy',
        /\bbass[- ]?heavy\b|\b(?:heavy|big|deep|strong|booming|thick|lots of|plenty of)\s+bass\b|\bbass\s+(?:is\s+|stays\s+|feels\s+)?(?:heavy|strong|big|loud|thick|deep)\b|(?:الباس|البيس|باس|بيس)\s+(?:قوي|ثقيل|عميق)/i,
    ],
];
const LEVEL: [Claim, RegExp][] = [
    ['quietest', /\b(?:quietest|softest)\b|الأهدأ/i],
    ['loudest', /\bloudest\b|الأعلى صوت|الأكثر صخب/i],
    ['quiet', /\b(?:quiet|quieter|soft|softer|hushed)\b|هادئ|خافت|أهدأ/i],
    ['loud', /\b(?:loud|louder)\b|صاخب|عالي الصوت/i],
];

/** A wish, an offer or a question states nothing. */
const NOT_STATED = /[?؟]\s*$|\b(?:make|add|could|would|should|i'd|i can|shall|let's|want|wants|if|try|turn|instead)\b/i;
const DENIED = /\b(?:not|never|isn'?t|aren'?t|no longer)\s+(?:very\s+|that\s+|so\s+|too\s+|really\s+|exactly\s+|actually\s+)?$/i;
/** A name the Brick gave a part itself: without a time there is nothing to measure it against. */
const OWN_NAME = /\b(?:drop|chorus|verse|bridge|build(?:-?up)?|break(?:down)?|hook)\b/i;
const SOME_PART = /\b(?:part|section|stretch|passage|moment)\b/i;
const OPENING = /\b(?:opening|intro|beginning|starts? of)\b|البداية|المقدمة|الافتتاح/i;
const ENDING = /\b(?:ending|outro|finale|closing|the end|final part|last part)\b|النهاية|الخاتمة/i;

type Stretch = [number, number];

const clockSeconds = (minutes: string, seconds: string) => Number(minutes) * 60 + Number(seconds);

/** The stretches of the song a sentence points at, in the order it names them. */
function pointedAt(text: string, song: Levels): Stretch[] {
    const found: { at: number; stretch: Stretch }[] = [];
    const end = song.seconds;
    const sectionAt = (time: number): Stretch => {
        const section = [...song.sections].reverse().find((s) => time >= s.from - THE_SAME_DB) ?? song.sections[0];
        return [section.from, section.to];
    };
    let rest = text;
    const take = (pattern: RegExp, stretch: (m: RegExpExecArray) => Stretch) => {
        const all = new RegExp(pattern.source, 'gi');
        for (let m = all.exec(rest); m; m = all.exec(rest)) {
            found.push({ at: m.index, stretch: stretch(m) });
            // What was read once is not read again as something else
            rest = rest.slice(0, m.index) + ' '.repeat(m[0].length) + rest.slice(m.index + m[0].length);
        }
    };
    take(/(\d{1,2}):(\d{2})\s*(?:-|–|—|→|to|until|and)\s*(\d{1,2}):(\d{2})/, (m) => [clockSeconds(m[1], m[2]), clockSeconds(m[3], m[4])]);
    take(/\b(?:after|from|since)\s+(\d{1,2}):(\d{2})/, (m) => [clockSeconds(m[1], m[2]), end]);
    take(/\b(?:before|until|up to)\s+(\d{1,2}):(\d{2})/, (m) => [0, clockSeconds(m[1], m[2])]);
    take(/(\d{1,2}):(\d{2})/, (m) => sectionAt(clockSeconds(m[1], m[2])));
    take(/\b(?:first|opening)\s+(\d{1,3})\s*(?:s\b|sec|seconds)/, (m) => [0, Number(m[1])]);
    take(/\b(?:last|final)\s+(\d{1,3})\s*(?:s\b|sec|seconds)/, (m) => [end - Number(m[1]), end]);
    take(/\bfirst half\b/, () => [0, end / 2]);
    take(/\b(?:second|last) half\b/, () => [end / 2, end]);
    // A time or a length already says which stretch "the opening" is
    if (found.length === 0) {
        take(OPENING, () => [song.sections[0].from, song.sections[0].to]);
        take(ENDING, () => [song.sections.at(-1)!.from, end]);
    }
    return found.sort((a, b) => a.at - b.at).map((f) => f.stretch);
}

const power = (db: number) => 10 ** (db / 10);
const whole = (level: Record<string, number>) => 10 * Math.log10(power(level.low) + power(level.middle) + power(level.high));

/** The level of a stretch: the sections it covers, each by how much of it they are. */
function over([from, to]: Stretch, song: Levels, of: (level: Record<string, number>) => number): number {
    let sum = 0;
    let length = 0;
    for (const section of song.sections) {
        const covered = Math.min(to, section.to) - Math.max(from, section.from);
        if (covered <= 0) continue;
        sum += covered * power(of(section.level_db));
        length += covered;
    }
    return length ? 10 * Math.log10(sum / length) : NaN;
}

function holds(claim: Claim, stretch: Stretch, other: Stretch | undefined, song: Levels): boolean {
    const bass = claim === 'bass-light' || claim === 'bass-heavy' || claim === 'most bass';
    const of = bass ? (level: Record<string, number>) => level.low : whole;
    const all = song.sections.map((s) => of(s.level_db));
    const most = Math.max(...all);
    const least = Math.min(...all);
    const here = over(stretch, song, of);
    // Nothing to compare with: nothing is said against it
    if (!Number.isFinite(here) || !Number.isFinite(most)) return true;
    const than = other ? over(other, song, of) : undefined;
    switch (claim) {
        case 'quiet':
            return than === undefined ? here <= most - PLAINLY_HEARD_DB : here <= than - THE_SAME_DB;
        case 'loud':
            return than === undefined ? here >= most - PLAINLY_HEARD_DB : here >= than + THE_SAME_DB;
        case 'quietest':
            return here <= least + THE_SAME_DB && most - least >= PLAINLY_HEARD_DB;
        case 'loudest':
            return here >= most - THE_SAME_DB && most - least >= PLAINLY_HEARD_DB;
        case 'bass-light':
            return here <= (than === undefined ? most - HALVED_DB : than - PLAINLY_HEARD_DB);
        case 'bass-heavy':
            return than === undefined ? here >= most - PLAINLY_HEARD_DB : here >= than + THE_SAME_DB;
        case 'most bass':
            return here >= most - THE_SAME_DB && most - least >= PLAINLY_HEARD_DB;
    }
}

function claimsIn(sentence: string): Claim[] {
    let rest = sentence;
    const claims: Claim[] = [];
    for (const [claim, pattern] of [...BASS, ...LEVEL]) {
        const found = pattern.exec(rest);
        if (!found) continue;
        // "The bass is quiet" is about the bass only
        rest = rest.slice(0, found.index) + ' '.repeat(found[0].length) + rest.slice(found.index + found[0].length);
        if (!DENIED.test(sentence.slice(0, found.index))) claims.push(claim);
    }
    return claims;
}

/** What the sentence says about loudness or bass that the measured levels do not bear out; null when it says nothing of the kind. */
export function loudnessFault(sentence: string, song: Levels): string | null {
    if (NOT_STATED.test(sentence) || song.sections.length === 0) return null;
    const claims = claimsIn(sentence);
    if (claims.length === 0) return null;
    const [stretch, other] = pointedAt(sentence, song);
    for (const claim of claims) {
        if (stretch) {
            if (!holds(claim, stretch, / than |أكثر من/.test(sentence) ? other : undefined, song)) return claim;
        } else if (OWN_NAME.test(sentence)) {
            return `${claim}, of a part with no time (say the time, so it can be held against the measurement)`;
        } else if (SOME_PART.test(sentence)) {
            // "There is a quiet part": so when any part is
            if (!song.sections.some((s) => holds(claim, [s.from, s.to], undefined, song))) return claim;
        }
        // Said of the song as a whole there is nothing inside it to compare with
    }
    return null;
}
