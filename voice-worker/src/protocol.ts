// Types for the voice bridge between the bot server and this worker. The contract is schema.json (and PROTOCOL.md);
// this file mirrors it for TypeScript. bots/voice/protocol.ts holds the bot server's copy: the integration test
// checks both against the schema.

export type Mode = 'off' | 'listen_only' | 'talk' | 'type_and_listen' | 'speak_and_read';
export const MODES: readonly Mode[] = ['off', 'listen_only', 'talk', 'type_and_listen', 'speak_and_read'];
/** Whether the worker takes this person's microphone audio in. */
export const modeListens = (m: Mode): boolean => m === 'talk' || m === 'speak_and_read';
/** Whether the worker plays the bot's audio to this person. */
export const modePlays = (m: Mode): boolean => m === 'talk' || m === 'listen_only' || m === 'type_and_listen';

/** What a person's browser sends while setting up the call (simple-peer signals). */
export type Signal =
    | { type: 'offer' | 'answer'; sdp: string }
    | { type: 'candidate'; candidate: { candidate: string; sdpMLineIndex: number | null; sdpMid: string | null } }
    /** Only from the worker to the person: the offer had no audio, so asks the person to add one and offer again. */
    | { type: 'transceiverRequest'; transceiverRequest: { kind: 'audio'; init?: { direction: 'recvonly' | 'sendrecv' } } };

export type LeaveReason = 'closed' | 'failed' | 'left' | 'superseded' | 'timeout';
/**
 * `barge_in`: a person spoke over the bot. `limit`: the reply reached its longest time. `private`: the reply was for one
 * person alone, and a path it would go out on reaches other people too.
 */
export type PlaybackReason = 'completed' | 'voice_stop' | 'retract' | 'mode' | 'lane_loss' | 'rejected' | 'barge_in' | 'limit' | 'provider' | 'private';

/**
 * What this worker can do beyond the first version of the bridge, named in `session.start`. A bot server relies on one
 * only after it has seen its name: an older worker ignores the fields it does not know.
 *   say.onlyFor: `bot.say` may name the one person a reply is for, and its audio reaches nobody else (game #1993).
 *   playback.verdict: speech over the bot only holds its voice for a bot server that said it judges (`session.open`),
 *     which then says of each line whether the reply stops or goes on.
 */
export const SAY_ONLY_FOR = 'say.onlyFor';
export const PLAYBACK_VERDICT = 'playback.verdict';
export const FEATURES: readonly string[] = [SAY_ONLY_FOR, PLAYBACK_VERDICT];

/** How much feeling the voice puts in. Handed to the speech connector, which maps it to what its provider offers. */
export type Expression = 'restrained' | 'natural' | 'expressive';
export const EXPRESSIONS: readonly Expression[] = ['restrained', 'natural', 'expressive'];
/** Which of the two jobs a provider does. */
export type ProviderPart = 'recognition' | 'speech';

/**
 * What the bot server names for hearing in `session.open`: an adapter (lowercase, as Orbit stores it), the model, and the
 * key. The key is only ever used for the provider call: it is never logged, counted or sent back. A speech server on a person's
 * own computer may have no key: it is left out (game #1874), and the connector sends no Authorization header.
 */
export interface RecognitionConfig {
    adapter: string; model: string; key?: string; endpoint?: string; region?: string; language?: string;
    /** Names the hearing should expect and spell as written here (the bot's own name, the other voice bots' names). At most 16, 64 characters each. */
    terms?: string[];
}
/** The same for speaking, with the voice. */
export interface SpeechConfig { adapter: string; model: string; voiceId: string; key?: string; endpoint?: string; region?: string; language?: string }

interface Base {
    sessionId: string;
    ts?: number;
}

// bot server -> worker
/**
 * `recognition`, `speech`, `expression`: which providers this bubble hears and speaks with. Without them the worker's built-in test engine is used.
 * `turnSeconds`: the longest stretch of one person's speech taken in this bubble (#1669); without it the worker's `VOICE_MAX_UTTERANCE_SECONDS` applies.
 */
export interface SessionOpen extends Base { type: 'session.open'; bubbleId: string; botId: string; judges?: boolean; recognition?: RecognitionConfig; speech?: SpeechConfig; expression?: Expression; turnSeconds?: number }
export interface LaneOpen extends Base { type: 'lane.open'; participantId: string; epoch: number; mode?: Mode; languages?: string[] }
export interface LaneSignalIn extends Base { type: 'lane.signal'; participantId: string; epoch: number; signal: Signal }
export interface LaneClose extends Base { type: 'lane.close'; participantId: string; epoch: number; reason?: LeaveReason }
/**
 * `requestId`: the bot server wants to know when this person's mode has been applied (a person asked the bot to listen, or to stop).
 * The worker answers with `mode.ack` once the path that carries their audio follows the new mode. Only with `participantId`.
 */
export interface ModeSet extends Base { type: 'mode.set'; mode: Mode; participantId?: string; requestId?: string }
/**
 * `maxMs`: the longest this reply may play; at it the audio stops (the text is in the chat in full).
 * `onlyFor`: the one person this reply is for (their participant id). Its audio is sent only on a path that reaches them
 * and nobody else; when the path reaches others too, it is not said and ends with reason `private`.
 */
