export type NoteLanguage = 'en' | 'ar' | 'ca' | 'de' | 'es' | 'fr' | 'it' | 'ja' | 'ko' | 'nl' | 'pt' | 'zh';

/**
 * Letters Persian or Urdu write and Arabic does not (ی ک ے ٹ ڈ ڑ ں): text with one is not Arabic, and which of the two it is isn't
 * guessed. چ and گ are not here: Gulf Arabic writes them.
 */
export const PERSIAN_URDU_LETTERS = /[\u06CC\u06A9\u06D2\u0679\u0688\u0691\u06BA]/;

/** Frequent short words per Latin-script language. A message needs two different ones to count: one is too often another language's. */
const COMMON_WORDS: Record<'en' | 'ca' | 'de' | 'es' | 'fr' | 'it' | 'nl' | 'pt', string[]> = {
    en: ['the', 'and', 'you', 'are', 'is', 'what', 'where', 'how', 'hello', 'hi', 'hey', 'please', 'thanks', 'can', 'do', 'my', 'me', 'i', 'it', 'this', 'there', 'around', 'yes', 'no'],
    ca: ['hola', 'bon', 'dia', 'gràcies', 'amb', 'per', 'i', 'el', 'els', 'què', 'ets', 'estàs', 'molt', 'si', 'jo', 'tu', 'aquí', 'ara', 'com', 'on', 'puc'],
    de: ['der', 'die', 'das', 'und', 'ist', 'nicht', 'ich', 'du', 'bist', 'wie', 'wo', 'was', 'hallo', 'danke', 'bitte', 'ja', 'nein', 'mit', 'ein', 'eine', 'kannst', 'guten', 'tag', 'moin', 'servus'],
    es: ['el', 'la', 'los', 'las', 'que', 'qué', 'y', 'es', 'estás', 'eres', 'hola', 'gracias', 'por', 'favor', 'cómo', 'dónde', 'sí', 'yo', 'tú', 'con', 'una', 'muy', 'buenas', 'puedes'],
    fr: ['le', 'la', 'les', 'et', 'est', 'je', 'tu', 'vous', 'bonjour', 'salut', 'merci', 'oui', 'non', 'pas', 'que', 'quoi', 'où', 'comment', 'avec', 'une', 'des', 'suis', 'es', 'êtes', 'ça'],
    it: ['il', 'lo', 'la', 'gli', 'che', 'e', 'è', 'sei', 'ciao', 'grazie', 'per', 'favore', 'come', 'dove', 'sì', 'io', 'tu', 'con', 'una', 'non', 'buongiorno', 'puoi', 'cosa'],
    nl: ['de', 'het', 'een', 'en', 'is', 'ik', 'jij', 'je', 'niet', 'wat', 'waar', 'hoe', 'hoi', 'hallo', 'dank', 'bedankt', 'alsjeblieft', 'ja', 'nee', 'met', 'ben', 'kun', 'goedemorgen'],
    pt: ['o', 'os', 'as', 'que', 'e', 'é', 'você', 'está', 'olá', 'oi', 'obrigado', 'obrigada', 'por', 'favor', 'como', 'onde', 'sim', 'não', 'eu', 'com', 'uma', 'muito', 'tudo', 'bem', 'pode'],
};

/** Letters only some of these languages use, as a tie-breaker for short messages. */
const TELLTALE_LETTERS: Array<[RegExp, keyof typeof COMMON_WORDS]> = [
    [/ß/, 'de'],
    [/[ñ¿¡]/, 'es'],
    [/[ãõ]/, 'pt'],
    [/ŀl|l·l/, 'ca'],
    [/[ĳ]/, 'nl'],
];

/** Recognition hints must not turn an unknown message into evidence of English. */
export function inferLanguage(text: string): NoteLanguage | undefined {
    const sample = (text || '').slice(0, 500);
    // An Arabic letter, never a mark, a number or a formatting character that only sits in the same range
    if (/(?=\p{Script=Arabic})\p{L}/u.test(sample)) return PERSIAN_URDU_LETTERS.test(sample) ? undefined : 'ar';
    // A kana letter, never the punctuation in the same range (the middle dot turns up in English text)
    if (/(?=[\p{Script=Hiragana}\p{Script=Katakana}])\p{L}/u.test(sample)) return 'ja';
    if (/[가-힯ᄀ-ᇿ]/.test(sample)) return 'ko';
    if (/[一-鿿]/.test(sample)) return 'zh';

    const words = new Set(sample.toLowerCase().match(/[\p{L}·']+/gu) ?? []);
    const scores = new Map<keyof typeof COMMON_WORDS, number>();
    for (const [language, list] of Object.entries(COMMON_WORDS) as Array<[keyof typeof COMMON_WORDS, string[]]>) {
        const matched = list.filter((word) => words.has(word)).length;
        if (matched > 1) scores.set(language, matched);
    }
    // A telltale letter only weighs between languages the words already point to
    for (const [pattern, language] of TELLTALE_LETTERS) {
        const score = scores.get(language);
        if (score !== undefined && pattern.test(sample)) scores.set(language, score + 2);
    }
    const [first, second] = [...scores].sort((a, b) => b[1] - a[1]);
    return first && first[1] !== second?.[1] ? first[0] : undefined;
}
