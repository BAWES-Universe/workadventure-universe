/* eslint-disable no-await-in-loop -- each tick has to finish before the next one starts */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    // The game reads its settings from window.env when it is loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
import { tick } from "svelte";

// The tests run Svelte's server build, where onMount does nothing; the readers need the browser one.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../../../i18n/i18n-svelte", async () => (await import("../../../Woka/tests/i18nStub")).i18nStub);
vi.mock("../../../../Administration/AnalyticsClient", () => ({
    analyticsClient: new Proxy({}, { get: () => () => {} }),
}));

import { FileViewerCoWebsite } from "../../../../WebRtc/CoWebsite/FileViewerCoWebsite";
import { PAGE_SANDBOX } from "../../../../FileViewer/htmlPage";
import FileViewerCowebsiteComponent from "../../FileViewerCowebsiteComponent.svelte";

describe("an HTML file in the file viewer", () => {
    let component: FileViewerCowebsiteComponent | undefined;
    let target: HTMLDivElement;

    const flush = async () => {
        for (let i = 0; i < 8; i++) await tick();
    };

    beforeEach(() => {
        target = document.createElement("div");
        document.body.append(target);
    });

    afterEach(() => {
        component?.$destroy();
        component = undefined;
        target.remove();
    });

    async function show(name: string, text: string) {
        const viewer = new FileViewerCoWebsite({
            key: `chat:blob:http://play/${name}`,
            name,
            load: () => Promise.resolve(new TextEncoder().encode(text).buffer),
            download: () => Promise.resolve(),
        });
        component = new FileViewerCowebsiteComponent({
            target,
            props: { actualCowebsite: viewer, visible: true, parked: false },
        });
        await flush();
    }

    const page = () => target.querySelector<HTMLIFrameElement>('[data-testid="fileViewerPage"]');
    const code = () => target.querySelector('[data-testid="fileViewerText"]');
    const codeButton = () => target.querySelector<HTMLButtonElement>('[data-testid="fileViewerCode"]');

    it("runs as a page in a locked frame, with its code one tap away and back", async () => {
        await show("rave.html", "<h1>Run the grid</h1>");
        expect(page()?.getAttribute("sandbox")).toBe(PAGE_SANDBOX);
        expect(page()?.getAttribute("srcdoc")).toContain("Run the grid");
        expect(code()).toBeNull();

        codeButton()?.click();
        await flush();
        expect(page()).toBeNull();
        expect(code()?.textContent).toContain("Run the grid");

        codeButton()?.click();
        await flush();
        expect(page()).not.toBeNull();
    });

    it("leaves other code as code, with no page and no button", async () => {
        await show("welcome.ts", "export const a = 1;");
        expect(page()).toBeNull();
        expect(codeButton()).toBeNull();
        expect(code()).not.toBeNull();
    });
});
