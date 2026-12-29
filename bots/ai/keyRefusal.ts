/**
 * Why a Brick on a person's OWN AI key could not answer, in a short fixed list (key-refused message, 8 Dec 2026). Before this the person
 * read "Couldn't answer, send it again in a minute" whatever had gone wrong, though sending it again could not help when the model refused
 * the request every time, and the key still showed Working.
 *
 * The reason is picked by code from the HTTP status the provider answered with (or the lack of one). Nothing the provider or the model
 * wrote goes on a card or into a log: the words below are ours, and the provider's name is one from a fixed list (the key's own kind), never
 * text a person or a server typed. Routing is not touched here: nothing moves to Universe AI because of a refusal, the owner presses a button.
 */

import { NO_TOOLS_REFUSAL } from './replyProblem';

export const KEY_FAIL_REASONS = ['key_turned_down', 'request_blocked', 'out_of_credit', 'model_not_found', 'model_refused', 'model_no_tools', 'busy', 'cut_off'] as const;
export type KeyFailReason = (typeof KEY_FAIL_REASONS)[number];

/** Replies in a row the model must refuse before the owner is told (once). The same number Orbit uses for "Refusing requests". */
export const REFUSALS_BEFORE_NOTICE = 3;
/** A notice being sent holds its place this long: a chat that never answers does not keep the owner from ever being told. */
export const RESERVE_MS = 60_000;

/** The words refusalReason (replyProblem.ts) gives a provider's answer that says the conversation or a text is too long for the model */
export const TOO_LONG_REFUSAL = 'too long for the model';

/**
 * Whether the refusal's kinds are "too long" and nothing else. refusalReason writes the kinds first, joined with " + ", then "; fields: ...": a text that
 * is also "key rejected" or "blocked by the provider's policy", or one that only echoes the person's words, still counts as the model refusing.
 */
const onlyTooLong = (refusal: string | undefined): boolean => !!refusal && refusal.split(';')[0].trim() === TOO_LONG_REFUSAL;

/**
 * The reason a failed reply gets, from what the provider answered: 401 the key was turned down; 403 the request was blocked (a provider also answers
 * 403 to a message it will not take, or to what the key is not allowed to do, so this does not say the key is bad); 402 out of credit; 404 no such model for
 * this key; 408, 429, a 5xx or no answer at all (a dropped connection) busy; any other client error (a 400, 422...) the model refused the
 * request. A 413 (one conversation too long for the model) says none of these and gets no reason: the person keeps today's plain note. So does a
 * client error whose refusal says ONLY that the conversation is too long (an OpenAI-style 400 `context_length_exceeded`): a different model is not the way
 * out of a long input, so it must not count toward "the model refused" nor offer a model change. `refusal` is the fixed-words reason from refusalReason.
 */
export function failReasonOf(status: number | undefined, refusal?: string): KeyFailReason | undefined {
    // A Responses stream can carry a provider refusal inside HTTP 200 with no separate error status.
    const noTools = refusal?.split(';')[0] === NO_TOOLS_REFUSAL;
    if (status === undefined) return noTools ? 'model_no_tools' : 'busy';
    if (status === 401) return 'key_turned_down';
    if (status === 403) return 'request_blocked';
    if (status === 402) return 'out_of_credit';
    // Some routers use 404 for a missing tool-capable endpoint. Leave the HTTP status used for key health alone.
    if ((status === 400 || status === 404 || status === 422) && noTools) return 'model_no_tools';
    if (status === 404) return 'model_not_found';
    if (status === 408 || status === 429 || status >= 500) return 'busy';
    if (status === 413) return undefined;
    if (status >= 400 && status < 500) return onlyTooLong(refusal) ? undefined : 'model_refused';
    return undefined;
}

/** Whether a reason is the model refusing the request itself (the only one the owner is told about, once, after a run). */
export const isRefusal = (reason: KeyFailReason): boolean => reason === 'model_refused' || reason === 'model_no_tools';

/** Reasons the owner can fix with a button (a model or Universe AI); the other two are plain notes with no button. */
export const hasWayOut = (reason: KeyFailReason): boolean => reason === 'key_turned_down' || reason === 'request_blocked' || reason === 'out_of_credit' || reason === 'model_not_found' || isRefusal(reason);

/** The name people know a key's provider by, from the key's own kind. Anything not listed is "Your AI provider": never text from the key itself. */
const LABELS: Record<string, string> = {
    openai: 'OpenAI',
    claude: 'Claude',
    anthropic: 'Claude',
    deepseek: 'DeepSeek',
    openrouter: 'OpenRouter',
    gemini: 'Gemini',
    nim: 'NVIDIA NIM',
    lmstudio: 'LM Studio',
    ollama: 'Ollama',
    vllm: 'vLLM',
    qwen: 'Qwen',
    kimi: 'Kimi',
    glm: 'GLM',
    xai: 'xAI',
    mistral: 'Mistral',
    groq: 'Groq',
    together: 'Together AI',
    fireworks: 'Fireworks AI',
    deepinfra: 'DeepInfra',
    cerebras: 'Cerebras',
    huggingface: 'Hugging Face',
    vercel: 'Vercel AI Gateway',
};
export const UNKNOWN_PROVIDER = 'Your AI provider';

export function providerLabelOf(kind: unknown): string {
    return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(LABELS, kind) ? LABELS[kind] : UNKNOWN_PROVIDER;
}

const MODEL_MAX = 100;
/** The model the Brick replied with, for the card: short, one line, never a path or a link (a typed address can carry both). */
export function modelNameOf(model: unknown): string {
    if (typeof model !== 'string') return '';
    const clean = model.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    return /^[\w.\-:/@+ ]{1,100}$/.test(clean) && !clean.includes('://') ? clean.slice(0, MODEL_MAX) : '';
}

