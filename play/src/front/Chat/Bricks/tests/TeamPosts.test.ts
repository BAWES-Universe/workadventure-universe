// @vitest-environment jsdom
import { tick } from "svelte";
import { readable } from "svelte/store";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import type { ChatMessage } from "../../Connection/ChatConnection";
import { readTeamCard, forThisChat } from "../Team/TeamCard";
import { teamPosts } from "../Team/TeamPosts";
import TeamPostCard from "../Team/TeamPostCard.svelte";

vi.hoisted(() => {
    Object.assign(window, { env: { MATRIX_DOMAIN: "chat.test" } });
});
const api = vi.hoisted(() => ({ teamPosts: vi.fn() }));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: api }));
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));

const post = {
    id: "p",
    revision: 2,
    status: "pending",
    app: "Instagram",
    appId: "ig",
    account: "@sunset",
    text: "Thanks everyone!",
    by: "Omar",
    at: "2026-12-14T14:00:00Z",
    mine: false,
    scheduledAt: "2026-12-17T15:00:00Z",
    approvedBy: null,
    approvedAt: null,
};
const data = {
    botId: "social",
    part: "runs",
    holder: false,
    runners: ["Sara"],
    posts: [post],
    apps: [{ id: "ig", needsSignIn: false, post: "asksFirst" }],
};
const approved = { ...post, status: "approved", approvedBy: "Sara", approvedAt: "2026-12-14T14:12:00Z", revision: 3 };
const settle = async () => {
    await new Promise<void>((done) => {
        setTimeout(done, 0);
    });
    await tick();
};
let component: TeamPostCard;
const show = async (messages: ChatMessage[] = []) => {
    component = new TeamPostCard({
        target: document.body,
        props: { posts: teamPosts("social"), postId: "p", messages },
    });
    await settle();
};
const button = (text: string) =>
    Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === text);
const image = (id: string, url: string) =>
    ({ id, type: "image", content: readable({ url }), isDeleted: readable(false) } as unknown as ChatMessage);
beforeEach(() => {
    vi.clearAllMocks();
    loadLocale("en-US");
    setLocale("en-US");
    api.teamPosts.mockResolvedValue(data);
});
afterEach(() => {
    component?.$destroy();
    document.body.innerHTML = "";
});
describe("a team post in the shared timeline", () => {
    it("uses only a Brick's reference and never trusts approval, content or identity from Matrix", () => {
        const card = { botId: "social", kind: "post" as const, id: "p" };
        const content = { msgtype: "m.text", "universe.team": { ...card, text: "replaced", approvedBy: "other" } };
        expect(readTeamCard("@bot_social:chat.test", content)).toEqual(card);
        expect(readTeamCard("@omar:chat.test", content)).toBeUndefined();
        expect(forThisChat(card, "social", false, null)).toBe(false);
        expect(forThisChat(card, "other", true, null)).toBe(false);
    });
    it("shows the current words and account, never a yes for someone who only uses it", async () => {
        api.teamPosts.mockResolvedValue({ ...data, part: "uses", posts: [{ ...post, mine: true }] });
        await show();
        expect(document.body.textContent).toContain("@sunset");
        expect(document.body.textContent).toContain("Thanks everyone!");
        expect(button("Yes, post it")).toBeUndefined();
    });
    it("submits one revision once and shows the actual winner of two concurrent yeses", async () => {
        api.teamPosts
            .mockResolvedValueOnce(data)
            .mockRejectedValueOnce({ status: 409 })
            .mockResolvedValue({ ...data, posts: [approved] });
        await show();
        const yes = button("Yes, post it");
        yes?.click();
        yes?.click();
        await settle();
        expect(api.teamPosts.mock.calls.map(([, action]) => action)).toEqual([
            undefined,
            { action: "approve", id: "p", revision: 2 },
            undefined,
        ]);
        expect(document.body.textContent).toContain("Sara said yes,");
        expect(button("Yes, post it")).toBeUndefined();
        button("Stop this post")?.click();
        expect(api.teamPosts).toHaveBeenLastCalledWith("social", { action: "stop", id: "p", revision: 3 });
    });
    it("a changed post goes back to pending, with no new action before the next yes", async () => {
        api.teamPosts
            .mockResolvedValueOnce({ ...data, posts: [approved] })
            .mockResolvedValue({ ...data, posts: [{ ...post, text: "New exact words", revision: 4 }] });
        await show();
        button("Change")?.click();
        await settle();
        const box = document.querySelector("textarea");
        if (!box) throw new Error("No post editor");
        box.value = "New exact words";
        box.dispatchEvent(new Event("input"));
        await tick();
        button("Save")?.click();
        await settle();
        expect(api.teamPosts).toHaveBeenLastCalledWith("social", {
            action: "edit",
            id: "p",
            revision: 3,
            text: "New exact words",
        });
        expect(button("Yes, post it")).toBeTruthy();
        expect(document.body.textContent).toContain("New exact words");
    });
    it("requires the real image from this room before a yes, including in Arabic", async () => {
        loadLocale("ar-SA");
        setLocale("ar-SA");
        api.teamPosts.mockResolvedValue({ ...data, posts: [{ ...post, imageEventId: "$picture" }] });
        await show([image("$unrelated", "blob:https://play.test/wrong")]);
        expect(button("نعم، انشره")?.disabled).toBe(true);
        component.$set({ messages: [image("$picture", "https://elsewhere.test/pixel")] });
        await tick();
        expect(document.querySelector("img")).toBeNull();
        component.$set({ messages: [image("$picture", "blob:https://play.test/team")] });
        await tick();
        expect(document.querySelector("img")?.getAttribute("src")).toBe("blob:https://play.test/team");
        expect(button("نعم، انشره")?.disabled).toBe(false);
    });
    it("a paused plan needs a runner to take it over, and cannot be approved directly", async () => {
        api.teamPosts.mockResolvedValue({ ...data, posts: [{ ...post, status: "paused" }] });
        await show();
        expect(button("Yes, post it")).toBeUndefined();
        button("Take over this post")?.click();
        expect(api.teamPosts).toHaveBeenLastCalledWith("social", { action: "takeOver", id: "p", revision: 2 });
    });
});
