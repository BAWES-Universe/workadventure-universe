// @vitest-environment jsdom
import { get } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import WarningToast from "../WarningToast.svelte";
import { warningMessageStore } from "../../../Stores/ErrorStore";

// The tests run Svelte's server build; the card needs the browser one.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));

vi.mock("../../../../i18n/i18n-svelte", async () => (await import("../../Woka/tests/i18nStub")).i18nStub);

describe("the warning card", () => {
    let component: WarningToast | undefined;
    afterEach(() => {
        component?.$destroy();
        component = undefined;
        for (const warning of get(warningMessageStore)) warningMessageStore.close(warning.id);
        document.body.innerHTML = "";
    });

    function mount() {
        const target = document.createElement("div");
        document.body.append(target);
        component = new WarningToast({ target });
    }

    const part = (name: string) => document.querySelector<HTMLElement>(`[data-testid="${name}"]`);

    it("shows one warning with how many more wait, and the X moves on to the next", async () => {
        warningMessageStore.addWarningMessage("camera off", { stays: true });
        mount();
        warningMessageStore.addWarningMessage("change not saved", { stays: true });
        warningMessageStore.addWarningMessage("voice note not sent", { stays: true });
        await tick();

        expect(document.querySelectorAll('[data-testid="warning-toast"]')).toHaveLength(1);
        expect(part("warning-toast-message")?.textContent).toBe("voice note not sent");
        expect(part("warning-toast-count")?.textContent).toBe("+2");

        part("warning-toast-close")?.click();
        await tick();
        expect(part("warning-toast-message")?.textContent).toBe("change not saved");
        expect(part("warning-toast-count")?.textContent).toBe("+1");

        part("warning-toast-close")?.click();
        await tick();
        expect(part("warning-toast-message")?.textContent).toBe("camera off");
        expect(part("warning-toast-count")).toBeNull();
    });
});
