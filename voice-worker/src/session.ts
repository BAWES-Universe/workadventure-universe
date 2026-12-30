// A session = one bot in one bubble. Audio travels one of two ways, never both: a lane per person (peer-to-peer), or
// one LiveKit room for the whole bubble. The bot server decides who gets which and when (it follows the game's own
// transport rules); the session only carries it out. Every path has an epoch from one counter, and the newest wins:
// a newer lane replaces the old lane, the room replaces every older lane, a lane replaces an older room, and anything
// still addressed to an older epoch is dropped.
import { type ConnectorRegistry, type ProviderReporter, type RecognitionSettings, Secret, type SpeechConnector, type SpeechSettings, type Voice, isRejection, statusOf } from './connectors.ts';
import type { Counters } from './counters.ts';
import { FAKE_SPEECH_SETTINGS } from './fakeSpeech.ts';
import { Lane, type IceConfig } from './lane.ts';
import type { Latency } from './latency.ts';
import type { Expression, LeaveReason, Mode, ProviderPart, RecognitionConfig, Signal, SpeechConfig, WorkerToBot } from './protocol.ts';
import { modeListens } from './protocol.ts';
import { Recognition } from './recognition.ts';
import { baseLanguage } from './kit/signIn.ts';
import { measuredRules } from './transcript.ts';
import type { Recognizer, RecognizerEvents, RecognizerFactory } from './recognizer.ts';
import { RoomTransport } from './roomTransport.ts';
import { Speaker } from './speaker.ts';
import { YieldControl, type YieldPolicy } from './yieldControl.ts';
import type { SessionObserver } from './speechObserver.ts';
import { cleanTerms } from './terms.ts';
import type { InputSink } from './transport.ts';

/** A connection that has not come up this long after the person's offer is given up. */
const CONNECT_TIMEOUT_MS = 20000;
const STATUS_INTERVAL_MS = 5000;

/** A message to the bot server as the session writes it; the session id and time are added on the way out. */
export type OutgoingMessage = WorkerToBot extends infer M ? (M extends WorkerToBot ? Omit<M, 'sessionId' | 'ts'> : never) : never;

export interface SessionHost {
    engineId: string;
    counters: Counters;
    ice: IceConfig;
    input: InputSink;
    /** The providers a bubble may name. */
    connectors: ConnectorRegistry;
    /** Turns people's speech into words when the bubble names no provider. Without one, audio is only counted. */
    recognizer?: RecognizerFactory;
    /** The longest stretch of speech taken, in audio milliseconds. */
    maxUtteranceMs: number;
    /** Speaks when the bubble names no provider (the test engine). */
    defaultSpeech: SpeechConnector;
    /** The longest any reply may play. */
    maxReplyMs: number;
    /** The longest wait for the next piece of a reply's audio before the provider counts as failed. */
    speechTimeoutMs: number;
    /** Voiced audio before a person counts as speaking over the bot. */
    bargeInMs?: number;
    /** How long turns take, per provider (#1865). Times only. Absent: not measured. */
    latency?: Latency;
    /** Lanes alive in the whole worker, to enforce the limit. */
    laneCount(): number;
    maxLanes: number;
    /** Internal, absent unless the worker was started with it: gives this session a listener that only counts, to copy permitted audio to (speechObserver.ts). */
    observerFor?(about: { botSpeaking: () => boolean }): SessionObserver;
    /** Internal, the limited owner rollout: how this bot's voice yields to a loud sound (yieldControl.ts), or undefined for today's rule. */
    yieldPolicyFor?(botId: string): YieldPolicy | undefined;
    send(message: OutgoingMessage): void;
}

/** The providers a bubble asked for when its session was opened. Keys are held as Secrets from here on. */
export interface SessionSettings {
    recognition?: RecognitionConfig;
    speech?: SpeechConfig;
    expression?: Expression;
    /** The longest stretch of one person's speech taken, in seconds of audio (#1669). Missing: the worker's own setting. */
    turnSeconds?: number;
}

/** A recognizer that gives up on its first audio (the adapter is unknown, or the connector could not start). It says so once. */
function failingRecognizer(events: RecognizerEvents, error?: unknown): Recognizer {
    let said = false;
    const fail = () => {
        if (said) return;
        said = true;
        const status = statusOf(error);
        events.failed('', status === undefined ? undefined : { status });
    };
    return { push: fail, finish: fail, close: () => (said = true) };
}

