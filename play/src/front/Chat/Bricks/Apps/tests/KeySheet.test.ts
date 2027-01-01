import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

const api = vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
    return { getKeyForm: vi.fn(), submitKey: vi.fn() };
});

// The tests run Svelte's server build, where onMount does nothing; the sheet reads its form on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({ botApiService: api }));
vi.mock("../AppsStore", () => ({ loadMyApps: vi.fn(() => Promise.resolve(undefined)) }));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import KeySheet from "../KeySheet.svelte";

const form = {
    id: "form-1",
    mode: "custom",
    name: "ShipLink",
    short: "ShipLink",
    host: "api.shiplink.com",
    tapCheck: {
        method: "GET",
        url: "https://api.shiplink.com/v1/parcels/check",
        keyIn: { in: "header", name: "X-Api-Key" },
        headers: [{ name: "x-api-key", value: "‹your key›" }],
        body: null,
    },
    triesLeft: 5,
};

const find = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const settle = async () => {
    await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });
    await tick();
};

describe("the mounted key form", () => {
    let view: KeySheet | undefined;
    afterEach(() => {
        view?.$destroy();
        view = undefined;
        document.body.innerHTML = "";
        api.submitKey.mockReset();
    });

    // The three ways a person dismisses the sheet
    const dismiss = async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        document.querySelector<HTMLElement>(".sh-scrim")?.click();
        find("keySheetCancel")?.click();
        await tick();
    };

    const sendBy = async (button: "keySheetSave" | "keySheetCheck") => {
        loadLocale("en-US");
        setLocale("en-US");
        api.getKeyForm.mockResolvedValue({ form });
        let answer: (saved: { name: string }) => void = () => {};
        api.submitKey.mockReturnValue(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        const onClose = vi.fn();
        view = new KeySheet({ target: document.body, props: { formId: "form-1", onClose } });
        await settle();
        const input = find("keySheetInput") as HTMLInputElement;
        input.value = "sk_example";
        input.dispatchEvent(new Event("input"));
        await tick();
        find(button)?.click();
        await tick();
        expect(api.submitKey).toHaveBeenCalledTimes(1);
        return { onClose, answer: () => answer({ name: "ShipLink" }) };
    };

    it("stays open while a check is out, and closes again once it has answered", async () => {
        const { onClose, answer } = await sendBy("keySheetCheck");
        await dismiss();
        expect(onClose).not.toHaveBeenCalled();
        answer();
        await settle();
        expect(find("keySheetDone")).not.toBeNull();
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("can still be closed while a key is saved without a check", async () => {
        const { onClose } = await sendBy("keySheetSave");
        await dismiss();
        expect(onClose).toHaveBeenCalledTimes(3);
    });

    it("asks again about a key that was changed after the test/real question", async () => {
        loadLocale("en-US");
        setLocale("en-US");
        api.getKeyForm.mockResolvedValue({ form: { ...form, replacing: { keyLast4: "ab12", mode: "test" } } });
        api.submitKey.mockRejectedValueOnce({ code: "mode_change" }).mockResolvedValue({ name: "ShipLink" });
        view = new KeySheet({ target: document.body, props: { formId: "form-1", onClose: vi.fn() } });
        await settle();
        const type = async (value: string) => {
            const input = find("keySheetInput") as HTMLInputElement;
            input.value = value;
            input.dispatchEvent(new Event("input"));
            await tick();
        };
        await type("sk_live_first");
        find("keySheetCheck")?.click();
        await settle();
        expect(find("keySheetSwitch")).not.toBeNull();
        await type("sk_live_second");
        expect(find("keySheetSwitch")).toBeNull();
        expect(find("keySheetModeChange")).toBeNull();
        expect(api.submitKey).toHaveBeenCalledTimes(1);
        // The new key goes out only by a button chosen for it, with no yes carried over
        find("keySheetSave")?.click();
        await settle();
        expect(api.submitKey).toHaveBeenLastCalledWith("form-1", "sk_live_second", false, false);
    });
});
