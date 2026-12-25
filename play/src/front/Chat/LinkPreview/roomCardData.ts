/**
 * What every room card on screen reads from Orbit: the room itself (asked once, kept a minute) and who is where now
 * (one request shared by all the cards, again every 15 seconds while the tab is shown).
 */
import { readable, type Readable } from "svelte/store";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { gameSceneStore } from "../../Stores/GameSceneStore";
import { parseRoomCardAnswer, type RoomCardAnswer } from "./RoomCard";

const ANSWER_KEPT_MS = 60_000;
const ANSWERS_KEPT = 100;
export const LIVE_EVERY_MS = 15_000;
/** After arriving in a room, Orbit hears of it a moment later. */
export const LIVE_AFTER_A_MOVE_MS = 3_000;

const answers = new Map<string, { at: number; answer: Promise<RoomCardAnswer | undefined> }>();

/** What Orbit says of the room at this path. Undefined when it doesn't answer; that is asked again next time. */
export function roomCardAnswer(path: string): Promise<RoomCardAnswer | undefined> {
    // Kept apart for a guest and a signed-in person: what they may see differs
    const key = `${botApiService.signedIn ? "in" : "guest"} ${botApiService.adminOrigin ?? ""}${path}`;
    const kept = answers.get(key);
    if (kept && Date.now() - kept.at < ANSWER_KEPT_MS) return kept.answer;

    const answer = botApiService.getRoomCard(path).then((value) => {
        const parsed = parseRoomCardAnswer(value);
        if (!parsed) answers.delete(key);
        return parsed;
    });
    answers.delete(key);
    answers.set(key, { at: Date.now(), answer });
    const oldest = answers.keys().next().value;
    if (answers.size > ANSWERS_KEPT && oldest !== undefined) answers.delete(oldest);
    return answer;
}

export function forgetRoomCardAnswers(): void {
    answers.clear();
}

/** Orbit's live view while a room card is on screen; undefined before the first answer and after a failed one. */
export const roomLiveViewStore: Readable<unknown> = readable<unknown>(undefined, (set) => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let latest = 0;

    const later = (ms: number) => {
        clearTimeout(timer);
        timer = setTimeout(ask, ms);
    };
    const ask = () => {
        clearTimeout(timer);
        const request = ++latest;
        // Nobody is looking, or a guest, whom Orbit doesn't tell who is where
        if (document.visibilityState === "hidden" || !botApiService.signedIn) {
            later(LIVE_EVERY_MS);
            return;
        }
        botApiService
            .getLiveView()
            .catch(() => undefined)
            .then((view) => {
                // A later request has gone out since, or the last card has left the screen
                if (stopped || request !== latest) return;
                set(view);
                later(LIVE_EVERY_MS);
            })
            .catch((error) => console.error(error));
    };
    const onVisibility = () => {
        if (document.visibilityState !== "hidden") ask();
    };

    let scene: unknown;
    let first = true;
    const unsubscribe = gameSceneStore.subscribe((current) => {
        if (!first && current && current !== scene) later(LIVE_AFTER_A_MOVE_MS);
        scene = current ?? scene;
        first = false;
    });
    document.addEventListener("visibilitychange", onVisibility);
    ask();

    return () => {
        stopped = true;
        clearTimeout(timer);
        unsubscribe();
        document.removeEventListener("visibilitychange", onVisibility);
        set(undefined);
    };
});
