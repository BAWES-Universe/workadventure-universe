import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { readUsageRecovery, type UsageRecovery } from "../UsageRecovery";
import Recovery from "../UsageRecovery.svelte";

const actions = vi.hoisted(() => ({
    askForAppUsage: vi.fn<() => Promise<boolean>>(),
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: { askForAppUsage: actions.askForAppUsage, adminOrigin: "https://orbit.example" },
}));

const resumesAt = "2099-01-01T00:00:00Z";
const field = { product: "instant", resumesAt, botId: "wrong", url: "https://wrong.example" };
const sender = "@bot_brick:matrix.example";
const content = { msgtype: "m.text", "net.bawes.universe.alone": true, "universe.usage_recovery": field };

describe("Private usage recovery", () => {
    let target: HTMLElement;
    let card: Recovery | undefined;
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        card?.$destroy();
        card = undefined;
        target.remove();
        vi.restoreAllMocks();
    });

    function show(product: UsageRecovery["product"]) {
        card = new Recovery({ target, props: { notice: { product, resumesAt, botId: "brick" } } });
    }
    function button(label: string): HTMLButtonElement {
        const match = [...target.querySelectorAll("button")].find((one) => one.textContent?.trim() === label);
        if (!match) throw new Error("Button missing " + label);
        return match;
    }

    it("reads actions only from an initiated bot event and discards arbitrary addresses and identifiers", () => {
        expect(readUsageRecovery(sender, content)).toEqual({ product: "instant", resumesAt, botId: "brick" });
        expect(readUsageRecovery("@person:matrix.example", content)).toBeUndefined();
        expect(readUsageRecovery(sender, { ...content, msgtype: "m.notice" })).toBeUndefined();
        expect(readUsageRecovery(sender, { ...content, "net.bawes.universe.alone": false })).toBeUndefined();
        for (const invalid of [{ ...field, product: "other" }, { ...field, resumesAt: "soon" }, null]) {
            expect(readUsageRecovery(sender, { ...content, "universe.usage_recovery": invalid })).toBeUndefined();
        }
    });

    it("shows a notice's first paragraph as its title, and a single paragraph as plain words", async () => {
        const notice = { product: "apps" as const, resumesAt, botId: "brick" };
        card = new Recovery({
            target,
            props: { notice, line: "Your App use is used up\n\nYou can still chat with me." },
        });
        await tick();
        expect(target.querySelector("p.title")?.textContent).toBe("Your App use is used up");
        expect(target.textContent).toContain("You can still chat with me.");
        card.$destroy();
        card = new Recovery({ target, props: { notice, line: "Waiting for more usage." } });
        await tick();
        expect(target.querySelector("p.title")).toBeNull();
        expect(target.textContent).toContain("Waiting for more usage.");
    });

    it("sends once, disallows a second tap while pending, and confirms only after the owner request succeeds", async () => {
        let done!: (sent: boolean) => void;
        actions.askForAppUsage.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    done = resolve;
                })
        );
        show("instant");
        const ask = button("Ask for more");
        ask.click();
        ask.click();
        await tick();
        expect(ask.disabled).toBe(true);
        expect(actions.askForAppUsage).toHaveBeenCalledTimes(1);
        expect(actions.askForAppUsage).toHaveBeenCalledWith("instant", "brick");
        expect(target.textContent).not.toContain("Sent.");
        done(true);
        await tick();
        await tick();
        expect(target.textContent).toContain("Sent. I'll tell you here when you have more.");
        expect(target.textContent).not.toContain("Ask for more");
    });

    it.each(["offline", "unconfirmed"])("keeps the ask available if Orbit is %s", async (condition) => {
        if (condition === "offline") actions.askForAppUsage.mockRejectedValueOnce(new Error("offline"));
        else actions.askForAppUsage.mockResolvedValueOnce(false);
        show("apps");
        button("Ask for more").click();
        await tick();
        await tick();
        expect(target.textContent).toContain("Try again.");
        expect(actions.askForAppUsage).toHaveBeenCalledTimes(1);
        expect(button("Ask for more").disabled).toBe(false);
    });

    it.each(["apps", "instant"] as const)(
        "offers only the ask when %s runs out: no way of one's own is promised",
        (product) => {
            show(product);
            expect([...target.querySelectorAll("button")].map((one) => one.textContent?.trim())).toEqual([
                "Ask for more",
            ]);
            expect(target.textContent).not.toContain("never runs out");
        }
    );

    it("opens the private Orbit key form only from its guide", async () => {
        const open = vi.spyOn(window, "open").mockReturnValue(null);
        show("goals");
        button("Use your own AI key").click();
        await tick();
        expect(target.textContent).toContain(
            "Add your own AI key and your goals and tasks never wait for Universe usage."
        );
        expect(open).not.toHaveBeenCalled();
        button("Add my key").click();
        expect(open).toHaveBeenCalledWith("https://orbit.example/admin/you/ai-keys", "_blank", "noopener,noreferrer");
        expect(actions.askForAppUsage).not.toHaveBeenCalled();
    });
});