/** Keeps a connector's recognizer from throwing into the audio path: a throw is a failure at the provider. */
function guardedRecognizer(inner: Recognizer, events: RecognizerEvents): Recognizer {
    let broken = false;
    const guard = (run: () => void) => {
        if (broken) return;
        try {
            run();
        } catch (error) {
            broken = true;
            const status = statusOf(error);
            events.failed('', status === undefined ? undefined : { status });
        }
    };
    return { push: (pcm) => guard(() => inner.push(pcm)), finish: () => guard(() => inner.finish()), close: () => { broken = true; inner.close(); }, pauseMs: inner.pauseMs };
}

/** A reply counts as the answer to a spoken turn only if it comes this soon after it (#1865). */
const PAIR_WITHIN_MS = 60_000;

export class Session {
    voice: 'active' | 'stopped' = 'active';
    readonly lanes = new Map<string, Lane>();
    room?: RoomTransport;
    private readonly newest = new Map<string, number>();
    private newestRoom = 0;
    private readonly timers = new Map<Lane, NodeJS.Timeout>();
    private readonly speaker: Speaker;
    /** Where a person's permitted audio goes: through recognition when there is a recognizer, else straight to the tap. */
    private readonly input: InputSink;
    private readonly recognition?: Recognition;
    private readonly languages = new Map<string, readonly string[]>();
    /** Only when the worker was started with the speech observer. */
    private readonly observer?: SessionObserver;
    /** Only for a bot in the owner rollout, with the speech observer on. */
    private readonly yielding?: YieldControl;
    private readonly statusTimer: NodeJS.Timeout;
    private closing = false;
    /** The names the hearing is asked to expect (#1864): the bot's own and the other voice bots'. The next stretch of speech reads them. */
    private terms: string[] = [];
    /** Each person's latest turn that came through whole, until a reply is handed over (#1865). Kept per person so two people never share one slot. */
    private readonly unanswered = new Map<string, { at: number; endOfSpeechAt: number }>();
    /** When the person stopped talking, for each reply that answers a spoken turn and has not started yet. */
    private readonly answering = new Map<string, number>();

    constructor(
        readonly id: string,
        readonly bubbleId: string,
        readonly botId: string,
        private readonly host: SessionHost,
        public defaultMode: Mode = 'talk',
        settings: SessionSettings = {}
    ) {
        this.terms = cleanTerms(settings.recognition?.terms);
        const observer = host.observerFor?.({ botSpeaking: () => this.speaker.speaking });
        this.observer = observer;
        const policy = observer ? host.yieldPolicyFor?.(botId) : undefined;
        if (observer && policy) {
            const speaker = (): Speaker => this.speaker;
            this.yielding = new YieldControl({
                policy,
                counters: host.counters,
                observer,
                speaker: {
                    get playingId() {
                        return speaker().playingId;
                    },
                    hold: () => speaker().hold(),
                    resume: (segmentId) => speaker().resume(segmentId),
                    setGain: (gain) => speaker().setGain(gain),
                },
            });
            // A pause that ends with nothing proven (the person is no longer heard) stops the reply as today
            this.yielding.onStopHeld = () => {
                if (this.voice === 'active') this.speaker.bargeIn();
            };
        }
        const hearing = this.hearingFor(settings.recognition);
        this.recognition = hearing
            ? new Recognition({
                  factory: hearing.factory,
                  languagesFor: (id) => settings.recognition?.language ? [baseLanguage(settings.recognition.language)] : this.languages.get(id) ?? [],
                  calibration: settings.recognition ? measuredRules.get(settings.recognition.adapter) : undefined,
                  provider: hearing.provider,
                  maxUtteranceMs: settings.turnSeconds !== undefined ? settings.turnSeconds * 1000 : host.maxUtteranceMs,
                  counters: host.counters,
                  send: (message) => host.send(message),
                  next: host.input,
                  bargeInMs: host.bargeInMs,
                  onFinal: ({ participantId, hearMs }) => this.heardTurn(settings.recognition?.adapter, participantId, hearMs),
                  // A person speaking over the bot stops its voice at once, here, with no round trip; and a reply is
                  // likely soon, so the speaking provider gets ready for it. For a bot in the owner rollout the voice
                  // pauses first and stops only once it is speech (yieldControl.ts); everyone else, as today
                  ...(this.yielding ? { interruptions: this.yielding } : {}),
                  onSpeaking: (participantId, stopVoice) => {
                      const stopped = stopVoice ? this.speaker.bargeIn() : false;
                      this.speaker.prepare();
                      // Told only afterwards, and only so it can count its own firings beside this decision
                      observer?.baseline(participantId, stopped);
                  },
              })
            : undefined;
        const heard = this.recognition ? this.recognition.sink : host.input;
        // The observer is handed each frame only after the session has dealt with it, and can change nothing about it
        this.input = observer
            ? (frame) => {
                  heard(frame);
                  observer.frame(frame, this.room !== undefined && frame.epoch === this.room.epoch ? 'room' : 'lane');
              }
            : heard;
        const speech = this.speakingFor(settings.speech, settings.expression);
        this.speaker = new Speaker({
            counters: host.counters,
            ...speech,
            voice: {
                speak: (request) => this.speakParts(speech.voice, request),
                prepare: () => speech.voice.prepare?.(),
                release: () => speech.voice.release?.(),
            },
            maxReplyMs: host.maxReplyMs,
            speechTimeoutMs: host.speechTimeoutMs,
            targets: () => (this.room ? [...this.lanes.values(), this.room] : [...this.lanes.values()]),
            active: () => this.voice === 'active',
            progress: (message) => {
                if (message.finished) {
                    this.answering.delete(message.segmentId);
                    this.forgetParts(message.segmentId);
                }
                host.send({ type: 'playback.progress', ...message });
            },
            firstFrame: ({ segmentId, speakMs, playMs, sentAt }) => this.firstFrame(settings.recognition?.adapter, settings.speech?.adapter, segmentId, speakMs, playMs, sentAt),
        });
        this.statusTimer = setInterval(() => this.sendStatus(), STATUS_INTERVAL_MS);
        this.statusTimer.unref?.();
    }

