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
        /\bbass[- ]?heavy\b|\b(?:heavy|big|deep|strong|booming|thick|punchy|lots of|plenty of)\s+(?:bass\b|low[- ]end\b)|\bbass\s+(?:is\s+|stays\s+|feels\s+|gets\s+)?(?:heavy|strong|big|loud|thick|deep)\b|(?:الباس|البيس|باس|بيس)\s+(?:قوي|ثقيل|عميق)/i,
    ],
];
const LEVEL: [Claim, RegExp][] = [
    ['quietest', /\b(?:quietest|softest)\b|الأهدأ/i],
    ['loudest', /\bloudest\b|الأعلى صوت|الأكثر صخب/i],
    ['quiet', /\b(?:quiet|quieter|soft|softer|hushed)\b|هادئ|خافت|أهدأ/i],
    ['loud', /\b(?:loud|louder|thunderous|full volume)\b|صاخب|عالي[ةه]? الصوت/i],
];

/** A wish or an offer states nothing: only the part of the sentence that holds it is let be. */
const NOT_STATED = /[?؟]\s*$|\b(?:make|add|could|would|should|i'd|i can|shall|let's|want|wants|if|try|turn|instead)\b/i;
const ASKED = /^\W*(?:(?:is|are|was|were|does|do|did|should|would|could|can|shall|will|want|how about|what if)\b|هل\s).*[?؟]\s*$/i;
const DENIED = /\b(?:not|never|no|nothing|nowhere|none|neither|isn'?t|aren'?t|doesn'?t|don'?t|without|far from|anything but)\b|(?:^|\s)(?:ليس|ليست|غير|لا)\s/i;
/** Words about what is seen: "a soft glow" says nothing about the sound, and which is meant is not clear. */
const SEEN = /\b(?:lights|lighting|glow(?:s|ing)?|colou?rs?|background|font|shadow|gradient|purple|blue|pink|red|green|yellow|orange|neon|text|button|visuals?)\b|ألوان|لون|إضاءة|الخلفية/i;
/** A name the Brick gave a part itself: without a time there is nothing to measure it against. */
const OWN_NAME = /\b(?:drop|chorus|verse|bridge|build(?:-?up)?|break(?:down)?|hook)\b/i;
const SOME_PART = /\b(?:part|section|stretch|passage|moment)\b/i;
const OPENING =
    /\b(?:opening|intro|beginning|starts? of|the start)\b|\b(?:quiet|soft|loud|slow|gentle)\s+start\b|\b(?:it|song|track|music)\s+(?:starts|opens|begins|kicks off)\b|\b(?:starts|opens|kicks off)\s+(?:out\s+|off\s+)?(?=quiet|soft|loud|with|at\s+full)|البداية|المقدمة|الافتتاح/i;
const ENDING = /\b(?:ending|outro|finale|closing|the end|final part|last part)\b|\b(?:it|song|track|music)\s+ends\b|\bends\s+(?=quiet|soft|loud|with|on a)|النهاية|الخاتمة/i;
const MIDDLE = /\bmiddle\b|الوسط|المنتصف/i;
/** Where one statement ends and the next begins. */
const NEXT =
    /\s*;\s*|\.\s+(?=\d{1,2}:\d{2})|\s*،\s*|\s+ثم\s+|(?<!\b(?:anything|all)),?\s+(?:then|but|while|whereas|after which)\s+|,?\s+and\s+(?=(?:the|it|then|a|an|from|at|by|after)\b)|,\s+(?=(?:the|it|then|after|before|from|at|could|can|would|shall|should|if)\b)/i;

type Stretch = [number, number];
interface Ref {
    at: number;
    end: number;
    stretch: Stretch;
}

const clockSeconds = (minutes: string, seconds: string) => Number(minutes) * 60 + Number(seconds);

