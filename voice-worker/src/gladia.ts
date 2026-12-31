// Hearing with Gladia (#1885), on the shared kit (#1883): Gladia's live API, one session per stretch of speech, as Pipecat's
// GladiaSTTService does. https://docs.gladia.io/api-reference/v2/live/init
//
// A session is asked for first (POST /v2/live, the key in the x-gladia-key header of that one request and nowhere else), and
// Gladia answers with the socket address for it, which carries its own one-session token rather than the key. Audio goes as
// binary 16 kHz s16. Each utterance shows as it grows and is kept once Gladia calls it final. "stop_recording" ends the audio:
// Gladia sends the last words, then closes the socket with 1000.
import type { RecognitionConnector, RecognitionSettings } from './connectors.ts';
import { answerStatus, failure, readSome } from './kit/errors.ts';
import { asTagalog, baseLanguage } from './kit/signIn.ts';
import { socketHearing, type HearingMessage } from './kit/socketHearing.ts';
import type { SocketAddress } from './kit/socketSpeech.ts';
import type { Recognizer, RecognizerEvents } from './recognizer.ts';

export const GLADIA_ADAPTER = 'gladia';
export const GLADIA_ENDPOINT = 'https://api.gladia.io';
/** How long asking for a session may take. */
const SESSION_TIMEOUT_MS = 10_000;

// An unknown hint rejects a whole session. Model-specific lists from https://eu1.docs.gladia.io/languages/supported-languages/
const SOLARIA_1 = new Set('af sq am ar hy as az ba eu be bn bs br bg ca zh hr cs da nl en et fo fi fr gl ka de el gu ht ha haw he hi hu is id it ja jw kn kk km ko lo la lv ln lt lb mk mg ms ml mt mi mr mn my ne no nn oc ps fa pl pt pa ro ru sa sr sn sd si sk sl so es su sw sv tl tg ta tt te th bo tr tk uk ur uz vi cy yi yo'.split(' '));
const SOLARIA_3 = new Set('ar as bn zh cs da nl en tl fi fr de el gu he hi hu id it ja kn ko mk ms ml mr ne no fa pl pt pa ro ru es sv ta te th tr ur vi'.split(' '));

interface GladiaAnswer {
    type?: unknown;
    data?: { is_final?: unknown; utterance?: { text?: unknown } };
}

/** Asks Gladia for a live session and gives back its socket address. */
async function openSession(settings: RecognitionSettings, base: string): Promise<SocketAddress> {
    const supported = settings.model === 'solaria-3' ? SOLARIA_3 : SOLARIA_1;
    const languages = settings.language
        ? [asTagalog(baseLanguage(settings.language))]
        : [...new Set(settings.languages?.map(asTagalog))].filter((code) => supported.has(code));
    const body = {
        encoding: 'wav/pcm',
        bit_depth: 16,
        sample_rate: 16_000,
        channels: 1,
        model: settings.model,
        ...(languages?.length ? { language_config: { languages, code_switching: languages.length > 1 } } : {}),
        messages_config: { receive_partial_transcripts: true, receive_final_transcripts: true },
    };
    let response: Response;
    try {
        response = await fetch(`${base}/v2/live`, {
            method: 'POST',
            headers: { 'x-gladia-key': settings.key.reveal(), 'content-type': 'application/json' },
            body: JSON.stringify(body),
            redirect: 'manual',
            signal: AbortSignal.timeout(SESSION_TIMEOUT_MS),
        });
    } catch {
        throw failure(GLADIA_ADAPTER, 'could not be reached');
    }
    if (!response.ok) throw failure(GLADIA_ADAPTER, 'refused the session', answerStatus(response.status, await readSome(response.body)));
    let url: unknown;
    try {
        url = ((await response.json()) as { url?: unknown }).url;
    } catch {
        url = undefined;
    }
    if (typeof url !== 'string' || !/^wss?:\/\//i.test(url)) throw failure(GLADIA_ADAPTER, 'sent a session without a socket address');
    return { url };
}

export class GladiaRecognition implements RecognitionConnector {
    private readonly connector: RecognitionConnector;

    constructor(options: { finalTimeoutMs?: number } = {}) {
        this.connector = socketHearing({
            adapter: GLADIA_ADAPTER,
            endpoint: GLADIA_ENDPOINT,
            finalTimeoutMs: options.finalTimeoutMs,
            connect: openSession,
            finish: () => [JSON.stringify({ type: 'stop_recording' })],
            closeIsFinished: true,
            // Only a normal close ends with the last words: any other close (a dropped line, an error code) is a failure
            closed: (code) => (code === 1000 ? undefined : { error: {} }),
            read: (data, isBinary): HearingMessage | undefined => {
                if (isBinary) return undefined;
                const answer = JSON.parse(data.toString()) as GladiaAnswer;
                if (typeof answer !== 'object' || answer === null || answer.type !== 'transcript') return undefined;
                const text = answer.data?.utterance?.text;
                if (typeof text !== 'string') return undefined;
                return answer.data?.is_final === true ? { committed: text.trim() } : { interim: text.trim() };
            },
        });
    }

    listen(settings: RecognitionSettings, events: RecognizerEvents): Recognizer {
        return this.connector.listen(settings, events);
    }
}
