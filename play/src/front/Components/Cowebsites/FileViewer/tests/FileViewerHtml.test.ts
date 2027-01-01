import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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

import { isolateSharedPages, MAX_HTML_PAGE_BYTES } from "../../../../FileViewer/sharedHtml";
import { FileViewerCoWebsite } from "../../../../WebRtc/CoWebsite/FileViewerCoWebsite";
import FileViewerCowebsiteComponent from "../../FileViewerCowebsiteComponent.svelte";

describe("a shared HTML file", () => {
    beforeAll(() => window.addEventListener("message", isolateSharedPages, true));
    afterAll(() => window.removeEventListener("message", isolateSharedPages, true));

    let component: FileViewerCowebsiteComponent;
    const target = document.createElement("div");
    const download = vi.fn();

    async function open(name: string, content: string, source = "chat") {
        document.body.append(target);
        const actualCowebsite = new FileViewerCoWebsite({
            key: source + ":attachment",
            name,
            load: () => Promise.resolve(new TextEncoder().encode(content).buffer),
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

    it.each([
        ["demo.HTM", 16],
        ["demo.html", 1_400_000],
    ] as const)("offers Page and Code for %s and runs only after an explicit tap", async (name, size) => {
        const source = "<!doctype html>".padEnd(size) + "<p>End of document</p>";
        await open(name, source);
        expect(frame()).toBeNull();
        expect(button("htmlRun")).not.toBeNull();
        expect(button("htmlPage")?.getAttribute("aria-pressed")).toBe("true");
        button("htmlRun")?.click();
        await tick();
        expect(frame()?.getAttribute("sandbox")).toBe("allow-scripts");
        expect(frame()?.getAttribute("referrerpolicy")).toBe("no-referrer");
        const port = { postMessage: vi.fn(), close: vi.fn() };
        const request = (sender: Window | null, origin: string) => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    source: sender,
                    data: "shared-page-ready",
                    origin,
                    ports: [port as unknown as MessagePort],
                })
            );
        };
        request(window, "null");
        request(frame()!.contentWindow, "https://invalid.example");
        expect(port.postMessage).not.toHaveBeenCalled();
        request(frame()!.contentWindow, "null");
        // The page is sent whole, after its doctype and a guard that removes peer connections before any of its own code runs
        const sent = port.postMessage.mock.calls[0][0] as string;
        expect(sent.startsWith("<!doctype html>")).toBe(true);
        expect(sent.endsWith(source.slice("<!doctype html>".length))).toBe(true);
        expect(sent.slice("<!doctype html>".length, -source.slice("<!doctype html>".length).length)).toContain(
            "RTCPeerConnection"
        );
        request(frame()!.contentWindow, "null");
        expect(port.postMessage).toHaveBeenCalledOnce();
        expect(port.close).toHaveBeenCalledOnce();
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
    });

    it("never runs a partial page, but keeps Code and Download available over the page budget", async () => {
        await open("large.html", "x".repeat(MAX_HTML_PAGE_BYTES + 1));
        expect(button("htmlRun")).toBeNull();
        expect(button("htmlLimit")?.textContent).toContain("chat.fileViewer.htmlLimit");
        button("htmlCode")?.click();
        await tick();
        await tick();
        expect(button("codeView")).not.toBeNull();
        button("fileViewerDownload")?.click();
        expect(download).toHaveBeenCalledOnce();
    });

    it("destroys the frame on leaving the viewer and never resumes it without another tap", async () => {
        await open("sample.html", "<p>Sample</p>");
        button("htmlRun")?.click();
        await tick();
        expect(frame()).not.toBeNull();
        component.$set({ visible: false });
        await tick();
        expect(frame()).toBeNull();
        component.$set({ visible: true });
        await tick();
        expect(frame()).toBeNull();
        expect(button("htmlRun")).not.toBeNull();
    });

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
