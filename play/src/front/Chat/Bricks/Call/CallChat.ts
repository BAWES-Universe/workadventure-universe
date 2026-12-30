import { derived, get, readable, type Readable, type Writable } from "svelte/store";
import type { SpaceInterface } from "../../../Space/SpaceInterface";
import { parseBotVoiceDraft } from "../../Bots/BotVoiceDraft";
import { parseBotVoiceStatus } from "../../Bots/VoiceMode";
import { isWaiting, type BotAsk } from "../../Bots/BotAsk";
import { stoppedIfStale, workKindOf, type BotSteps } from "../../Bots/BotSteps";
import type { BotFeeling } from "../../Bots/BotMood";
import type { ChatMessage } from "../../Connection/ChatConnection";
import type { botCallStore, CallRoom } from "./CallStore";

/** What this needs of the call's space. */
export type CallChatSpace = Pick<
    SpaceInterface,
    "observePrivateEvent" | "observePublicEvent" | "emitPrivateMessage" | "usersStore"
>;

export interface CallChatDeps {
    botId: string;
    space: CallChatSpace;
    room: CallRoom | undefined;
    store: Pick<typeof botCallStore, "subscribe" | "send">;
    stopSpeaking: Writable<(() => void) | undefined>;
    feeling: Writable<BotFeeling | undefined>;
    now(): number;
    /** How often a card's time running out is looked for. */
    tickMs?: number;
}

/** A voice that says it is paused for this long is gone: a reconnect or new settings pass through "paused" for a moment. */
export const VOICE_GONE_MS = 5000;

/** A card raised this long before the call began, by the chat server's clock, still counts as raised in it. */
const CLOCK_SLACK_MS = 60_000;

/** A steps line older than the call is followed only among this many of the bot's latest messages. */
const RECENT_MESSAGES = 10;

type Busy = Pick<ChatMessage, "date"> & { recent: boolean; steps: BotSteps | undefined; ask: BotAsk | undefined };

/**
 * The steps lines and cards of the bot's messages in the chat, as they change. Every message is watched, however many
 * came after it: any message holds both stores, mostly empty, so counting the latest few would let plain lines push out
 * a card still waiting or a job still running. Which steps lines still count is decided as the bar is drawn.
 */
function botMessages(messages: Readable<readonly ChatMessage[]>): Readable<Busy[]> {
    return derived(
        [messages],
        ([$messages], set: (value: Busy[]) => void) => {
            const theirs = $messages.filter((message) => !message.isMyMessage);
            const recent = new Set(theirs.slice(-RECENT_MESSAGES));
            const mine = theirs.filter((message) => message.steps || message.ask);
            if (mine.length === 0) {
                set([]);
                return;
            }
            return derived(
                mine.map((message) =>
                    derived(
                        [message.steps ?? readable(undefined), message.ask ?? readable(undefined)],
                        ([steps, ask]): Busy => ({ date: message.date, recent: recent.has(message), steps, ask })
                    )
                ),
                (all) => all.filter((busy) => busy.steps || busy.ask)
            ).subscribe(set);
        },
        [] as Busy[]
    );
}

/**
 * What a call carries besides its sound (game #2004). The call is the person's direct chat with the bot, out loud:
 *   - what the bot's voice hears them say goes into that chat as their message, marked as said in a call, and the bot
 *     server answers it there and out loud;
 *   - the bar says what the bot is busy with from that chat's steps line, and that it waits for an OK from its card;
 *   - Stop speaking stops the reply being said;
 *   - on hold the bot is told to stop listening and speaking, and to start again on Resume;
 *   - the call ends, with the bar's "unavailable" line, when the bot's voice stops (paused, refused, its replies used up),
 *     and when the chat is no longer the two of them alone, so nothing said is written where others read it.
 * Only this person's own bot is listened to. Answers with what stops it all.
 */
