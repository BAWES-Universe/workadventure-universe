import { AUDIO_MESSAGE_MAX_FILE_SIZE } from "./AudioMessageValidator";
import { ADMIN_API_URL, UPLOAD_MAX_FILESIZE } from "../Enum/EnvironmentVariable";

const MB = 1024 * 1024;
const SERVICE_MB = 50; // Synapse homeserver.yaml.template max_upload_size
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
    brick: numberAt(values?.brickFileMb, SERVICE_MB, Math.min(previous.brick, defaults.brick) / MB) * MB,
    files: numberAt(values?.filesPerSend, GROUP, Math.min(previous.files, GROUP)),
    audio: numberAt(values?.broadcastAudioMb, AUDIO_MESSAGE_MAX_FILE_SIZE / MB, previous.audio / MB) * MB,
  };
}

let pending: Promise<UploadLimits> | undefined;
let current = defaults;

async function read(): Promise<UploadLimits> {
  if (!ADMIN_API_URL) return defaults;
  try {
    const response = await fetch(new URL("/api/file-limits", ADMIN_API_URL), {
      cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(ORBIT_WAIT_MS),
    });
    if (response.ok) {
      const snapshot: unknown = await response.json();
      if (snapshot && typeof snapshot === "object" && "values" in snapshot && snapshot.values) {
        current = uploadLimits(snapshot, current);
        return current;
      }
    }
  } catch {
    // Report only a fixed code. Never log a URL, file or service error.
  }
  console.warn("CHAT_FILE_LIMITS_UNAVAILABLE");
  return uploadLimits(undefined, current);
}

/** Concurrent requests share the read, but the next upload always sees a saved change. */
export function chatFileLimits(): Promise<UploadLimits> {
  return pending ??= read().finally(() => { pending = undefined; });
}

/** Existing server-to-server uploads keep their deployment limit. */
export function serviceFileLimits(): UploadLimits {
  const max = Number(UPLOAD_MAX_FILESIZE);
  return { person: max, brick: max, files: GROUP, audio: AUDIO_MESSAGE_MAX_FILE_SIZE };
}