/** What a failed reply on an own key says about itself, from the bot server to the chat. */
export interface KeyFailure {
    reason: KeyFailReason;
    /** The provider's name from the fixed list above. */
    provider: string;
    /** The model the reply was asked of ("" when it is not one we may show). */
    model: string;
    /** The person who asked is the Brick's owner: only they see the card with the buttons. */
    askerIsOwner: boolean;
    /** Three or more refusals in a row on this key and the owner was not told yet: the owner is also told once, in the chat they are in. */
    noticeNow: boolean;
    /** The chat calls this once the notice really reached the owner: only then is the run counted as told (a send that failed stays eligible). */
    noticeSent?: () => void;
    /** The chat calls this when the notice did not go (the send failed or was suppressed, or the room is no longer the owner's alone): it stays owed. */
    noticeFailed?: () => void;
    /** The chat asks before each send of the notice (and renews the hold while it goes on): false when this failure no longer holds it, and the send must not start. */
    noticeHeld?: () => boolean;
}

/** One plain line for a reason, in the mock's words. `provider` is the key's own provider. */
export function reasonLine(reason: KeyFailReason, provider: string): string {
    switch (reason) {
        case 'key_turned_down':
            return 'Your key was turned down. Add it again, or use Universe AI.';
        case 'request_blocked':
            return `${provider === UNKNOWN_PROVIDER ? 'Your AI provider' : provider} blocked this request. If it keeps happening, check your key or pick another model.`;
        case 'out_of_credit':
            return `Your ${provider === UNKNOWN_PROVIDER ? 'AI provider' : provider} account is out of credit.`;
        case 'model_not_found':
            return `${provider === UNKNOWN_PROVIDER ? 'Your AI provider' : provider} doesn't have this model for your key. Pick another.`;
        case 'model_no_tools':
            return "This model can't use tools. Pick another model.";
        case 'model_refused':
            return "This model can't run a Brick yet. Pick another, or use Universe AI.";
        case 'busy':
            return `${provider === UNKNOWN_PROVIDER ? 'Your AI provider' : provider} is busy. Try again in a minute.`;
        case 'cut_off':
            return 'The reply was cut off. Send it again, or ask for a shorter answer.';
    }
}

/**
 * Replies in a row each key's model refused, in memory (a restart starts again: worst case the owner is told once more after three more).
 * Anything that is not a refusal and not a success leaves the run as it is; a reply that works clears it. Whether the owner was told is
 * kept apart from the count: a notice that did not reach the chat stays owed, and the next refusal asks for it again.
 */
export class RefusalRuns {
    private readonly runs = new Map<string, { id: number; count: number; told: boolean; reservedAt?: number; hold?: number }>();
    private nextId = 1;
    private nextHold = 1;

    /**
     * Notes how one reply on a key ended. True when the run is at its third refusal or beyond, the owner is not known to have been told, and no send of the
     * notice is already under way: the moment to tell them. Saying yes reserves the notice, so two chats of the owner refusing at once send one (the reservation
     * is let go when the send fails or is suppressed, and lapses on its own after `RESERVE_MS` should the chat never answer).
     */
    note(keyId: string, outcome: 'refused' | 'worked' | 'other', now = Date.now()): boolean {
        if (!keyId) return false;
        if (outcome === 'worked') {
            this.runs.delete(keyId);
            return false;
        }
        if (outcome === 'other') return false;
        const run = this.runs.get(keyId) ?? { id: this.nextId++, count: 0, told: false };
        run.count += 1;
        // Moved to the end so the oldest key is the one forgotten
        this.runs.delete(keyId);
        this.runs.set(keyId, run);
        if (this.runs.size > 500) this.runs.delete(this.runs.keys().next().value as string);
        if (run.count < REFUSALS_BEFORE_NOTICE || run.told) return false;
        if (run.reservedAt !== undefined && now - run.reservedAt < RESERVE_MS) return false;
        run.reservedAt = now;
        run.hold = this.nextHold++;
        return true;
    }

    /** Which run of this key is on now: an acknowledgement for a run that has since been replaced (a reply worked and refusals began again) is not for the new one. */
    runOf(keyId: string): number | undefined {
        return this.runs.get(keyId)?.id;
    }

    /** The hold the last `true` from `note` took on this key's notice: only the send that took it may let it go (a failure that was told no is not that send). */
    holdOf(keyId: string): number | undefined {
        return this.runs.get(keyId)?.hold;
    }

    /**
     * The send that holds the notice is still going: its hold is renewed, so it does not lapse under a slow chat and let a second send start. False when the
     * hold is no longer this send's (it lapsed and another took it, or the run was replaced): that send must not go on.
     */
    renew(keyId: string, runId: number | undefined, hold: number | undefined, now = Date.now()): boolean {
        const run = this.runs.get(keyId);
        if (!run || run.told || runId === undefined || hold === undefined || run.id !== runId || run.hold !== hold) return false;
        run.reservedAt = now;
        return true;
    }

    /** The notice reached the owner: no more are owed until a reply works and three more are refused. Ignored for a run that is no longer the key's. */
    told(keyId: string, runId?: number): void {
        const run = this.runs.get(keyId);
        if (run && (runId === undefined || run.id === runId)) run.told = true;
    }

    /** The notice did not go (the send failed, or the chat was no longer the owner's alone): it stays owed, and the next refusal asks for it again. Lets go of that hold alone: another send's is left. */
    release(keyId: string, runId?: number, hold?: number): void {
        const run = this.runs.get(keyId);
        if (!run || (runId !== undefined && run.id !== runId) || (hold !== undefined && run.hold !== hold)) return;
        run.reservedAt = undefined;
        run.hold = undefined;
    }
}
