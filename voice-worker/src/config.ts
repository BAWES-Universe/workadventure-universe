// Settings come from the environment. Everything has a default that works on one machine; none of it switches voice on or off.
import { DEFAULT_HELD_PACE, DEFAULT_MAX_HELD } from './held.ts';
import { DEFAULT_CARTESIA_VERSION } from './cartesia.ts';
import type { IceConfig } from './lane.ts';
import { DEFAULT_BARGE_IN_MS } from './recognition.ts';
import { DEFAULT_SONIOX_FINAL_TIMEOUT_MS } from './soniox.ts';
import { DEFAULT_MAX_PREVIEWS, DEFAULT_MAX_PREVIEW_SECONDS } from './preview.ts';
import { sileroLoader } from './speechObserverRuntime.ts';
import { YIELD_POLICIES, type YieldPolicy } from './yieldControl.ts';
import { DEFAULT_MAX_REPLY_SECONDS, DEFAULT_MAX_UTTERANCE_SECONDS, DEFAULT_SPEECH_TIMEOUT_SECONDS, type WorkerOptions } from './server.ts';

/** People the speech observer watches at once when switched on: the load it was measured at (9 + 6). */
export const DEFAULT_SPEECH_OBSERVER_MAX_STREAMS = 15;

const int = (value: string | undefined, fallback: number): number => {
    const parsed = Number.parseInt(value ?? '', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

function parseIce(env: NodeJS.ProcessEnv): IceConfig {
    const ice: IceConfig = {};
    // VOICE_ICE_SERVERS: JSON list like [{"urls":"turn:turn.example:3478","username":"u","credential":"p"}]
    if (env.VOICE_ICE_SERVERS) ice.iceServers = JSON.parse(env.VOICE_ICE_SERVERS);
    // VOICE_ICE_PORT_RANGE: "40000-40100", the UDP ports to open on the host
    const range = /^(\d+)-(\d+)$/.exec(env.VOICE_ICE_PORT_RANGE ?? '');
    if (range) ice.icePortRange = [Number(range[1]), Number(range[2])];
    // VOICE_PUBLIC_IP: the address people can reach this machine on, when it is behind a NAT
    if (env.VOICE_PUBLIC_IP) ice.iceAdditionalHostAddresses = env.VOICE_PUBLIC_IP.split(',').map((a) => a.trim());
    return ice;
}

/**
 * The pause (yieldControl.ts), on for every bot whenever the speech observer is on: a bot's voice pauses on a loud sound and
 * stops only once it is speech. VOICE_YIELD_POLICY picks how (`hold`, the default; `confirm` and `dip` exist only to be
 * compared). There is no per-bot list and nothing for anyone to set.
 */
function yieldFromEnv(env: NodeJS.ProcessEnv): Pick<WorkerOptions, 'yieldBots'> {
    const policy = (YIELD_POLICIES as readonly string[]).includes(env.VOICE_YIELD_POLICY ?? '') ? (env.VOICE_YIELD_POLICY as YieldPolicy) : 'hold';
    return { yieldBots: { policy } };
}

export function optionsFromEnv(env: NodeJS.ProcessEnv = process.env): WorkerOptions {
    return {
        port: int(env.VOICE_WORKER_PORT, 8830),
        host: env.VOICE_WORKER_HOST || '127.0.0.1',
        secret: env.VOICE_WORKER_SECRET || undefined,
        maxLanes: int(env.VOICE_MAX_LANES, 200),
        maxSessionsPerConnection: int(env.VOICE_MAX_SESSIONS_PER_BOT, 64),
        ice: parseIce(env),
        maxUtteranceSeconds: int(env.VOICE_MAX_UTTERANCE_SECONDS, DEFAULT_MAX_UTTERANCE_SECONDS),
        maxReplySeconds: int(env.VOICE_MAX_REPLY_SECONDS, DEFAULT_MAX_REPLY_SECONDS),
        speechTimeoutSeconds: int(env.VOICE_SPEECH_TIMEOUT_SECONDS, DEFAULT_SPEECH_TIMEOUT_SECONDS),
        bargeInMs: int(env.VOICE_BARGE_IN_MS, DEFAULT_BARGE_IN_MS),
        cartesiaVersion: env.VOICE_CARTESIA_VERSION?.trim() || DEFAULT_CARTESIA_VERSION,
        ownSpeechSampleRate: int(env.VOICE_OPENAI_COMPATIBLE_SAMPLE_RATE, 24_000),
        maxPreviewSeconds: int(env.VOICE_MAX_PREVIEW_SECONDS, DEFAULT_MAX_PREVIEW_SECONDS),
        maxPreviews: int(env.VOICE_MAX_PREVIEWS, DEFAULT_MAX_PREVIEWS),
        heldPace: int(env.VOICE_HELD_PACE, DEFAULT_HELD_PACE),
        maxHeld: int(env.VOICE_MAX_HELD, DEFAULT_MAX_HELD),
        recognitionFinalTimeoutSeconds: int(env.VOICE_RECOGNITION_FINAL_TIMEOUT_SECONDS, DEFAULT_SONIOX_FINAL_TIMEOUT_MS / 1000),
        // The speech detector (speechObserver.ts) and with it the pause, on wherever the model is (the image sets it). The one
        // way off, for engineers only: VOICE_SPEECH_OBSERVER=0, then restart; every bot is back to today's rule (the voice
        // stops on any loud sound). It watches at most VOICE_SPEECH_OBSERVER_MAX_STREAMS people at once (default 15, the load
        // it was measured at: 9 people in 3 proximity sessions and 6 in 2 LiveKit rooms); anyone beyond that is not watched,
        // and today's rule decides for them.
        ...(env.VOICE_SPEECH_OBSERVER !== '0' && env.VOICE_SPEECH_OBSERVER_MODEL
            ? {
                  speechObserver: {
                      load: sileroLoader({ modelPath: env.VOICE_SPEECH_OBSERVER_MODEL, runtime: env.VOICE_SPEECH_OBSERVER_RUNTIME, env }),
                      maxStreams: int(env.VOICE_SPEECH_OBSERVER_MAX_STREAMS, DEFAULT_SPEECH_OBSERVER_MAX_STREAMS),
                      stretchTimeoutMs: int(env.VOICE_SPEECH_EVIDENCE_TIMEOUT_MS, 300),
                  },
                  ...yieldFromEnv(env),
              }
            : {}),
    };
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

// The worker is open to anyone who can reach its port when no secret is set, so a worker listening beyond this machine
// must have one. Returns the reason to refuse to start, or undefined when the settings are safe.
export function startupProblem(options: Pick<WorkerOptions, 'host' | 'secret'>): string | undefined {
    if (options.secret || LOOPBACK_HOSTS.has(options.host)) return undefined;
    return `VOICE_WORKER_SECRET is not set while listening on ${options.host}: anyone who can reach this port could use the worker. Set VOICE_WORKER_SECRET, or set VOICE_WORKER_HOST=127.0.0.1.`;
}
