import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import AddAppSheet from "../AddAppSheet.svelte";
import { checkApp } from "../CheckApp";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
// The tests run Svelte's server build, where onMount does nothing.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../CheckApp", () => ({ checkApp: vi.fn() }));
vi.mock("../../../../Stores/MobileLayoutStore", async () => {
    const store = await import("svelte/store");
    return { mobileLayoutStore: store.writable(true) };
});

describe("review a custom App in Orbit", () => {
    let sheet: AddAppSheet;
    const done = vi.fn();
    const find = (id: string) => document.querySelector<HTMLElement>('[data-testid="' + id + '"]')!;
    const paste = async (value: string) => {
        const input = find("addAppLink") as HTMLInputElement;
        input.value = value;
        input.dispatchEvent(new InputEvent("input", { inputType: "insertFromPaste", bubbles: true }));
        await tick();
    };
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        sheet = new AddAppSheet({ target: document.body, props: { onDone: done, onClose: vi.fn() } });
    });
    afterEach(() => sheet.$destroy());

    it("does nothing on paste, shows the full address and fee and asks Orbit only after a tap", async () => {
        vi.mocked(checkApp).mockResolvedValue({ status: "connected", appId: "confirmed" });
        const address = "https://calendar.example/mcp";
        await paste(address);
        expect(checkApp).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain(address);
        expect(find("appPayer").textContent).toContain("No Universe connector fee");
        find("addAppReview").click();
        await tick();
        expect(checkApp).toHaveBeenCalledWith(
            { address, authType: "oauth", name: "calendar.example" },
            expect.any(AbortSignal)
        );
        expect(done).toHaveBeenCalledWith("confirmed");
    });

    it("says where to find the address and to add only trusted Apps, until one is typed", async () => {
        expect(find("addAppLinkHelp").textContent).toContain("Find it in the App's docs");
        expect(find("addAppWarning").textContent).toContain("Only add ones you trust");
        await paste("https://calendar.example/mcp");
        expect(find("addAppLinkHelp")).toBeNull();
        expect(find("addAppWarning")).toBeNull();
    });

    it.each([
        "https://person@host.example",
        "https://host.example/mcp?key=a",
        "http://host.example",
        "https://localhost",
    ])("never forwards %s", async (address) => {
        await paste(address);
        find("addAppReview").click();
        expect(checkApp).not.toHaveBeenCalled();
    });

    it.each(["api-key", "none", "bearer"])("sends only the sign-in choice for %s, never a key", async (authType) => {
        vi.mocked(checkApp).mockResolvedValue({ status: "stopped" });
        const address = "https://app.example/mcp";
        await paste(address);
        const select = find("addAppAuth") as HTMLSelectElement;
        select.value = authType;
        select.dispatchEvent(new Event("change"));
        await tick();
        expect(document.querySelector('input[type="password"]')).toBeNull();
        find("addAppReview").click();
        await tick();
        expect(checkApp).toHaveBeenCalledWith({ address, authType, name: "app.example" }, expect.any(AbortSignal));
        expect(done).not.toHaveBeenCalled();
    });

    it("blocks a second tap and cancels unfinished review on close", async () => {
        // A review that never answers
        vi.mocked(checkApp).mockReturnValue(new Promise<never>(Boolean));
        await paste("https://app.example/mcp");
        find("addAppReview").click();
        find("addAppReview").click();
        expect(checkApp).toHaveBeenCalledOnce();
        const signal = vi.mocked(checkApp).mock.calls[0][1];
        sheet.$destroy();
        expect(signal?.aborted).toBe(true);
    });
});