export interface BotSay extends Base { type: 'bot.say'; segmentId: string; text: string; committed: true; lang?: string; maxMs?: number; onlyFor?: string }
export interface BotRetract extends Base { type: 'bot.retract'; segmentId: string }
/** Whether the line a stretch of speech made was for the bot: the reply held for it stops, or goes on. */
export interface PlaybackVerdict extends Base { type: 'playback.verdict'; turnId: string; verdict: 'stop' | 'go_on' }
export interface VoiceStop extends Base { type: 'voice.stop'; reason: 'allowance_ended' | 'other' }
export interface SessionEnd extends Base { type: 'session.end' }
/** The bubble moved to LiveKit: join its room with the bot's own scoped token. */
export interface RoomJoin extends Base { type: 'room.join'; epoch: number; serverUrl: string; token: string }
export interface RoomLeave extends Base { type: 'room.leave'; epoch: number }
/** The names the hearing should expect, replacing the ones before: another voice bot came or went. Read when the next stretch of speech opens. */
export interface RecognitionTerms extends Base { type: 'recognition.terms'; terms: string[] }
/** The people in the bubble whose microphone the bot may subscribe to, and how each is handled. Replaces the earlier list. */
export interface RoomPeople extends Base { type: 'room.people'; epoch: number; people: { participantId: string; mode: Mode; languages?: string[] }[] }
/** Refresh hints only for the named person and path, for the next turn. */
export interface RecognitionLanguages extends Base { type: 'recognition.languages'; participantId: string; epoch: number; languages: string[] }

// worker -> bot server
/** `features`: see `FEATURES`. Left out by a worker from before there were any. */
export interface SessionStart extends Base { type: 'session.start'; bubbleId: string; mode: Mode; engine: { id: string; kind: 'ts' }; features?: string[] }
export interface ParticipantJoin extends Base { type: 'participant.join'; participantId: string; epoch: number }
export interface ParticipantLeave extends Base { type: 'participant.leave'; participantId: string; epoch: number; reason: LeaveReason }
export interface LaneSignalOut extends Base { type: 'lane.signal'; participantId: string; epoch: number; signal: Signal }
export interface PlaybackProgress extends Base {
    type: 'playback.progress'; segmentId: string; playedMs: number; totalMs?: number; finished: boolean; interrupted: boolean; reason?: PlaybackReason;
}
export interface EngineStatus extends Base {
    type: 'engine.status'; engineId: string; voice: 'active' | 'stopped'; mode: Mode;
    lanes: { participantId: string; epoch: number; healthy: boolean; mode: Mode }[];
    /** Present while the bot is in the bubble's LiveKit room. */
    room?: { epoch: number; connected: boolean };
    counters?: Record<string, number>;
}
/**
 * A `mode.set` with a `requestId` has been applied. `path`: what carries the person's audio now and follows the mode, with its `epoch`:
 * their own connection (`lane`), the bubble's LiveKit room when they are named in it (`room`), or nothing yet (`none`, the mode applies
 * when a path opens: `lane.open` and `room.people` carry it).
 */
export interface ModeAck extends Base { type: 'mode.ack'; participantId: string; requestId: string; mode: Mode; path: 'lane' | 'room' | 'none'; epoch?: number }
export interface RoomState extends Base { type: 'room.state'; epoch: number; state: 'connected' | 'closed' | 'failed' }
/** A person started speaking to the bot. */
export interface UserSpeechStarted extends Base { type: 'user.speech_started'; participantId: string; epoch: number; turnId: string }
/** Withdraw the preview and cached words, without ending the turn. */
export interface UserRetracted extends Base { type: 'user.retracted'; participantId: string; epoch: number; turnId: string }
/** All the words heard so far in the stretch of speech, replacing the last. For that person's eyes only. */
export interface UserPartial extends Base { type: 'user.partial'; participantId: string; epoch: number; turnId: string; text: string }
export type LostReason = 'cap' | 'gap' | 'path' | 'stopped' | 'provider';
/**
 * How a stretch of speech ended. `final`: every word came through, so it becomes the person's own chat line.
 * `lost`: the words (so far) did not all come through, so they are only offered back, never sent. `cleared`: nothing to keep.
 */
export interface UserTurn extends Base {
    type: 'user.turn'; participantId: string; epoch: number; turnId: string; outcome: 'final' | 'lost' | 'cleared'; text?: string; reason?: LostReason; audioMs: number;
}
/** A provider call worked. For speech: one per spoken reply. For recognition: one per stretch of speech the provider answered. */
export interface ProviderOk extends Base { type: 'provider.ok'; part: ProviderPart; adapter: string }
/**
 * A provider call failed. `status`: the provider's HTTP status, when there was one (left out for a timeout or a dropped
 * connection). `rejected`: the provider refused the key itself (401 or 403). Never carries the key or the provider's own words.
 */
export interface ProviderFailed extends Base { type: 'provider.failed'; part: ProviderPart; adapter: string; status?: number; rejected?: true }
export interface ErrorMsg extends Base { type: 'error'; code: string; message: string; participantId?: string; epoch?: number }

export type BotToWorker = SessionOpen | LaneOpen | LaneSignalIn | LaneClose | ModeSet | BotSay | BotRetract | PlaybackVerdict | VoiceStop | SessionEnd | RoomJoin | RoomLeave | RoomPeople | RecognitionLanguages | RecognitionTerms;
export type WorkerToBot =
    | SessionStart | ParticipantJoin | ParticipantLeave | LaneSignalOut | PlaybackProgress | EngineStatus | ModeAck | RoomState | UserSpeechStarted | UserPartial | UserRetracted | UserTurn | ProviderOk | ProviderFailed | ErrorMsg;