    private reporter(part: ProviderPart, adapter: string): ProviderReporter {
        const c = this.host.counters;
        return {
            ok: () => {
                c.inc(`provider_ok_${part}`);
                this.host.send({ type: 'provider.ok', part, adapter });
            },
            failed: (status) => {
                c.inc(`provider_failed_${part}`);
                const rejected = isRejection(status);
                this.host.send({ type: 'provider.failed', part, adapter, ...(status === undefined ? {} : { status }), ...(rejected ? { rejected: true as const } : {}) });
            },
        };
    }

    /** Hearing for this bubble: the provider it names, else the worker's own engine. An adapter the worker does not have hears nothing and says so. */
    private hearingFor(config?: RecognitionConfig): { factory: RecognizerFactory; provider?: ProviderReporter } | undefined {
        if (!config) return this.host.recognizer ? { factory: this.host.recognizer } : undefined;
        const settings: RecognitionSettings = {
            adapter: config.adapter,
            model: config.model,
            key: new Secret(config.key ?? ''),
            endpoint: config.endpoint,
            region: config.region,
            language: config.language,
        };
        const connector = this.host.connectors.recognition(config.adapter);
        const factory: RecognizerFactory = (events, languages) => {
            if (!connector) return failingRecognizer(events);
            try {
                return guardedRecognizer(connector.listen({ ...settings, terms: this.terms, languages }, events), events);
            } catch (error) {
                return failingRecognizer(events, error);
            }
        };
        return { factory, provider: this.reporter('recognition', config.adapter) };
    }

    /** Speaking for this bubble, the same way. An adapter the worker does not have makes every reply fail at once, so it ends in text. */
    private speakingFor(config?: SpeechConfig, expression?: Expression): { voice: Voice; provider?: ProviderReporter } {
        if (!config) {
            const speech = this.host.defaultSpeech;
            return { voice: { speak: (request) => speech.speak({ ...request, settings: FAKE_SPEECH_SETTINGS, expression: this.expressionForReply(expression) }) } };
        }
        const settings: SpeechSettings = { adapter: config.adapter, model: config.model, voiceId: config.voiceId, key: new Secret(config.key ?? ''), endpoint: config.endpoint, region: config.region, language: config.language };
        const connector = this.host.connectors.speech(config.adapter);
        const voice: Voice = {
            speak: (request) =>
                connector
                    ? connector.speak({ ...request, lang: request.lang ?? settings.language, settings, expression: this.expressionForReply(expression) })
                    : (async function* (): AsyncGenerator<Int16Array> {
                          throw new Error('no such speech adapter');
                      })(),
            // Getting ready is a speed-up only: nothing it does may stop the bubble
            prepare: () => {
                try {
                    connector?.prepare?.({ settings, lang: settings.language, expression });
                } catch {
                    // The reply opens its own connection
                }
            },
            release: () => {
                try {
                    connector?.release?.(settings);
                } catch {
                    // Closed with the bubble anyway
                }
            },
        };
        return { voice, provider: this.reporter('speech', config.adapter) };
    }

