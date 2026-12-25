import { get, writable } from "svelte/store";
import { botApiService } from "../../../external-modules/bots/services/BotApiService";
import { problemOf, readSkills, type SkillProblem, type Skills } from "./BrickSkill";

/**
 * A Brick's skills as Orbit last said, shared by its page and its chat, so one saved in chat shows on the page. Only its owner gets
 * an answer.
 */
export const brickSkills = writable(new Map<string, Skills | "failed">());

function keep(botId: string, value: Skills | "failed") {
    brickSkills.update((all) => new Map(all).set(botId, value));
}

export async function loadSkills(botId: string): Promise<void> {
    try {
        keep(botId, readSkills(await botApiService.brickSkills(botId)) ?? "failed");
    } catch (error) {
        console.warn("Could not read a Brick's skills", error);
        if (!get(brickSkills).has(botId)) keep(botId, "failed");
    }
}

export type SkillChange =
    | { action: "add"; id: string }
    | { action: "cancel"; id: string }
    | { action: "on"; id: string; on: boolean }
    | { action: "remove"; id: string }
    | { action: "universe"; name: string; language: "en" | "ar" }
    | { action: "teach"; title: string; steps: string };

/** Adds, switches, removes or saves a skill. Undefined when it happened; else why not, when Orbit named it. */
export async function changeSkills(botId: string, change: SkillChange): Promise<SkillProblem | "failed" | undefined> {
    try {
        const answer = readSkills(await botApiService.changeBrickSkills(botId, change));
        if (!answer) return "failed";
        keep(botId, answer);
        // What it is told changed: the bot server reads it again now
        if (change.action !== "cancel") void botApiService.tellBrickChanged(botId);
        return undefined;
    } catch (error) {
        console.warn("Could not change a Brick's skills", error);
        return problemOf(error) ?? "failed";
    }
}

export type SkillSending =
    | { action: "look"; link: string }
    | { action: "zip"; data: string }
    | { action: "file"; text: string };

/** Sends a link or a file to be looked at. The draft's id, or why it was refused. */
export async function lookAtSkill(
    botId: string,
    what: SkillSending
): Promise<{ id: string } | { problem: SkillProblem | "failed" }> {
    try {
        const answer = (await botApiService.changeBrickSkills(botId, what)) as { id?: unknown } | null;
        if (typeof answer?.id !== "string" || !answer.id) return { problem: "failed" };
        // The bot server reads it now rather than at its next look
        void botApiService.tellBrickChanged(botId);
        return { id: answer.id };
    } catch (error) {
        console.warn("Could not look at a skill", error);
        return { problem: problemOf(error) ?? "failed" };
    }
}
