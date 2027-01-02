import { describe, expect, it, vi } from "vitest";
import { writable } from "svelte/store";
import { liveLabels, observeLiveWords, previewText, readLive } from "./liveWords";
import type { LiveState } from "./liveWords";

const packet = (body: string, state = "writing") => "data: " + JSON.stringify({ replyId: "r", body, state }) + "\n\n";
const reply = (body: ReadableStream<Uint8Array>) =>
    new Response(body, { headers: { "content-type": "text/event-stream" } });
const bytes = (line: string) => new TextEncoder().encode(line);

function run() {
    let pipe!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            pipe = controller;
        },
    });
    const list = writable<{ isMyMessage: boolean; liveReplyId?: string }[]>([]);
    const notify = vi.fn();
    const detach = list.subscribe(notify);
    const request = vi.fn((_signal: AbortSignal) => Promise.resolve(reply(stream)));
    const sendStop = vi.fn(async (_replyId: string) => {});
    let current: LiveState = {};
    const off = observeLiveWords(list, request, sendStop).subscribe((state) => {
        current = state;
    });
    return {
        list,
        request,
        sendStop,
        notify,
        current: () => current,
        write: (text: string, state?: string) => pipe.enqueue(bytes(packet(text, state))),
        close: () => pipe.close(),
        end() {
            off();
            detach();
        },
    };
}

describe("Transient words", () => {
    it("keeps live words out of messages and notifications, swaps once for a matching final", async () => {
        const c = run();
        c.write("Three");
        await vi.waitFor(() => expect(c.current().draft?.body).toBe("Three"));
        c.write("Three ideas.", "final");
        await vi.waitFor(() => expect(c.current().draft?.body).toBe("Three ideas."));
        expect(c.notify).toHaveBeenCalledTimes(1); // initial empty list only
        expect(c.current().stop).toBeUndefined();
        c.list.set([{ isMyMessage: false, liveReplyId: "r" }]);
        expect(c.current().draft).toBeUndefined();
        expect(c.notify).toHaveBeenCalledTimes(2);
        c.end();
    });
    it("keeps a stopped prefix through navigation only in the same room object", async () => {
        const c = run();
        c.write("Visible");
        await vi.waitFor(() => expect(c.current().stop).toBeDefined());
        c.current().stop?.();
        await vi.waitFor(() => expect(c.current().draft?.state).toBe("stopped"));
        c.end();
        const offline = () => Promise.reject(new Error("offline"));
        let view: LiveState = {};
        const off = observeLiveWords(c.list, offline, c.sendStop).subscribe((s) => (view = s));
        expect(view.draft?.body).toBe("Visible");
        off();
        const other = observeLiveWords(writable([]), offline, c.sendStop).subscribe((s) => (view = s));
        expect(view.draft).toBeUndefined();
        other();
    });
    it("a late frame never brings back the preview after chat delivery", async () => {
        const c = run();
        c.list.set([{ isMyMessage: false, liveReplyId: "r" }]);
        c.write("Late");
        c.close();
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
        expect(c.current().draft).toBeUndefined();
        expect(c.current().interrupted).toBeFalsy();
        c.end();
    });
    it("a deleted reply's late frame never brings it back as a preview", async () => {
        const c = run();
        c.list.set([{ isMyMessage: false, liveReplyId: "r" }]);
        // Deleted: the message no longer says which reply it was
        c.list.set([{ isMyMessage: false }]);
        c.write("Late");
        c.close();
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
        expect(c.current().draft).toBeUndefined();
        c.end();
    });
    it("freezes the first visible word on Stop and sends no partial body back", async () => {
        const c = run();
        c.write("First");
        await vi.waitFor(() => expect(c.current().stop).toBeDefined());
        c.current().stop?.();
        c.write("First second");
        await vi.waitFor(() => expect(c.current().draft?.state).toBe("stopped"));
        expect(c.current().draft?.body).toBe("First");
        expect(c.sendStop).toHaveBeenCalledExactlyOnceWith("r");
        expect(c.notify).toHaveBeenCalledTimes(1);
        c.end();
    });
    it("offers Stop before the first word, and leaves nothing behind when stopped there", async () => {
        const c = run();
        c.write("");
        await vi.waitFor(() => expect(c.current().stop).toBeDefined());
        expect(c.current().draft?.body).toBe("");
        c.current().stop?.();
        await vi.waitFor(() => expect(c.current().draft).toBeUndefined());
        expect(c.sendStop).toHaveBeenCalledExactlyOnceWith("r");
        c.end();
    });
    it("takes the server's stopped words, and keeps them if nothing can be saved", async () => {
        const c = run();
        c.write("First");
        await vi.waitFor(() => expect(c.current().draft?.body).toBe("First"));
        c.write("First part.", "stopped");
        await vi.waitFor(() => expect(c.current().draft?.state).toBe("stopped"));
        expect(c.current().draft?.body).toBe("First part.");
        c.write("", "clear");
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
        expect(c.current().draft?.body).toBe("First part.");
        c.list.set([{ isMyMessage: false, liveReplyId: "r" }]);
        expect(c.current().draft).toBeUndefined();
        c.end();
    });
    it("discards a broken delivery without changing the history, then accepts the real reply", async () => {
        const c = run();
        c.write("Partial");
        c.close();
        await vi.waitFor(() => expect(c.current().interrupted).toBe(true));
        expect(c.current().draft).toBeUndefined();
        c.list.set([{ isMyMessage: false, liveReplyId: "r" }]);
        expect(c.current().interrupted).toBeFalsy();
        c.end();
    });
    it("handles Arabic with decimals, UTF-8 split at every byte and an incomplete final frame", async () => {
        const chunks = bytes(": heartbeat\n\n" + packet("لدينا ٣٫٥ أكواب، و 2.5 كغ.") + "data: {");
        const seen = vi.fn();
        await readLive(
            reply(
                new ReadableStream({
                    start(c) {
                        for (const byte of chunks) c.enqueue(Uint8Array.of(byte));
                        c.close();
                    },
                })
            ),
            seen
        );
        expect(seen).toHaveBeenCalledExactlyOnceWith({
            replyId: "r",
            body: "لدينا ٣٫٥ أكواب، و 2.5 كغ.",
            state: "writing",
        });
        expect(liveLabels("ar-SA").stop).toBe("إيقاف");
        expect(liveLabels("fr").stop).toBe("Stop");
    });
    it("leaves repairable emphasis and code to MessageText, hiding interim syntax and destinations", () => {
        expect(previewText("Read [here](https://exa")).toBe("Read here");
        expect(previewText("Read [the gui")).toBe("Read the gui");
        expect(previewText("List\n1. ")).toBe("List");
        expect(previewText("Hello **")).toBe("Hello");
        expect(previewText("| Name | Qty |")).toBe("Name  Qty");
        expect(previewText("```ts\narr[")).toBe("```ts\narr[");
    });
});
