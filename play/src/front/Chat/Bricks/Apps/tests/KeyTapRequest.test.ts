import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({ botApiService: {} }));
vi.mock("../AppsStore", () => ({ loadMyApps: vi.fn(() => Promise.resolve(undefined)) }));

vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({ botApiService: {} }));
vi.mock("../AppsStore", () => ({ loadMyApps: vi.fn(() => Promise.resolve(undefined)) }));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import KeyTapRequest from "../KeyTapRequest.svelte";

const tap = {
    method: "GET",
    url: "https://api.shiplink.com/v1/parcels/check",
    keyIn: { in: "header" as const, name: "X-Api-Key" },
    headers: [
        { name: "accept", value: "application/json" },
        { name: "x-api-key", value: "‹your key›" },
    ],
    body: null as string | null,
};

describe("the request shown before a check", () => {
    let view: KeyTapRequest | undefined;
    afterEach(() => {
        view?.$destroy();
        view = undefined;
        document.body.innerHTML = "";
    });
    const show = async (props: Partial<{ tap: typeof tap }> = {}) => {
        loadLocale("en-US");
        setLocale("en-US");
        view = new KeyTapRequest({
            target: document.body,
            props: { tap, host: "api.shiplink.com", where: "the header", ...props },
        });
        await tick();
    };

    it("lists the request line and every header, one to a line", async () => {
        await show();
        const box = document.querySelector('[data-testid="keySheetTapRequest"]');
        expect(box?.textContent).toBe(
            "GET https://api.shiplink.com/v1/parcels/check\naccept: application/json\nx-api-key: ‹your key›"
        );
    });

    it("is read left to right in every language, the request and its content alike", async () => {
        await show({ tap: { ...tap, body: '{"id":"check"}' } });
        expect(document.querySelector('[data-testid="keySheetTapRequest"]')?.getAttribute("dir")).toBe("ltr");
        expect(document.querySelector('[data-testid="keySheetTapBody"]')?.getAttribute("dir")).toBe("ltr");
        expect(document.querySelector('[data-testid="keySheetTapBody"]')?.textContent).toBe('{"id":"check"}');
    });

    it("has no content box when the request has no content", async () => {
        await show();
        expect(document.querySelector('[data-testid="keySheetTapBody"]')).toBeNull();
    });

    it("is what the sheet shows, and Cancel waits for a check to end", () => {
        const sheet = readFileSync(resolve(process.cwd(), "src/front/Chat/Bricks/Apps/KeySheet.svelte"), "utf8");
        expect(sheet).toMatch(/<KeyTapRequest \{tap\} host=\{shownHost\} where=\{tapWhere\} \/>/);
        expect(sheet).toMatch(/disabled=\{cancelBlocked\(busy, checkingNow\)\} testId="keySheetCancel"/);
        expect(sheet).toMatch(/const send = singleFlight\(/);
        // Only the button that says so sends the check
        expect(sheet).toMatch(/testId="keySheetCheck" on:click=\{\(\) => void send\(false, true\)\}/);
        expect(sheet).toMatch(/testId="keySheetSave" on:click=\{\(\) => void send\(false\)\}/);
    });
});
