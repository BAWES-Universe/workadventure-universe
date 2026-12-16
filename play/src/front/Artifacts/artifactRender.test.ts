import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchArtifact, reportArtifactRender, type OpenedArtifact } from "./ArtifactApi";
import { observeArtifactRender } from "./artifactRender";

vi.mock("../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "https://pusher.test/" }));
vi.mock("../Connection/LocalUserStore", () => ({ localUserStore: { getAuthToken: () => "session" } }));
vi.mock("../Enum/EnvironmentVariable", () => ({ ADMIN_URL: "https://orbit.test" }));

const id = "11111111-1111-4111-8111-111111111111";
const renderToken = "test_receipt.signature";
const url = "https://files.test/example.html";
const success = { initiatorType: "iframe", startTime: 100, responseStatus: 200 };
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
const entries = vi.fn();
let paints: FrameRequestCallback[] = [];
function paint() {
    paints.splice(0).forEach((fn) => fn(100));
}
function load(element: HTMLElement, isTrusted = true): Event {
    return { currentTarget: element, isTrusted } as unknown as Event;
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
        vi.stubGlobal("performance", {
            now: () => 100,
            getEntriesByName: entries.mockReset().mockReturnValue([success]),
        });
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

    it("sends only the receipt to pusher, once, after a successful navigation and visible paint", () => {
        const receipt = observeArtifactRender(id, opened, () => true);
        const element = frame();
        receipt?.loaded(load(element));
        expect(entries).toHaveBeenCalledWith(url, "resource");
        paint();
        expect(send).not.toHaveBeenCalled();
        paint();
        receipt?.loaded(load(element));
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

    it.each([
        { reason: "an error page", timings: [{ ...success, responseStatus: 500 }] },
        { reason: "a partial response", timings: [{ ...success, responseStatus: 206 }] },
        { reason: "an opaque response", timings: [{ ...success, responseStatus: 0 }] },
        { reason: "a stale entry", timings: [{ ...success, startTime: 99 }] },
        { reason: "a preload", timings: [{ ...success, initiatorType: "link" }] },
        { reason: "a retry", timings: [success, success] },
        { reason: "missing evidence", timings: [] },
    ])("cannot count $reason, even on a later load", ({ timings }) => {
        const receipt = observeArtifactRender(id, opened, () => true);
        const element = frame();
        entries.mockReturnValueOnce(timings);
        receipt?.loaded(load(element));
        paint();
        paint();
        expect(send).not.toHaveBeenCalled();
        receipt?.loaded(load(element));
        paint();
        paint();
        expect(send).not.toHaveBeenCalled();
    });

    it("does not accept a synthetic load or a different frame address", () => {
        const element = frame();
        observeArtifactRender(id, opened, () => true)?.loaded(load(element, false));
        element.src = "https://files.test/other.html";
        observeArtifactRender(id, opened, () => true)?.loaded(load(element));
        paint();
        paint();
        expect(send).not.toHaveBeenCalled();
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

    it("drops a superseded opening between frames", () => {
        let current = true;
        observeArtifactRender(id, opened, () => current)?.loaded(load(frame()));
        paint();
        current = false;
        paint();
        expect(send).not.toHaveBeenCalled();
    });

    it("drops a hidden tab or zero-size window even after load", () => {
        const zero = frame();
        vi.spyOn(zero, "getBoundingClientRect").mockReturnValue({ width: 0, height: 0 } as DOMRect);
        observeArtifactRender(id, opened, () => true)?.loaded(load(zero));
        paint();
        paint();
        observeArtifactRender(id, opened, () => true)?.loaded(load(frame()));
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        paint();
        paint();
        expect(send).not.toHaveBeenCalled();
    });

    it("drops a redraw or background transition before paint", () => {
        const element = frame();
        const observation = observeArtifactRender(id, opened, () => true);
        observation?.loaded(load(element));
        paint();
        observation?.loaded(load(element));
        paint();
        observeArtifactRender(id, opened, () => true)?.loaded(load(element));
        paint();
        document.dispatchEvent(new Event("visibilitychange"));
        paint();
        expect(send).not.toHaveBeenCalled();
    });

    it("waits for a decoded drawing", () => {
        const node = document.createElement("img");
        node.src = url;
        document.body.appendChild(node);
        const drawing = { ...opened, artifact: { ...opened.artifact, kind: "svg" } };
        const image = { ...success, initiatorType: "img" };
        entries.mockReturnValue([image]);
        vi.spyOn(node, "complete", "get").mockReturnValue(true);
        observeArtifactRender(id, drawing, () => true)?.loaded(load(node));
        paint();
        paint();
        expect(send).not.toHaveBeenCalled();
        vi.spyOn(node, "naturalWidth", "get").mockReturnValue(32);
        // Even an HTTP error can contain a valid drawing. A successful decode alone proves too little.
        for (const responseStatus of [0, 404]) {
            entries.mockReturnValueOnce([{ ...image, responseStatus }]);
            observeArtifactRender(id, drawing, () => true)?.loaded(load(node));
            paint();
            paint();
            expect(send).not.toHaveBeenCalled();
        }
        observeArtifactRender(id, drawing, () => true)?.loaded(load(node));
        paint();
        paint();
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
