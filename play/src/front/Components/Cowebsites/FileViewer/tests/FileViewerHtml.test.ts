import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
// The readers use the browser's onMount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../../../i18n/i18n-svelte", async () => (await import("../../../Woka/tests/i18nStub")).i18nStub);
vi.mock("../../../../Administration/AnalyticsClient", () => ({
    analyticsClient: new Proxy({}, { get: () => () => {} }),
}));

import { FileViewerCoWebsite } from "../../../../WebRtc/CoWebsite/FileViewerCoWebsite";
import FileViewerCowebsiteComponent from "../../FileViewerCowebsiteComponent.svelte";

describe("a shared HTML file", () => {
    let component: FileViewerCowebsiteComponent;
    const target = document.createElement("div");
    const download = vi.fn();

    async function open(name: string, content: string, source = "chat") {
        document.body.append(target);
        const actualCowebsite = new FileViewerCoWebsite({
            key: source + ":attachment",
            name,
            load: async () => new TextEncoder().encode(content).buffer,
            download,
        });
        component = new FileViewerCowebsiteComponent({ target, props: { actualCowebsite, visible: true } });
        await tick();
        await tick();
        await tick();
    }

    afterEach(() => {
        component?.$destroy();
        target.remove();
        download.mockClear();
    });

    const button = (id: string) => target.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
    const frame = () => target.querySelector<HTMLIFrameElement>('[data-testid="htmlFrame"]');

    it.each([["demo.HTM", 16], ["demo.html", 1_400_000]] as const)(
        "offers Page and Code for %s and runs only after an explicit tap",
        async (name, size) => {
            const source = "<!doctype html>".padEnd(size) + "<p>End of document</p>";
            await open(name, source);
            expect(frame()).toBeNull();
            expect(button("htmlRun")).not.toBeNull();
            expect(button("htmlPage")?.getAttribute("aria-pressed")).toBe("true");
            button("htmlRun")?.click();
            await tick();
            expect(frame()?.getAttribute("sandbox")).toBe("allow-scripts");
            expect(frame()?.getAttribute("referrerpolicy")).toBe("no-referrer");
            const post = vi.spyOn(frame()!.contentWindow!, "postMessage");
            frame()?.dispatchEvent(new Event("load"));
            expect(post).toHaveBeenCalledWith(source, "*");
            frame()?.dispatchEvent(new Event("load"));
            expect(post).toHaveBeenCalledOnce();
            button("htmlCode")?.click();
            await tick();
            await tick();
            expect(frame()).toBeNull();
            expect(button("codeView")).not.toBeNull();
            expect(!!button("fileViewerLimit")).toBe(size > 1024 * 1024);
            expect(target.textContent?.includes("End of document")).toBe(size <= 1024 * 1024);
            button("htmlPage")?.click();
            await tick();
            expect(frame()).toBeNull();
            expect(button("htmlRun")).not.toBeNull();
        }
    );

    it.each([
        ["map", "demo.html"],
        ["chat", "demo.html.js"],
        ["chat", "demo.xml"],
    ])("keeps %s %s as inert code", async (source, name) => {
        await open(name, "<h1>inert</h1>", source);
        expect(button("htmlRun")).toBeNull();
        expect(button("codeView")).not.toBeNull();
        expect(frame()).toBeNull();
    });
});