    /** Starts a connection with a person. A newer epoch replaces the one before it; an older or equal one is refused. */
    async openLane(participantId: string, epoch: number, mode: Mode = this.defaultMode, languages: string[] = []): Promise<void> {
        const c = this.host.counters;
        if (epoch <= Math.max(this.newest.get(participantId) ?? 0, this.newestRoom)) {
            c.inc('stale_dropped');
            this.host.send({ type: 'error', code: 'stale_epoch', message: 'lane.open with an old epoch', participantId, epoch });
            return;
        }
        // The bubble is back on peer-to-peer: the room goes first, so only one path carries audio
        if (this.room) await this.dropRoom(this.room, 'closed', true);
        const old = this.lanes.get(participantId);
        if (!old && this.host.laneCount() >= this.host.maxLanes) {
            c.inc('lanes_refused');
            this.host.send({ type: 'error', code: 'at_capacity', message: 'too many audio connections', participantId, epoch });
            return;
        }
        this.newest.set(participantId, epoch);
        // One path at a time: the old one is fenced before the new one can carry anything
        if (old) await this.dropLane(old, 'superseded', false);
        const lane = new Lane(
            participantId,
            epoch,
            mode,
            {
                counters: c,
                ice: this.host.ice,
                input: this.input,
                sendSignal: (l, signal) => this.currentLane(l) && this.host.send({ type: 'lane.signal', participantId: l.participantId, epoch: l.epoch, signal }),
                onConnected: (l) => {
                    if (!this.currentLane(l)) return;
                    this.clearTimer(l);
                    c.inc('lanes_connected');
                    this.host.send({ type: 'participant.join', participantId: l.participantId, epoch: l.epoch });
                    this.sendStatus();
                },
                onGone: (l, reason) => void this.dropLane(l, reason, true),
            },
            () => this.voice === 'active'
        );
        this.languages.set(participantId, languages);
        this.lanes.set(participantId, lane);
        c.inc('lanes_opened');
        c.max('peak_lanes', this.host.laneCount());
        this.timers.set(lane, setTimeout(() => void this.dropLane(lane, 'timeout', true), CONNECT_TIMEOUT_MS));
    }

    private currentLane(lane: Lane): boolean {
        return !lane.gone && this.lanes.get(lane.participantId) === lane;
    }

    private clearTimer(lane: Lane): void {
        clearTimeout(this.timers.get(lane));
        this.timers.delete(lane);
    }

    /** Hands a signal from the person to its lane. Anything not addressed to the current lane is dropped. */
    async signal(participantId: string, epoch: number, signal: Signal): Promise<void> {
        const lane = this.laneFor(participantId, epoch);
        if (lane) await lane.signal(signal);
    }

    async closeLane(participantId: string, epoch: number, reason: LeaveReason = 'left'): Promise<void> {
        const lane = this.laneFor(participantId, epoch);
        if (lane) await this.dropLane(lane, reason, true);
    }

    private laneFor(participantId: string, epoch: number): Lane | undefined {
        const lane = this.lanes.get(participantId);
        if (!lane || lane.epoch !== epoch || lane.gone) {
            this.host.counters.inc('stale_dropped');
            this.host.send({ type: 'error', code: 'stale_epoch', message: 'no current lane for that epoch', participantId, epoch });
            return undefined;
        }
        return lane;
    }

