import { get, writable } from "svelte/store";
import { botApiService } from "../../../external-modules/bots/services/BotApiService";
import { readLessons, type Lessons } from "./BrickLesson";

/**
 * A Brick's lessons as Orbit last said, shared by its page and its chat, so Forget or Learn in one shows in the other. Only its owner
 * gets an answer.
 */
export const brickLessons = writable(new Map<string, Lessons | "failed">());

function keep(botId: string, value: Lessons | "failed") {
    brickLessons.update((all) => new Map(all).set(botId, value));
}

export async function loadLessons(botId: string): Promise<void> {
    try {
        keep(botId, readLessons(await botApiService.brickLessons(botId)) ?? "failed");
    } catch (error) {
        console.warn("Could not read a Brick's lessons", error);
        if (!get(brickLessons).has(botId)) keep(botId, "failed");
    }
}

/** Learn, Forget or the by-itself setting. False when it did not happen: the caller says so. */
export async function changeLessons(
    botId: string,
    change: { action: "learn" | "forget"; lessonId: string } | { action: "by"; by: Lessons["by"] }
): Promise<boolean> {
    try {
        const answer = readLessons(await botApiService.changeBrickLessons(botId, change));
        if (!answer) return false;
        keep(botId, answer);
        // What it is told changed: the bot server reads it again now
        if (change.action === "forget") void botApiService.tellBrickChanged(botId);
        return true;
    } catch (error) {
        console.warn("Could not change a Brick's lessons", error);
        return false;
    }
}
