export type NoteLanguage = 'en' | 'ar' | 'ca' | 'de' | 'es' | 'fr' | 'it' | 'ja' | 'ko' | 'nl' | 'pt' | 'zh';

/** Frequent short words per Latin-script language. A message needs at least one to count. */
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
    if (/[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/.test(sample)) return 'ar';
    if (/[぀-ヿ]/.test(sample)) return 'ja';
    if (/[가-힯ᄀ-ᇿ]/.test(sample)) return 'ko';
    if (/[一-鿿]/.test(sample)) return 'zh';

    const words = sample.toLowerCase().match(/[\p{L}·']+/gu) ?? [];
    const scores = new Map<keyof typeof COMMON_WORDS, number>();
    for (const [language, list] of Object.entries(COMMON_WORDS) as Array<[keyof typeof COMMON_WORDS, string[]]>) {
        const set = new Set(list);
        scores.set(language, words.filter((word) => set.has(word)).length);
    }
    for (const [pattern, language] of TELLTALE_LETTERS) {
        if (pattern.test(sample)) scores.set(language, (scores.get(language) ?? 0) + 2);
    }
    let best: keyof typeof COMMON_WORDS = 'en';
    let bestScore = scores.get('en') ?? 0;
    let tie = false;
    for (const [language, score] of scores) {
        if (language === 'en') continue;
        if (score > bestScore) {
            best = language;
            bestScore = score;
            tie = false;
        } else if (score === bestScore && score > 0) {
            tie = true;
        }
    }
    return tie || bestScore === 0 ? undefined : best;
}