    /** Ends a lane. The leave is announced for the lane that was current; a replaced lane is only closed. */
    private async dropLane(lane: Lane, reason: LeaveReason, announce: boolean): Promise<void> {
        if (lane.gone) return;
        const current = this.lanes.get(lane.participantId) === lane;
        this.clearTimer(lane);
        // gone is set first: from here on nothing more is heard from or sent to this path
        lane.gone = true;
        if (current) {
            this.languages.delete(lane.participantId);
            this.lanes.delete(lane.participantId);
        }
        // What they were saying is offered back to them (they left on purpose: dropped)
        this.recognition?.interrupt(lane.participantId, lane.epoch, reason === 'left' ? 'cleared' : 'lost');
        this.observer?.drop((participantId, epoch) => participantId === lane.participantId && epoch === lane.epoch);
        this.host.counters.inc('lanes_closed');
        if (announce && current && !this.closing) {
            this.host.send({ type: 'participant.leave', participantId: lane.participantId, epoch: lane.epoch, reason });
        }
        await lane.stop();
        if (!this.closing) this.sendStatus();
    }

    /** Joins the bubble's LiveKit room and drops every older lane: the room is the one path from here on. */
    async joinRoom(epoch: number, serverUrl: string, token: string): Promise<void> {
        const c = this.host.counters;
        if (epoch <= Math.max(this.newestRoom, ...this.newest.values())) {
            c.inc('stale_dropped');
            this.host.send({ type: 'error', code: 'stale_epoch', message: 'room.join with an old epoch', epoch });
            return;
        }
        if (!this.room && this.lanes.size === 0 && this.host.laneCount() >= this.host.maxLanes) {
            c.inc('lanes_refused');
            this.host.send({ type: 'error', code: 'at_capacity', message: 'too many audio connections', epoch });
            return;
        }
        this.newestRoom = epoch;
        if (this.room) await this.dropRoom(this.room, 'closed', false);
        for (const lane of [...this.lanes.values()]) await this.dropLane(lane, 'superseded', true);
        const room = new RoomTransport(epoch, serverUrl, token, {
            counters: c,
            input: this.input,
            voiceActive: () => this.voice === 'active',
            onConnected: (r) => {
                if (this.room !== r) return;
                c.inc('rooms_connected');
                this.host.send({ type: 'room.state', epoch: r.epoch, state: 'connected' });
                this.sendStatus();
            },
            onGone: (r, state) => void this.dropRoom(r, state, true),
        });
        this.room = room;
        c.inc('rooms_opened');
        c.max('peak_lanes', this.host.laneCount());
        // Connecting takes a while; the session keeps handling messages meanwhile
        void room.start().catch(() => void this.dropRoom(room, 'failed', true));
    }

    async leaveRoom(epoch: number): Promise<void> {
        if (!this.room || this.room.epoch !== epoch) {
            this.host.counters.inc('stale_dropped');
            this.host.send({ type: 'error', code: 'stale_epoch', message: 'no current room for that epoch', epoch });
            return;
        }
        await this.dropRoom(this.room, 'closed', true);
    }

    setLanguages(participantId: string, epoch: number, languages: string[]): void {
        const current = this.lanes.get(participantId)?.epoch === epoch || (this.room?.epoch === epoch && this.room.names(participantId));
        if (current) this.languages.set(participantId, languages);
        else this.host.counters.inc('stale_dropped');
    }

    setRoomPeople(epoch: number, people: { participantId: string; mode: Mode; languages?: string[] }[]): void {
        if (!this.room || this.room.epoch !== epoch) {
            this.host.counters.inc('stale_dropped');
            this.host.send({ type: 'error', code: 'stale_epoch', message: 'no current room for that epoch', epoch });
            return;
        }
        this.languages.clear();
        for (const person of people) this.languages.set(person.participantId, person.languages ?? []);
        this.room.setPeople(people);
        // Someone no longer named, or not in a mode that listens, is no longer heard: their unfinished words go nowhere
        const heard = new Set(people.filter((person) => modeListens(person.mode)).map((person) => person.participantId));
        this.recognition?.forget((participantId) => heard.has(participantId) || this.lanes.has(participantId));
        this.observer?.drop((participantId) => !heard.has(participantId) && !this.lanes.has(participantId));
    }

    private async dropRoom(room: RoomTransport, state: 'closed' | 'failed', announce: boolean): Promise<void> {
        if (room.gone) return;
        const current = this.room === room;
        room.gone = true;
        if (current) {
            this.languages.clear();
            this.room = undefined;
        }
        this.recognition?.interruptEpoch(room.epoch, 'lost');
        this.observer?.drop((_, epoch) => epoch === room.epoch);
        this.host.counters.inc('rooms_closed');
        if (announce && current && !this.closing) this.host.send({ type: 'room.state', epoch: room.epoch, state });
        await room.stop();
        if (!this.closing) this.sendStatus();
    }

