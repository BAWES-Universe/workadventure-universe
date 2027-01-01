import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import Card from "../BrickTellCard.svelte";

const actions = vi.hoisted(() => ({
    writeBackToTeam: vi.fn<() => Promise<boolean>>(),
    askForMoreUsage: vi.fn<() => Promise<unknown>>(),
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: actions }));

const id = "0b7c1d2e-1111-4222-8333-944455556666";
const card = { title: "", line: "", buttons: [{ label: "Write back", href: `#reply=${id}` }] };

describe("Write back under the team's answer", () => {
    let target: HTMLElement;
    let shown: Card | undefined;
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        target = document.createElement("div");
        document.body.appendChild(target);
        shown = new Card({ target, props: { card } });
    });
    afterEach(() => {
        shown?.$destroy();
        target.remove();
    });

    const button = (label: string) =>
        [...target.querySelectorAll("button")].find((one) => one.textContent?.trim() === label) as HTMLButtonElement;

    async function type(text: string) {
        button("Write back").click();
        await tick();
        const box = target.querySelector("textarea") as HTMLTextAreaElement;
        box.value = text;
        box.dispatchEvent(new Event("input"));
        await tick();
        button("Send").click();
    }

    it("opens a box instead of going anywhere, sends what was typed and says so", async () => {
        expect(target.querySelector("a")).toBeNull();
        actions.writeBackToTeam.mockResolvedValueOnce(true);
        await type("  Still not working  ");
        await vi.waitFor(() => expect(target.textContent).toContain("✓ Sent to the team"));
        expect(actions.writeBackToTeam).toHaveBeenCalledWith(id, "Still not working");
        expect(target.querySelector("textarea")).toBeNull();
    });

    it("keeps what was typed when it didn't arrive", async () => {
        actions.writeBackToTeam.mockRejectedValueOnce(Object.assign(new Error("no"), { status: 429 }));
        await type("Hello");
        await vi.waitFor(() => expect(target.textContent).toContain("Try again tomorrow."));
        expect((target.querySelector("textarea") as HTMLTextAreaElement).value).toBe("Hello");
    });

    it("keeps the box and Cancel still while it sends, so nothing typed is thrown away", async () => {
        let fail: (error: unknown) => void = () => undefined;
        actions.writeBackToTeam.mockImplementationOnce(
            () =>
                new Promise<boolean>((_, reject) => {
                    fail = reject;
                })
        );
        await type("Hello");
        await tick();
        const box = target.querySelector("textarea") as HTMLTextAreaElement;
        expect(box.disabled).toBe(true);
        expect(button("Cancel").disabled).toBe(true);
        fail(new Error("offline"));
        await vi.waitFor(() => expect(box.disabled).toBe(false));
        expect(button("Cancel").disabled).toBe(false);
        expect(box.value).toBe("Hello");
    });

    it("asks for more with one tap, and says when there is nothing to ask for yet", async () => {
        const ended = {
            title: "",
            line: "",
            buttons: [
                { label: "See usage", href: "#usage" },
                { label: "Ask for more", href: "#ask-more=computer" },
            ],
        };
        shown?.$destroy();
        shown = new Card({ target, props: { card: ended } });
        actions.askForMoreUsage.mockResolvedValueOnce({ asked: true });
        button("Ask for more").click();
        await vi.waitFor(() => expect(target.textContent).toContain("✓ Asked"));
        expect(actions.askForMoreUsage).toHaveBeenCalledWith("computer");
        expect(target.querySelector("a")?.getAttribute("href")).toBe("#usage");
        shown.$destroy();
        shown = new Card({ target, props: { card: ended } });
        actions.askForMoreUsage.mockRejectedValueOnce(Object.assign(new Error("no"), { status: 409 }));
        button("Ask for more").click();
        await vi.waitFor(() => expect(target.textContent).toContain("nothing to ask for yet"));
    });
});
