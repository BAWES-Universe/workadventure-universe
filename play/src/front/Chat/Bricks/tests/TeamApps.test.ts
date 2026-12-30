// @vitest-environment jsdom
import { tick } from "svelte";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import TeamAppsPage from "../Team/TeamAppsPage.svelte";
import { readTeamCard } from "../Team/TeamCard";
import type { MyApp } from "../Apps/Apps";

vi.hoisted(() => {
    Object.assign(window, { env: { MATRIX_DOMAIN: "chat.test" } });
});
const api = vi.hoisted(() => ({ teamApps: vi.fn(), startAppSignIn: vi.fn(), finishGitHubSignIn: vi.fn() }));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: api }));
vi.mock("svelte", () => vi.importActual<Record<string, unknown>>("svelte/internal"));

const app = {
    id: "ig",
    key: "instagram",
    name: "Instagram",
    account: "@sunset",
    signedInBy: "Adam",
    mine: false,
    needsSignIn: false,
    post: "asksFirst",
    canPost: true,
};
const data = { botId: "social", holder: false, part: "runs", apps: [app], available: [{ key: "mail", name: "Mail" }] };
const url = "https://app.test/signin";
const removed = vi.fn();
let popup: { closed: boolean; location: { href: string }; close: ReturnType<typeof vi.fn> };
let page: TeamAppsPage;
const settle = async () => {
    await new Promise<void>((done) => {
        setTimeout(done, 0);
    });
    await tick();
};
const button = (text: string) =>
    Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === text);
const show = async (ownApps?: MyApp[]) => {
    page = new TeamAppsPage({
        target: document.body,
        props: { brickId: "social", name: "Social Brick", ownApps, onRemoved: removed, onBack: vi.fn() },
    });
    await settle();
};
beforeEach(() => {
    vi.clearAllMocks();
    loadLocale("en-US");
    setLocale("en-US");
    api.teamApps.mockResolvedValue(data);
    popup = { closed: false, location: { href: "" }, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
});
afterEach(() => {
    page?.$destroy();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
});
describe("team sign-ins", () => {
    it("opens Apps from a guide, without following any link in Matrix", () => {
        const card = { botId: "social", kind: "open", page: "apps" };
        const content = { msgtype: "m.text", "universe.team": { ...card, url, confirmed: true } };
        expect(readTeamCard("@bot_social:chat.test", content)).toEqual(card);
        expect(readTeamCard("@someone:chat.test", content)).toBeUndefined();
    });
    it("a runner sees the warning before creating a fresh sign-in and reloads on focus", async () => {
        api.teamApps.mockResolvedValueOnce({ ...data, apps: [] }).mockResolvedValueOnce({ ...data, url });
        await show();
        button("+ Add an App for the team")?.click();
        await tick();
        button("Mail")?.click();
        await tick();
        expect(document.body.textContent).toContain("Sign in with a team account, not your personal one.");
        expect(api.teamApps).toHaveBeenCalledTimes(1);
        expect(window.open).not.toHaveBeenCalled();
        button("Sign in")?.click();
        button("Sign in")?.click();
        await settle();
        expect(api.teamApps).toHaveBeenCalledTimes(2);
        expect(api.teamApps).toHaveBeenLastCalledWith("social", {
            action: "connect",
            key: "mail",
            confirmed: true,
            returnUrl: window.location.origin + window.location.pathname,
        });
        expect(popup.location.href).toBe(url);
        expect(api.startAppSignIn).not.toHaveBeenCalled();
        window.dispatchEvent(
            new MessageEvent("message", {
                origin: window.location.origin,
                source: popup as unknown as Window,
                data: { type: "oauth-github", state: "a", code: "b" },
            })
        );
        expect(api.finishGitHubSignIn).not.toHaveBeenCalled();
        api.teamApps.mockResolvedValue({
            ...data,
            available: [],
            apps: [{ ...app, id: "m", key: "mail", name: "Mail", mine: true, canPost: false }],
        });
        window.dispatchEvent(new Event("focus"));
        await settle();
        expect(document.body.textContent).toContain("you signed in");
        expect(popup.close).toHaveBeenCalled();
        expect(button("Right away")).toBeUndefined();
    });
    it("reconnects the exact slot in Arabic and loses the open tab on removal", async () => {
        loadLocale("ar-SA");
        setLocale("ar-SA");
        api.teamApps
            .mockResolvedValueOnce({ ...data, apps: [{ ...app, needsSignIn: true }] })
            .mockResolvedValueOnce({ ...data, url })
            .mockRejectedValue({ status: 403 });
        await show();
        expect(document.body.textContent).toContain("التطبيقات");
        expect(document.body.textContent).toContain("انتهى تسجيل الدخول");
        expect(document.body.textContent).toContain("سجّل الدخول بحساب الفريق");
        expect(button("يسأل أولًا")?.getAttribute("aria-pressed")).toBe("true");
        button("تسجيل الدخول")?.click();
        await settle();
        expect(api.teamApps).toHaveBeenLastCalledWith(
            "social",
            expect.objectContaining({ id: "ig", key: "instagram", action: "connect", confirmed: true })
        );
        window.dispatchEvent(new Event("focus"));
        await settle();
        expect(removed).toHaveBeenCalled();
        expect(document.body.textContent).not.toContain("Instagram");
        expect(popup.close).toHaveBeenCalled();
    });
    it("only shows the viewer's own active Apps of this Brick in the private section", async () => {
        api.teamApps.mockResolvedValue({
            ...data,
            part: "uses",
            apps: [{ ...app, personal: [{ name: "Adam's Gmail" }] }],
        });
        const personal = (name: string, botId: string) =>
            ({ id: name, name, connected: true, bricks: [{ botId, enabled: true }] } as MyApp);
        await show([personal("Calendar", "social"), personal("Other Brick", "other")]);
        expect(document.body.textContent).toContain("Only for you");
        expect(document.body.textContent).toContain("Calendar");
        expect(document.body.textContent).not.toContain("Other Brick");
        expect(document.body.textContent).not.toContain("Adam's Gmail");
        expect(button("Right away")).toBeUndefined();
        expect(button("+ Add an App for the team")).toBeUndefined();
        expect(button("Disconnect Instagram")).toBeUndefined();
    });
    it("updates Post for the named slot and waits for confirmation before disconnecting", async () => {
        await show();
        button("Off")?.click();
        await settle();
        expect(api.teamApps).toHaveBeenLastCalledWith("social", { action: "policy", id: "ig", post: "off" });
        button("Disconnect Instagram")?.click();
        await tick();
        expect(api.teamApps).toHaveBeenCalledTimes(2);
        expect(document.body.textContent).toContain("Disconnect Instagram?");
        button("Disconnect Instagram")?.click();
        await settle();
        expect(api.teamApps).toHaveBeenLastCalledWith("social", { action: "disconnect", id: "ig" });
    });
    it("never navigates on a mismatched return, even if a popup opened", async () => {
        api.teamApps
            .mockResolvedValueOnce({ ...data, apps: [{ ...app, needsSignIn: true }] })
            .mockResolvedValueOnce({ ...data, botId: "other", url });
        await show();
        button("Sign in")?.click();
        await settle();
        expect(popup.close).toHaveBeenCalled();
        expect(popup.location.href).toBe("");
        expect(api.startAppSignIn).not.toHaveBeenCalled();
    });
});