    setMode(mode: Mode, participantId?: string, requestId?: string): void {
        if (!participantId) {
            this.defaultMode = mode;
            for (const lane of this.lanes.values()) lane.mode = mode;
        } else {
            const lane = this.lanes.get(participantId);
            if (lane) lane.mode = mode;
        }
        this.room?.setMode(mode, participantId);
        // Not listening any more: what they had said so far goes nowhere
        if (!modeListens(mode)) {
            this.recognition?.forget((id) => (participantId ? id !== participantId : false));
            this.observer?.drop((id) => (participantId ? id === participantId : true));
        }
        // Asked to confirm: the path that carries this person's audio follows the mode from now (the lane reads it per frame, the room has
        // just subscribed or unsubscribed their microphone)
        if (participantId && requestId) {
            const lane = this.lanes.get(participantId);
            const room = this.room && !this.room.gone && this.room.names(participantId) ? this.room : undefined;
            const path = lane && !lane.gone ? { path: 'lane' as const, epoch: lane.epoch } : room ? { path: 'room' as const, epoch: room.epoch } : { path: 'none' as const };
            this.host.send({ type: 'mode.ack', participantId, requestId, mode, ...path });
        }
        this.sendStatus();
    }

    // One queue slot per reply. Speaker enforces the same privacy, abort signal and time cap across
    // every sentence. Its existing provider timeout also bounds a wait for a missing continuation.
    private readonly replies = new Map<string, {
        parts: string[]; count: number; characters: number; onlyFor?: string; lang?: string; maxMs?: number;
        wake?: () => void;
    }>();

    // The speaker may queue several replies before it opens the connector. Resolve
    // the override by the playing reply, never the last one enqueued for this session.
    private readonly replyExpressions = new Map<string, Expression>();

    private expressionForReply(fallback?: Expression): Expression | undefined {
        const id = this.speaker.playingId;
        return (id ? this.replyExpressions.get(id) : undefined) ?? fallback;
    }

    private forgetParts(id: string): void {
        this.replyExpressions.delete(id);
        const reply = this.replies.get(id);
        this.replies.delete(id);
        reply?.wake?.();
    }

    private async *speakParts(voice: Voice, request: Parameters<Voice['speak']>[0]): AsyncGenerator<Int16Array> {
        if (request.signal.aborted) return;
        const id = this.speaker.playingId;
        const reply = id && this.replies.get(id);
        if (!reply) return yield* voice.speak(request);
        for (let index = 0; index < reply.count; index++) {
            if (request.signal.aborted) return;
            if (!reply.parts[index]) await new Promise<void>((wake) => (reply.wake = wake));
            if (request.signal.aborted || !reply.parts[index]) return;
            let heard = false;
            for await (const pcm of voice.speak({ ...request, text: reply.parts[index] })) {
                if (request.signal.aborted) return;
                if (pcm.length) heard = true;
                yield pcm;
            }
            if (!heard) throw new Error('No audio for this sentence');
        }
    }

    /** The first committed part starts the reply. Later parts never start one on their own. */
    say(segmentId: string, text: string, maxMs?: number, lang?: string, onlyFor?: string, expression?: Expression): void {
        const part = /^(s\d+):(\d+):(\d+)$/.exec(segmentId);
        if (part) {
            const [, id, position, total] = part;
            const index = Number(position);
            const count = Number(total);
            // Keep the existing whole-reply text budget (voice bridge v1).
            // https://github.com/BAWES-Universe/workadventure-universe/blob/universe-develop/voice-worker/schema.json#L87
            const limit = 4000;
            const size = [...text].length;
            const reply = this.replies.get(id);
            if (reply) {
                if (index !== reply.parts.length || count !== reply.count || index >= count ||
                    onlyFor !== reply.onlyFor || lang !== reply.lang || maxMs !== reply.maxMs ||
                    reply.characters + size + 1 > limit) {
                    this.speaker.retract(id);
                    return;
                }
                reply.parts.push(text);
                reply.characters += size + 1;
                reply.wake?.();
                reply.wake = undefined;
                return;
            }
            if (index !== 0 || count < 2 || count > limit || size > limit) return;
            this.replies.set(id, { parts: [text], characters: size, count, maxMs, lang, onlyFor });
            segmentId = id;
        }
        // Only the first segment reaches here. A late cue cannot change a queued sentence.
        if (expression) this.replyExpressions.set(segmentId, expression);
        this.pairReply(segmentId);
        this.speaker.enqueue(segmentId, text, maxMs, lang, onlyFor);
    }

