import { ADMIN_API_URL, UPLOAD_MAX_FILESIZE } from "../Enum/EnvironmentVariable";
import { AUDIO_MESSAGE_MAX_FILE_SIZE } from "./AudioMessageValidator";

const MB = 1024 * 1024;
const SERVICE_MB = 50; // The most the chat server takes
const BRICK_READ_MB = 25; // A Brick cannot open more (bots FileLimits brickReadMb)
const GROUP = 10; // MatrixDmBridge keeps the last file and nine before it.
const ORBIT_WAIT_MS = 3000; // Play BotApiService ACCESS_CHECK_TIMEOUT_MS

export interface UploadLimits {
  person: number;
  brick: number;
  files: number;
  audio: number;
}

const defaults = { person: 20 * MB, brick: 10 * MB, files: GROUP, audio: AUDIO_MESSAGE_MAX_FILE_SIZE };

function numberAt(value: unknown, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > max) return fallback;
  return value;
}

export function uploadLimits(raw: unknown, previous: UploadLimits = defaults): UploadLimits {
  const values = (raw as { values?: Record<string, unknown> } | undefined)?.values;
  return {
    person: numberAt(values?.personFileMb, SERVICE_MB, Math.min(previous.person, defaults.person) / MB) * MB,
    brick: Math.min(numberAt(values?.brickFileMb, SERVICE_MB, Math.min(previous.brick, defaults.brick) / MB), BRICK_READ_MB) * MB,
    files: numberAt(values?.filesPerSend, GROUP, Math.min(previous.files, GROUP)),
    audio: numberAt(values?.broadcastAudioMb, AUDIO_MESSAGE_MAX_FILE_SIZE / MB, previous.audio / MB) * MB,
  };
}

const FRESH_MS = 10_000; // How long a read of Orbit's limits is used without asking again

let refreshing: Promise<void> | undefined;
let current = defaults;
let readAt = -Infinity;

async function read(): Promise<void> {
  readAt = Date.now(); // Set first: a slow or failing Orbit is asked again after FRESH_MS, not on every upload
  if (!ADMIN_API_URL) return;
  try {
    const response = await fetch(new URL("/api/file-limits", ADMIN_API_URL), {
      cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(ORBIT_WAIT_MS),
    });
    if (response.ok) {
      const snapshot: unknown = await response.json();
      if (snapshot && typeof snapshot === "object" && "values" in snapshot && snapshot.values) {
        current = uploadLimits(snapshot, current);
        return;
      }
    }
  } catch {
    // Report only a fixed code. Never log a URL, file or service error.
  }
  console.warn("CHAT_FILE_LIMITS_UNAVAILABLE");
  current = uploadLimits(undefined, current);
}

/**
 * The limits an upload is checked against, never waiting on Orbit: the last value read (the built-in defaults until the first read
 * lands, and again when Orbit cannot be reached), refreshed in the background once it is older than FRESH_MS. A limit the owner
 * changes in Orbit is in force here within that time.
 */
export function chatFileLimits(): Promise<UploadLimits> {
  if (Date.now() - readAt >= FRESH_MS && !refreshing) {
    refreshing = read().catch(() => undefined).finally(() => { refreshing = undefined; });
  }
  return Promise.resolve(current);
}

/** For tests: resolves when the read that is under way, if any, has landed. */
export function limitsSettled(): Promise<void> {
  return refreshing ?? Promise.resolve();
}

/** For tests: make what was read look this much older. */
export function ageChatFileLimits(ms: number): void {
  readAt -= ms;
}

/** For tests: forget what was read, so the next upload starts from the defaults and asks Orbit again. */
export async function resetChatFileLimits(): Promise<void> {
  await refreshing;
  current = defaults;
  readAt = -Infinity;
}

/**
 * Server-to-server uploads keep their deployment limit, except that a Brick's own limit set higher by the
 * owner is honoured: the bot server sends a person's attachment on through here.
 */
export function serviceFileLimits(owner: UploadLimits): UploadLimits {
  const env = Number(UPLOAD_MAX_FILESIZE);
  const max = owner.brick > defaults.brick ? Math.max(env, owner.brick) : env;
  return { person: max, brick: max, files: GROUP, audio: AUDIO_MESSAGE_MAX_FILE_SIZE };
}