export function carryCall(deps: CallChatDeps): () => void {
    const { botId, space, room, store } = deps;
    const botUuid = `bot-${botId}`;
    const botSpaceUserId = (): string | undefined =>
        [...get(space.usersStore).values()].find((user) => user.uuid === botUuid)?.spaceUserId;
    const tell = (mode: "talk" | "off", stopSpeaking = ""): void => {
        const to = botSpaceUserId();
        if (!to) return;
        space.emitPrivateMessage({ $case: "voiceModeChoice", voiceModeChoice: { mode, listen: "", stopSpeaking } }, to);
    };

    let held = false;
    let over = false;
    // Stopped: the store may already hold the next call, which nothing of this one may end or write for
    let disposed = false;
    const unavailable = (): void => {
        if (disposed) return;
        over = true;
        store.send({ type: "end", by: "unavailable" });
    };

    // With no direct chat to write in, nothing said could be answered: the call ends before anything is heard. A turn later,
    // once whoever started this holds the way to stop it
    if (!room?.sendSpoken) {
        void Promise.resolve().then(unavailable);
    }

    const sent = new Set<string>();
    // One after the other, so the chat keeps the order they were said in
    let sending: Promise<unknown> = Promise.resolve();
    const drafts = space.observePrivateEvent("botVoiceDraft").subscribe((event) => {
        if (event.sender.uuid !== botUuid || event.botVoiceDraft.botId !== botId) return;
        const draft = parseBotVoiceDraft(event.botVoiceDraft, event.sender.name);
        // Words that did not come through whole are never sent for the person
        if (draft?.kind !== "final" || draft.text.trim() === "" || sent.has(draft.turnId)) return;
        sent.add(draft.turnId);
        sending = sending
            .then(async () => {
                if (over || disposed) return;
                // False: someone else is in the chat now, so the words were not sent. No chat to send to is the same
                if (!room?.sendSpoken || (await room.sendSpoken(draft.text, draft.turnId)) === false) unavailable();
            })
            .catch((error: unknown) => console.error("Could not send what was said in the call:", error));
    });

    let voice: string | undefined;
    let gone: ReturnType<typeof setTimeout> | undefined;
    const watchGone = (): void => {
        if (voice !== "paused") return;
        gone ??= setTimeout(() => {
            gone = undefined;
            // On hold nothing is heard or said anyway: looked at again on Resume
            if (!held) unavailable();
        }, VOICE_GONE_MS);
    };
    const statuses = space.observePrivateEvent("botVoiceStatus").subscribe((event) => {
        if (event.sender.uuid !== botUuid || event.botVoiceStatus.botId !== botId) return;
        const state = parseBotVoiceStatus(event.botVoiceStatus, event.sender.name)?.state;
        if (!state) return;
        const before = voice;
        voice = state;
        if (state === "paused") {
            watchGone();
            return;
        }
        clearTimeout(gone);
        gone = undefined;
        // The bot is told as it connects that this person talks and is talked to. Our saved Voice choice, which may be one
        // that takes no microphone or says nothing, is never sent in a call (VoiceBots): a call is both
        if (before === undefined || (before !== "connecting" && state === "connecting")) tell(held ? "off" : "talk");
    });

    let speaking: string | undefined;
    let moods = 0;
    const replies = space.observePublicEvent("spaceStreamMessage").subscribe((event) => {
        if (get(space.usersStore).get(event.sender)?.uuid !== botUuid) return;
        const stream = event.spaceStreamMessage;
        if (stream.speaking !== undefined) {
            if (stream.speaking) {
                speaking = stream.responseId;
                deps.stopSpeaking.set(() => {
                    if (!speaking) return;
                    tell("talk", speaking);
                    speaking = undefined;
                    deps.stopSpeaking.set(undefined);
                });
            } else if (speaking === stream.responseId) {
                speaking = undefined;
                deps.stopSpeaking.set(undefined);
            }
            return;
        }
        if (stream.isFinal && stream.mood) deps.feeling.set({ mood: stream.mood, moodSeq: ++moods });
    });

    let latest: Busy[] = [];
    let reported = "";
    let wasOn = false;
    const report = (): void => {
        const call = get(store as Readable<{ state: { phase: string; startedAt: number } } | undefined>);
        if (call?.state.phase !== "on") return;
        const now = deps.now();
        const inCall = (message: Busy): boolean =>
            !message.date || message.date.getTime() >= call.state.startedAt - CLOCK_SLACK_MS;
        const waiting = latest.some((message) => !!message.ask && isWaiting(message.ask, now) && inCall(message));
        const steps = latest
            // An old line whose last edit was lost must not hold a later call open
            .flatMap((message) =>
                message.steps && (message.recent || inCall(message))
                    ? [stoppedIfStale(message.steps, now).steps]
                    : []
            )
            .reverse()
            .find((line) => line.state === "working");
        const work = steps ? workKindOf(steps) : undefined;
        const key = JSON.stringify([waiting, work, steps?.line]);
        if (key === reported) return;
        reported = key;
        store.send({ type: "bot-working", work, line: steps?.line, now });
        store.send({ type: "bot-waiting", waiting, now });
    };
    const stopMessages = room
        ? botMessages(room.messages).subscribe((all) => {
              latest = all;
              report();
          })
        : undefined;
    const timer = setInterval(report, deps.tickMs ?? 5000);

    const stopCall = store.subscribe((call) => {
        const phase = call?.state.phase;
        if (phase === "hold" && !held) {
            held = true;
            tell("off");
        } else if (phase === "on" && held) {
            held = false;
            tell("talk");
            watchGone();
        }
        const on = phase === "on";
        const cameOn = on && !wasOn;
        wasOn = on;
        if (!cameOn) return;
        // What was said of the bot's work before the call was on (or was on hold) is not on the bar: say it again, once
        // this update of the store is over
        reported = "";
        void Promise.resolve().then(report);
    });

    return () => {
        disposed = true;
        drafts.unsubscribe();
        statuses.unsubscribe();
        clearTimeout(gone);
        replies.unsubscribe();
        stopMessages?.();
        stopCall();
        clearInterval(timer);
        speaking = undefined;
        deps.stopSpeaking.set(undefined);
        deps.feeling.set(undefined);
    };
}
