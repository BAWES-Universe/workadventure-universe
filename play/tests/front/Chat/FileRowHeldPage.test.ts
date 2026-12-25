import { describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable, writable } from "svelte/store";

vi.mock("../../../src/front/Chat/Components/Room/MessageActions/availableActions", () => ({
    saveMessageFiles: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../../src/front/FileViewer/openFileViewer", async () => {
    const { writable: createWritable } = await import("svelte/store");
    return { openChatFileInViewer: vi.fn(), openFileViewerKeys: createWritable(new Set<string>()) };
});
vi.mock("../../../src/i18n/i18n-svelte", () => {
    const deep = (): unknown => new Proxy(() => "", { get: () => deep() });
    return { default: readable(deep()), locale: readable("en-US") };
});

import FileRow from "../../../src/front/Chat/Components/Room/Details/FileRow.svelte";

describe("a big web page file in the chat's Files", () => {
    it("is asked for once a tap, even when the download fails at once", async () => {
        const content = writable<Record<string, unknown>>({});
        // A download that fails straight away puts the message back to asking, which tells every subscriber.
        const load = vi.fn(() => {
            if (load.mock.calls.length > 5) return;
            content.update((now) => ({ ...now, asked: undefined }));
        });
        content.set({ url: undefined, deferred: { size: 9e6, address: "later-file:$a", load } });
        const target = document.createElement("div");
        const component = new FileRow({
            target,
            props: {
                name: "tour.html",
                size: 9e6,
                message: { content, date: new Date(0), isMyMessage: true, sender: undefined } as never,
            },
        });

        const row = target.querySelector<HTMLElement>('[data-testid="sharedFile"]');
        row?.click();
        await tick();

        expect(load).toHaveBeenCalledTimes(1);
        component.$destroy();
    });
});
