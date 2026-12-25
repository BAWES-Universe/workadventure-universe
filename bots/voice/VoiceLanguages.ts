import { inferLanguage } from '../utils/inferLanguage';

// AWS recommends at most five language options. Also enforced in the bridge schema.
// https://docs.aws.amazon.com/transcribe/latest/APIReference/API_streaming_StartStreamTranscription.html
const MAX_LANGUAGES = 5;

/** One person, one visit to this Brick. Only codes are kept. Game and browser precede recent typed languages. */
export class VoiceLanguages {
    private preferences: string[] = [];
    private typed: string[] = [];

    get codes(): string[] {
        return [...new Set([...this.preferences, ...this.typed])].slice(0, MAX_LANGUAGES);
    }

    setPreferences(codes: string[]): void {
        const known = new Set<string>();
        for (const code of codes.slice(0, MAX_LANGUAGES)) {
            if (typeof code !== 'string') continue;
            const base = code.toLowerCase().split(/[-_]/)[0];
            if (/^[a-z]{2,3}$/.test(base) && base !== 'und') known.add(base);
        }
        this.preferences = [...known];
    }

    learn(line: string): void {
        const sample = line.replace(/https?:\/\/\S+/gi, ' ');
        if (!/\p{L}/u.test(sample)) return;
        const language = inferLanguage(sample);
        if (!language) return;
        const learned = [language];
        // A script match can mask the rest of a code-switched line. Require independent word evidence for it.
        if (['ar', 'ja', 'ko', 'zh'].includes(language)) {
            const latin = sample.match(/\p{Script=Latin}+/gu);
            const second = latin && inferLanguage(latin.join(' '));
            if (second) learned.push(second);
        }
        this.typed = [...new Set([...learned, ...this.typed])].slice(0, MAX_LANGUAGES);
    }
}
