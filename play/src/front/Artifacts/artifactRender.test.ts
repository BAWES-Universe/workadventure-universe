import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchArtifact, reportArtifactRender, type OpenedArtifact } from "./ArtifactApi";
import { ARTIFACT_DRAWN, observeArtifactRender } from "./artifactRender";

vi.mock("../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "https://pusher.test/" }));
vi.mock("../Connection/LocalUserStore", () => ({ localUserStore: { getAuthToken: () => "session" } }));
vi.mock("../Enum/EnvironmentVariable", () => ({ ADMIN_URL: "https://orbit.test" }));

const id = "11111111-1111-4111-8111-111111111111";
const renderToken = "test_receipt.signature";
const url = "https://files.test/example.html";
const opened: OpenedArtifact = {
    artifact: {
        id,
        title: "Test title",
        makerName: "Test maker",
        kind: "app",
        version: 2,
        openScope: "link",
        changeScope: "owner",
        chatKind: null,
        expiresAt: null,
    },
    version: { number: 2, url, sizeBytes: 12, summary: null, askedByName: null, createdAt: "2026-01-01" },
    you: { owner: false, manage: false, copy: true, change: false },
    renderToken,
};

const send = vi.fn();
let paints: FrameRequestCallback[] = [];
function paint() {
    paints.splice(0).forEach((fn) => fn(100));
}
function load(element: HTMLElement, isTrusted = true): Event {
    return { currentTarget: element, isTrusted } as unknown as Event;
}
/** What the page (or its holder) posts to the window. */
function drawn(source: HTMLIFrameElement, data: unknown = { universe: ARTIFACT_DRAWN }): MessageEvent {
    return { source: source.contentWindow, data } as unknown as MessageEvent;
}
function frame() {
    const node = document.createElement("iframe");
    node.src = url;
    document.body.appendChild(node);
    return node;
}

describe("a receipt stays in the host", () => {
    beforeEach(() => {
        vi.stubGlobal("fetch", send.mockReset().mockResolvedValue({ status: 204 }));
        vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => paints.push(fn));
        vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
            width: 100,
            height: 80,
            top: 0,
            left: 0,
            bottom: 80,
            right: 100,
        } as DOMRect);
    });
    afterEach(() => {
        paints = [];
        document.body.innerHTML = "";
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("sends only the receipt to pusher, once, after the page says it was drawn and a visible paint", () => {
        const receipt = observeArtifactRender(id, opened, () => true);
        const element = frame();
        receipt?.said(drawn(element), element);
        paint();
        expect(send).not.toHaveBeenCalled();
        paint();
        receipt?.said(drawn(element), element);
        paint();
        paint();
        expect(send).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledWith(`https://pusher.test/artifacts/${id}/render`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "session" },
            body: JSON.stringify({ renderToken }),
            redirect: "error",
            referrerPolicy: "no-referrer",
            signal: expect.objectContaining({ aborted: false }),
        });
    });

    it("counts a page held one level down, whose holder's frame has no address", () => {
        const holder = document.createElement("iframe");
        holder.srcdoc = "<p>holder</p>";
        document.body.appendChild(holder);
        observeArtifactRender(id, opened, () => true)?.said(drawn(holder), holder);
        paint();
        paint();
        expect(send).toHaveBeenCalledTimes(1);
    });

    it("recovers a missed draw through the holder without sending the receipt or counting a load", () => {
        const element = frame();
        const ask = vi.spyOn(element.contentWindow!, "postMessage").mockImplementation(() => {});
        const observation = observeArtifactRender(id, opened, () => true);
        observation?.ask(element);
        observation?.ask(element);
        paint();
        paint();
        expect(ask).toHaveBeenCalledTimes(1);
        expect(ask).toHaveBeenCalledWith({ universe: "universe-artifact-drawn?" }, window.location.origin);
        expect(send).not.toHaveBeenCalled();
        observation?.said(drawn(element), element);
        paint();
        expect(send).not.toHaveBeenCalled();
        paint();
        expect(send).toHaveBeenCalledTimes(1);
    });

    it("does not ask again when a draw is already on the way", () => {
        const element = frame();
        const ask = vi.spyOn(element.contentWindow!, "postMessage").mockImplementation(() => {});
        const observation = observeArtifactRender(id, opened, () => true);
        observation?.ask(element);
        observation?.said(drawn(element), element);
        paint();
        paint();
        expect(ask).not.toHaveBeenCalled();
        expect(send).toHaveBeenCalledTimes(1);
    });

    it("drops the question if the window closed or switched versions before paint", () => {
        const element = frame();
        const ask = vi.spyOn(element.contentWindow!, "postMessage").mockImplementation(() => {});
        let current = true;
        observeArtifactRender(id, opened, () => current)?.ask(element);
        current = false;
        paint();
        expect(ask).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
    });

    it("never counts a frame's load, which an error page fires too", () => {
        const receipt = observeArtifactRender(id, opened, () => true);
        const element = frame();
        receipt?.loaded(load(element));
        paint();
        paint();
        expect(send).not.toHaveBeenCalled();
        // The load does not use up the opening: the page may still say it was drawn
        receipt?.said(drawn(element), element);
        paint();
        paint();
        expect(send).toHaveBeenCalledTimes(1);
    });

    it.each([
        { reason: "another frame", say: (own: HTMLIFrameElement) => drawn(frame()), own: true },
        { reason: "other words", say: (own: HTMLIFrameElement) => drawn(own, { universe: "use-app" }), own: true },
        { reason: "a bare string", say: (own: HTMLIFrameElement) => drawn(own, ARTIFACT_DRAWN), own: true },
        { reason: "nothing", say: (own: HTMLIFrameElement) => drawn(own, null), own: true },
        { reason: "a window with no frame", say: (own: HTMLIFrameElement) => drawn(own), own: false },
    ])("ignores $reason, and still counts the page on show afterwards", ({ say, own }) => {
        const receipt = observeArtifactRender(id, opened, () => true);
        const element = frame();
        receipt?.said(say(element), own ? element : undefined);
        paint();
        paint();
        expect(send).not.toHaveBeenCalled();
        receipt?.said(drawn(element), element);
        paint();
        paint();
        expect(send).toHaveBeenCalledTimes(1);
    });

    it("drops owners, mismatched Apps, hidden tabs and answers without a receipt", () => {
        expect(
            observeArtifactRender(id, { ...opened, you: { ...opened.you, owner: true } }, () => true)
        ).toBeUndefined();
        expect(observeArtifactRender("different", opened, () => true)).toBeUndefined();
        expect(observeArtifactRender(id, { ...opened, renderToken: undefined }, () => true)).toBeUndefined();
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        expect(observeArtifactRender(id, opened, () => true)).toBeUndefined();
    });

    const say = (receipt: ReturnType<typeof observeArtifactRender>, element: HTMLIFrameElement) =>
        receipt?.said(drawn(element), element);

    it("drops a superseded opening between frames", () => {
        let current = true;
        say(
            observeArtifactRender(id, opened, () => current),
            frame()
        );
        paint();
        current = false;
        paint();
        expect(send).not.toHaveBeenCalled();
    });

    it("drops a hidden tab or zero-size window", () => {
        const zero = frame();
        vi.spyOn(zero, "getBoundingClientRect").mockReturnValue({ width: 0, height: 0 } as DOMRect);
        say(
            observeArtifactRender(id, opened, () => true),
            zero
        );
        paint();
        paint();
        say(
            observeArtifactRender(id, opened, () => true),
            frame()
        );
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        paint();
        paint();
        expect(send).not.toHaveBeenCalled();
    });

    it("drops a redraw or background transition before paint", () => {
        const element = frame();
        const observation = observeArtifactRender(id, opened, () => true);
        say(observation, element);
        paint();
        say(observation, element);
        paint();
        say(
            observeArtifactRender(id, opened, () => true),
            element
        );
        paint();
        document.dispatchEvent(new Event("visibilitychange"));
        paint();
        expect(send).not.toHaveBeenCalled();
    });

    it("waits for a decoded drawing from the version's own address", () => {
        const node = document.createElement("img");
        node.src = url;
        document.body.appendChild(node);
        const drawing = { ...opened, artifact: { ...opened.artifact, kind: "svg" } };
        vi.spyOn(node, "complete", "get").mockReturnValue(true);
        const see = (event: Event) => {
            observeArtifactRender(id, drawing, () => true)?.loaded(event);
            paint();
            paint();
        };
        see(load(node));
        vi.spyOn(node, "naturalWidth", "get").mockReturnValue(32);
        see(load(node, false));
        node.src = "https://files.test/other.svg";
        see(load(node));
        expect(send).not.toHaveBeenCalled();
        node.src = url;
        see(load(node));
        expect(send).toHaveBeenCalledTimes(1);
    });

    it("marks background opens as lookups, including a versioned address renewal", async () => {
        send.mockResolvedValue({ ok: true, json: () => Promise.resolve(opened) });
        await fetchArtifact(id, undefined);
        await fetchArtifact(id, undefined, 2);
        await fetchArtifact(id, undefined, 2, "window");
        expect(send.mock.calls.map(([, config]) => JSON.parse(config.body).intent)).toEqual([
            undefined,
            undefined,
            "window",
        ]);
    });

    it("never retries a failed report", async () => {
        send.mockRejectedValueOnce(new Error("offline"));
        await expect(reportArtifactRender(id, renderToken)).resolves.toBeUndefined();
        expect(send).toHaveBeenCalledTimes(1);
    });
});
