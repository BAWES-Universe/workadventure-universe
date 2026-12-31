/**
 * Recognition hypotheses, only for speech. Require a whole name after a direct opening, never a
 * substring or an arbitrary mention. Keep the original spelling and transcript out of telemetry.
 * Input is already normalised by plainWords. No edit-distance fallback on other people's words.
 */
const OPENINGS = [
    'so', 'yes', 'well', 'please', 'excuse me', 'can you hear me', 'are you there', 'can you help me',
    'طيب', 'نعم', 'اي', 'الو', 'تسمعني', 'تسمعيني', 'ممكن', 'لو سمحت', 'لو سمحتي',
    'oui', 'alors', 'tu m entends', 'si', 'bueno', 'me oyes',
];

// Conservative equivalents across Arabic and Latin. Match consonants in order and keep the ending.
// Unsupported scripts and ambiguous initials still have the exact matcher.
const letters: Record<string, string> = {
    ا: 'a', ب: 'b', ت: 't', ث: 'th', ج: 'j', ح: 'h', خ: 'kh', د: 'd', ذ: 'dh', ر: 'r',
    ز: 'z', س: 's', ش: 'sh', ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: 'a', غ: 'gh', ف: 'f',
    ق: 'q', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', و: 'w', ي: 'y', ى: 'a', ة: 'a',
};

function crossScript(arabic: string, latin: string): boolean {
    if (!/^[a-z]+$/.test(latin) || !/^[ء-ي]+$/.test(arabic)) return false;
    const transliterated = Array.from(arabic, (c) => letters[c] ?? c).join('');
    const skeleton = (s: string) => s.replace(/([a-z])[aeiou]+(?=[a-z])/g, '$1').replace(/([a-z])w(?=[a-z])/g, '$1');
    // A consonant on each side of a vowel is evidence for a name. A bare initial or particle is not.
    return /[b-df-hj-np-tv-z].*[b-df-hj-np-tv-z]/.test(latin) && skeleton(transliterated) === skeleton(latin);
}

/**
 * In a group nothing is forgiven but the same name written in the other script. A vowel the recognizer shifted ("Sem" for a bot
 * called Sam) is the name of someone else in the bubble just as often, and a line said to a friend must not reach the bot.
 */
export function matchesName(name: string, candidate: string): boolean {
    if (name === candidate) return true;
    if (!name || !candidate) return false;
    return crossScript(name, candidate) || crossScript(candidate, name);
}

export function spokenAddress(name: string, words: string, greetings: readonly string[]): boolean {
    if (!name) return false;
    const partsOfName = name.split(' ');
    const address = (line: string) => {
        const parts = line.split(' ', partsOfName.length);
        return partsOfName.every((part, i) => matchesName(part, parts[i]));
    };
    const call = (line: string) => address(line) || greetings.some((g) => line.startsWith(g + ' ') && address(line.slice(g.length + 1)));
    return call(words) || OPENINGS.some((opener) => words.startsWith(opener + ' ') && call(words.slice(opener.length + 1)));
}
