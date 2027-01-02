/**
 * The Listen button on a Brick's reply to a voice note: it never plays by itself, asks the bot server once for a reply's
 * audio however often it is tapped, and says so when nothing can be played.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable } from "svelte/store";

const { listenToReply } = vi.hoisted(() => ({ listenToReply: vi.fn() }));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: { listenToReply } }));
vi.mock("../../../../i18n/i18n-svelte", async () => {
    const { default: say } = await import("../../../../i18n/en-US/say");
    const walk = (path: string[]): unknown =>
        new Proxy(() => undefined, {
            get: (_target, key: string) => walk([...path, key]),
            apply: () => path.reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], { say }) as string,
        });
    return { default: readable(walk([])), locale: readable("en-US") };
});

import { stopSample } from "../../../external-modules/bots/voicePlayer";
import { readListenable, type ListenableReply } from "../../Bots/ListenReply";
import ListenReply from "./ListenReply.svelte";

const where = { chatId: "@me:matrix.test", roomId: "!r:matrix.test", eventId: "$e" };
const content = { msgtype: "m.text", body: "Sure.", "universe.listen": { v: 1 } };

describe("which messages get the Listen button", () => {
    const sender = "@bot_b1:matrix.test";
    it("only a bot's marked words with an id the server knows", () => {
        const page = window as unknown as { env?: { MATRIX_DOMAIN?: string } };
        const before = page.env;
        page.env = { MATRIX_DOMAIN: "matrix.test" };
        expect(readListenable(sender, content, where)).toEqual({ botId: "b1", ...where });
        expect(readListenable("@sam:matrix.test", content, where)).toBeUndefined();
        // A look-alike on another server is a person
        expect(readListenable("@bot_b1:other.test", content, where)).toBeUndefined();
        expect(readListenable(sender, { msgtype: "m.text", body: "Sure." }, where)).toBeUndefined();
        expect(readListenable(sender, content, { ...where, eventId: "~local" })).toBeUndefined();
        page.env = before;
    });
});

describe("the Listen button", () => {
    let component: ListenReply | undefined;
    let target: HTMLElement;
    let played: string[];
    let paused: number;
    let n = 0;
    let reply: ListenableReply;
    const find = (id: string) => target.querySelector<HTMLButtonElement>(`[data-testid=${id}]`);
    const settle = async () => {
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 5);
        });
        await tick();
    };

    beforeEach(() => {
        played = [];
        paused = 0;
        listenToReply.mockReset();
        listenToReply.mockResolvedValue(new Blob(["RIFF"]));
        URL.createObjectURL = vi.fn(() => "blob:reply");
        URL.revokeObjectURL = vi.fn();
        vi.stubGlobal(
            "Audio",
            class {
                onended: (() => void) | null = null;
                onerror: (() => void) | null = null;
                constructor(readonly src: string) {}
                play() {
                    played.push(this.src);
                    return Promise.resolve();
                }
                pause() {
                    paused++;
                }
            }
        );
        // A reply of its own each time: what was fetched is kept for the visit
        reply = { botId: "b1", ...where, eventId: `$e${++n}` };
        target = document.createElement("div");
        document.body.appendChild(target);
        component = new ListenReply({ target, props: { reply } });
    });
    afterEach(() => {
        component?.$destroy();
        stopSample();
        document.body.innerHTML = "";
        vi.unstubAllGlobals();
    });

    it("never plays by itself", async () => {
        await settle();
        expect(listenToReply).not.toHaveBeenCalled();
        expect(played).toEqual([]);
        expect(find("listenReplyPlay")?.textContent?.trim()).toBe("Listen");
    });

    it("plays on a tap, turns into Speaking and Stop speaking, and plays again without asking again", async () => {
        find("listenReplyPlay")!.click();
        find("listenReplyPlay")!.click();
        await settle();
        expect(listenToReply).toHaveBeenCalledTimes(1);
        expect(listenToReply).toHaveBeenCalledWith("b1", {
            chatId: where.chatId,
            roomId: where.roomId,
            eventId: reply.eventId,
        });
        expect(played).toEqual(["blob:reply"]);
        expect(target.textContent).toContain("Speaking");

        find("listenReplyStop")!.click();
        await settle();
        expect(paused).toBe(1);
        find("listenReplyPlay")!.click();
        await settle();
        expect(played).toEqual(["blob:reply", "blob:reply"]);
        expect(listenToReply).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["used_up", "Your voice replies are used up for now. Keep chatting in text."],
        ["provider", "Couldn't play this reply. Tap Listen to try again."],
    ])("says why when nothing can be played (%s)", async (error, words) => {
        listenToReply.mockRejectedValue(Object.assign(new Error(error), { body: { error } }));
        find("listenReplyPlay")!.click();
        await settle();
        expect(find("listenReplyFailure")?.textContent?.trim()).toBe(words);
        expect(played).toEqual([]);
        expect(find("listenReplyPlay")?.disabled).toBe(false);
    });
});