/** The stretches of the song one statement points at. `reached`: where the statement before it left off, for "until". */
function pointedAt(text: string, song: Levels, reached: number): Ref[] {
    const found: Ref[] = [];
    const end = song.seconds;
    const sectionAt = (time: number): Stretch => {
        const section = [...song.sections].reverse().find((s) => time >= s.from - THE_SAME_DB) ?? song.sections[0];
        return [section.from, section.to];
    };
    let rest = text;
    const take = (pattern: RegExp, stretch: (m: RegExpExecArray) => Stretch) => {
        const all = new RegExp(pattern.source, 'gi');
        for (let m = all.exec(rest); m; m = all.exec(rest)) {
            found.push({ at: m.index, end: m.index + m[0].length, stretch: stretch(m) });
            // What was read once is not read again as something else
            rest = rest.slice(0, m.index) + ' '.repeat(m[0].length) + rest.slice(m.index + m[0].length);
        }
    };
    take(/(\d{1,2}):(\d{2})\s*(?:-|–|—|→|to|until|and|إلى|حتى)\s*(\d{1,2}):(\d{2})/, (m) => [clockSeconds(m[1], m[2]), clockSeconds(m[3], m[4])]);
    take(/\b(?:after|from|since)\s+(\d{1,2}):(\d{2})/, (m) => [clockSeconds(m[1], m[2]), end]);
    take(/\b(?:before|until|up to)\s+(\d{1,2}):(\d{2})/, (m) => {
        const to = clockSeconds(m[1], m[2]);
        return [reached < to ? reached : 0, to];
    });
    take(/(\d{1,2}):(\d{2})/, (m) => sectionAt(clockSeconds(m[1], m[2])));
    take(/\b(?:first|opening)\s+(\d{1,3})\s*(?:s\b|sec|seconds)/, (m) => [0, Number(m[1])]);
    take(/\b(?:last|final)\s+(\d{1,3})\s*(?:s\b|sec|seconds)/, (m) => [end - Number(m[1]), end]);
    take(/\b(?:first|opening) half[- ]a?[- ]?minute\b|\bfirst half[- ]minute\b/, () => [0, 30]);
    take(/\bfirst half\b/, () => [0, end / 2]);
    take(/\b(?:second|last) half\b/, () => [end / 2, end]);
    take(OPENING, () => [song.sections[0].from, song.sections[0].to]);
    take(ENDING, () => [song.sections.at(-1)!.from, end]);
    take(MIDDLE, () => [end / 3, (end * 2) / 3]);
    return found.sort((a, b) => a.at - b.at);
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

function claimsIn(clause: string): { claim: Claim; at: number; end: number }[] {
    let rest = clause;
    const claims: { claim: Claim; at: number; end: number }[] = [];
    for (const [claim, pattern] of [...BASS, ...LEVEL]) {
        const found = pattern.exec(rest);
        if (!found) continue;
        const denied = DENIED.test(rest.slice(0, found.index));
        // "The bass is quiet" is about the bass only
        rest = rest.slice(0, found.index) + ' '.repeat(found[0].length) + rest.slice(found.index + found[0].length);
        if (!denied) claims.push({ claim, at: found.index, end: found.index + found[0].length });
    }
    return claims;
}

/** The words of one kind that say opposite things. */
const OPPOSITES: [Claim[], Claim[]][] = [
    [['quiet', 'quietest'], ['loud', 'loudest']],
    [['bass-light'], ['bass-heavy', 'most bass']],
];

/**
 * The claims of a part that says opposite things with fewer places than words ("loud between a quiet intro and a quiet outro",
 * "quiet at first, loud from 0:31"): which word is said of which place is not clear, so none of them is held against anything.
 */
function unclear(clause: string, places: number): Set<Claim> {
    const skip = new Set<Claim>();
    for (const [one, other] of OPPOSITES) {
        const times = (claims: Claim[]) =>
            [...BASS, ...LEVEL].filter(([claim]) => claims.includes(claim)).reduce((sum, [, pattern]) => sum + (clause.match(new RegExp(pattern.source, 'gi'))?.length ?? 0), 0);
        const [a, b] = [times(one), times(other)];
        if (a > 0 && b > 0 && a + b > places) for (const claim of [...one, ...other]) skip.add(claim);
    }
    return skip;
}

/**
 * What the sentence says about loudness or bass that the measured levels do not bear out; null when it says nothing of the kind.
 * Each thing said is held against the stretch nearest to it in its own part of the sentence. Where it is not clear which stretch or
 * which thing is meant, nothing is said against it: a true sentence held back costs more than a miss.
 */
export function loudnessFault(sentence: string, song: Levels): string | null {
    if (song.sections.length === 0 || ASKED.test(sentence)) return null;
    let carried: Ref[] = [];
    let reached = 0;
    for (const clause of sentence.split(NEXT)) {
        const refs = pointedAt(clause, song, reached);
        if (refs.length > 0) reached = refs.at(-1)!.stretch[1];
        const claims = claimsIn(clause);
        if (claims.length === 0) {
            // "In the intro, ...": where it is said of comes first
            carried = refs;
            continue;
        }
        const here = refs.length > 0 ? refs : carried;
        carried = [];
        if (NOT_STATED.test(clause) || SEEN.test(clause)) continue;
        const than = / than |أكثر من|أهدأ من|من (?=النهاية|المقدمة|البداية|الوسط)/.exec(clause)?.index;
        const skip = unclear(clause, here.length);
        for (const { claim, at, end } of claims) {
            if (skip.has(claim)) continue;
            const gap = (ref: Ref) => Math.max(0, ref.at - end, at - ref.end);
            const nearest = [...(than === undefined ? here : here.filter((r) => r.at < than))].sort((a, b) => gap(a) - gap(b))[0];
            const other = than === undefined ? undefined : here.find((r) => r.at >= than);
            // Compared with something that cannot be placed: nothing to hold it against
            if (than !== undefined && (!nearest || !other)) continue;
            if (nearest) {
                if (!holds(claim, nearest.stretch, other?.stretch, song)) return claim;
            } else if (OWN_NAME.test(clause)) {
                return `${claim}, of a part with no time (say the time, so it can be held against the measurement)`;
            } else if (SOME_PART.test(clause)) {
                // "There is a quiet part": so when any part is
                if (!song.sections.some((s) => holds(claim, [s.from, s.to], undefined, song))) return claim;
            }
            // Said of the song as a whole there is nothing inside it to compare with
        }
    }
    return null;
}