    // ---- how long a turn takes (#1865): times and provider names only ----

    /** A person's stretch of speech came through whole: how long after they stopped talking (a bubble with a real hearing provider only). */
    private heardTurn(adapter: string | undefined, participantId: string, hearMs: number): void {
        if (!adapter) return;
        const now = performance.now();
        this.host.latency?.record('hear', adapter, hearMs);
        this.unanswered.set(participantId, { at: now, endOfSpeechAt: now - hearMs });
    }

    /**
     * The bot's reply arrived. Which turn a reply answers is not in the message, so it is paired only when there is no doubt: exactly
     * one person has a turn not yet answered, and it is under a minute old (a reply slower than that is a failure to answer, and an old turn the bot chose not to answer must not be matched with a later, unprompted message). Then the time since their words were final is the
     * bot's to think, and the whole turn can be timed. With two people waiting, or none, the reply may answer either (or a typed or
     * unprompted message), so nothing is recorded for it: a missing number is better than a wrong one. Either way the turns waiting
     * are cleared, so a later reply is never matched to an older turn.
     */
    private pairReply(segmentId: string): void {
        const now = performance.now();
        const waiting = [...this.unanswered.values()].filter((turn) => now - turn.at <= PAIR_WITHIN_MS);
        this.unanswered.clear();
        if (waiting.length !== 1) return;
        const turn = waiting[0];
        this.host.latency?.record('think', 'bot', now - turn.at);
        this.answering.set(segmentId, turn.endOfSpeechAt);
        for (const oldest of this.answering.keys()) {
            if (this.answering.size <= 32) break;
            this.answering.delete(oldest);
        }
    }

    private firstFrame(hearing: string | undefined, speaking: string | undefined, segmentId: string, speakMs: number, playMs: number, sentAt: number): void {
        const latency = this.host.latency;
        const endOfSpeechAt = this.answering.get(segmentId);
        this.answering.delete(segmentId);
        if (!latency || !speaking) return;
        latency.record('speak', speaking, speakMs);
        latency.record('play', speaking, playMs);
        if (endOfSpeechAt !== undefined && hearing) latency.record('total', `${hearing}>${speaking}`, sentAt - endOfSpeechAt);
    }

    retract(segmentId: string): void {
        this.speaker.retract(segmentId);
    }

    /** Another voice bot came or went: the next stretch of speech is heard with the new names. One already open keeps the old. */
    setTerms(terms: unknown): void {
        this.terms = cleanTerms(terms);
    }

    stopVoice(): void {
        this.voice = 'stopped';
        this.speaker.stopAll('voice_stop');
        // Mid-sentence when the voice ran out: the words so far are offered back, so nothing said is lost
        this.recognition?.interruptAll('lost', 'stopped');
        this.observer?.drop(() => true);
        this.room?.refresh();
        this.sendStatus();
    }

    sendStatus(): void {
        if (this.closing) return;
        this.host.send({
            type: 'engine.status',
            engineId: this.host.engineId,
            voice: this.voice,
            mode: this.defaultMode,
            lanes: [...this.lanes.values()].filter((l) => !l.gone).map((l) => ({ participantId: l.participantId, epoch: l.epoch, healthy: l.healthy(), mode: l.mode })),
            ...(this.room && !this.room.gone ? { room: { epoch: this.room.epoch, connected: this.room.connected } } : {}),
            counters: this.host.counters.snapshot(),
        });
    }

    async close(): Promise<void> {
        if (this.closing) return;
        this.closing = true;
        clearInterval(this.statusTimer);
        this.yielding?.close();
        this.recognition?.dispose();
        this.observer?.close();
        await this.speaker.shutdown();
        this.replyExpressions.clear();
        for (const id of this.replies.keys()) this.forgetParts(id);
        const room = this.room;
        this.room = undefined;
        if (room) room.gone = true;
        const lanes = [...this.lanes.values()];
        this.lanes.clear();
        this.languages.clear();
        for (const lane of lanes) this.clearTimer(lane);
        await Promise.allSettled([...lanes.map((lane) => ((lane.gone = true), lane.stop())), ...(room ? [room.stop()] : [])]);
    }
}
