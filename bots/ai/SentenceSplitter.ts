/**
 * Operates only on the committed, length-limited speech (including any "rest in chat" line).
 * A period inside a number or URL is not a break. A title, an initial or a list number
 * belongs with the words that follow it. Keep closing quotes and punctuation together.
 */
const STOP = /[.!?؟۔。…]+["'”’»）)\]}]*(?=\s|$)|[؟۔。]+(?=\p{L})/gu;
const TITLE = /(?:^|[\s(])(?:dr|mr|ms|mrs|prof|sr|jr|vs|etc|e\.g|i\.e|(?:\p{L}\.)*\p{L})\.$/iu;
const NUMBER = /(?:^|[\n:])\s*\p{N}+\.$/u;

// First target and subsequent chunk sizes in the ElevenLabs low-latency speech example.
// https://github.com/elevenlabs/plugin/blob/main/skills/general/text-to-speech/references/streaming.md
const CHUNK_SIZES = [120, 160, 250, 290];

/** The first sentence goes alone. Pack later sentences to reduce provider calls.
 * No timer waits for punctuation. Long runs of prose fall back to word boundaries.
 */
export function speechSegments(text: string): string[] {
    const parts: string[] = [];
    let rest = text.trim();
    while (rest) {
        const target = CHUNK_SIZES[Math.min(parts.length, CHUNK_SIZES.length - 1)];
        let end = 0;
        for (const stop of rest.matchAll(STOP)) {
            const at = stop.index! + stop[0].length;
            if (at > target) break;
            const before = rest.slice(0, at);
            if (stop[0] === '.' && (TITLE.test(before) || NUMBER.test(before))) continue;
            end = at;
            if (parts.length === 0) break;
        }
        if (parts.length > 0 && rest.length <= target) end = rest.length;
        if (!end) {
            if (rest.length <= target) end = rest.length;
            else {
                const breakAt = rest.slice(0, target + 1).search(/\s+\S*$/u);
                const nextSpace = rest.search(/\s/u);
                end = breakAt > 0 ? breakAt : nextSpace > 0 ? nextSpace : rest.length;
            }
        }
        parts.push(rest.slice(0, end).trim());
        rest = rest.slice(end).trimStart();
    }
    return parts;
}
