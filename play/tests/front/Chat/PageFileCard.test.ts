import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { readable, type Writable } from "svelte/store";

// Vitest's Node conditions select Svelte's SSR no-op lifecycle; use the browser ones the compiled component runs on.
vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount, onDestroy } = await import("svelte/internal");
    return { ...svelte, onMount, onDestroy };
});

const actions = vi.hoisted(() => ({
    openChatFileInViewer: vi.fn(),
    openChatFileInNewTab: vi.fn(),
}));

vi.mock("../../../src/front/Chat/Components/Room/MessageActions/availableActions", () => ({
    saveMessageFiles: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../../src/front/FileViewer/openFileViewer", async () => {
    const { writable } = await import("svelte/store");
    return { ...actions, openFileViewerKeys: writable(new Set<string>()) };
});
vi.mock("../../../src/front/FileViewer/ownFiles", () => ({
    isOurFile: vi.fn((address: string) => Promise.resolve(!address.startsWith("https://elsewhere.test/"))),
}));
// Every text is the key it comes from, so the test reads the buttons by their test ids.
vi.mock("../../../src/i18n/i18n-svelte", () => {
    const deep = (): unknown =>
        new Proxy(() => "", {
            get: (_, key) => {
                if (key === "by") return ({ maker }: { maker: string }) => `By ${maker}`;
                if (key === "cardBy") return ({ by }: { by: string }) => by;
                return deep();
            },
        });
    return { default: readable(deep()), locale: readable("en-US") };
});

import { isOurFile } from "../../../src/front/FileViewer/ownFiles";
import { openFileViewerKeys as viewerKeys } from "../../../src/front/FileViewer/openFileViewer";
import PageFileCard from "../../../src/front/Chat/Components/Room/Message/PageFileCard.svelte";
import {
    MESSAGE_SENDER_CONTEXT,
    type MessageSenderInfo,
} from "../../../src/front/Chat/Components/Room/Message/messageSenderContext";
import { blackListManager } from "../../../src/front/WebRtc/BlackListManager";
import { PAGE_AUTO_BYTES, PAGE_SANDBOX } from "../../../src/front/FileViewer/htmlPage";

const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** What `fetch` answers: a file of `size` bytes holding `text`, and the length its server announces. */
function answer(text: string, size = text.length, announced?: number) {
    const blob = vi.fn(() =>
        Promise.resolve({ size, arrayBuffer: () => Promise.resolve(new TextEncoder().encode(text).buffer) })
    );
    global.fetch = vi.fn(() =>
        Promise.resolve({
            ok: true,
            headers: { get: () => (announced === undefined ? null : String(announced)) },
            blob,
        })
    ) as unknown as typeof fetch;
    return blob;
}

describe("a web page file in the chat", () => {
    let target: HTMLElement;
    let component: PageFileCard | undefined;

    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        target = document.createElement("div");
        document.body.appendChild(target);
    });

    afterEach(() => {
        component?.$destroy();
        component = undefined;
        target.remove();
    });

    function mount(props: Record<string, unknown> = {}): void {
        component = new PageFileCard({ target, props: { url: "blob:http://play/week", name: "week.html", ...props } });
    }

    it("runs a small one by itself, in the locked box", async () => {
        answer("<h1>Orders this week</h1>");
        mount();

        await vi.waitFor(() => expect(find("pageCardFrame")).not.toBeNull());

        const frame = find("pageCardFrame");
        expect(frame?.getAttribute("sandbox")).toBe(PAGE_SANDBOX);
        expect(frame?.getAttribute("srcdoc")).toContain("Orders this week");
        expect(find("pageCardLoad")).toBeNull();
    });

    it("opens the window on the page or on its code", async () => {
        answer("<p>hi</p>");
        mount();
        await vi.waitFor(() => expect(find("pageCardCode")).not.toBeNull());

        find("pageCardCode")?.click();
        find("pageCardOpen")?.click();

        expect(actions.openChatFileInViewer.mock.calls.map(([file]) => file.showCode)).toEqual([true, false]);
    });

    it("waits for a tap before running a big one, whatever size its sender wrote", async () => {
        answer("<p>big</p>", PAGE_AUTO_BYTES + 1);
        mount();

        await vi.waitFor(() => expect(find("pageCardLoad")).not.toBeNull());
        expect(find("pageCardFrame")).toBeNull();

        find("pageCardLoad")?.click();
        await vi.waitFor(() => expect(find("pageCardFrame")).not.toBeNull());
    });

    it("leaves a big one on its server until asked", async () => {
        const blob = answer("<p>big</p>", PAGE_AUTO_BYTES + 1, PAGE_AUTO_BYTES + 1);
        mount();

        await vi.waitFor(() => expect(find("pageCardLoad")).not.toBeNull());
        expect(blob).not.toHaveBeenCalled();
    });

    it("asks the chat for a file it is holding back", async () => {
        answer("<p>x</p>");
        const load = vi.fn();
        mount({ url: undefined, deferred: { size: PAGE_AUTO_BYTES * 2, address: "later-file:$a", load } });
        await tick();

        expect(global.fetch).not.toHaveBeenCalled();
        find("pageCardLoad")?.click();
        expect(load).toHaveBeenCalledTimes(1);
    });

    it("stops on Stop, stays stopped, and runs again on Run", async () => {
        answer("<p>pulling the chat about</p>");
        mount();
        await vi.waitFor(() => expect(find("pageCardStop")).not.toBeNull());

        find("pageCardStop")?.click();
        await tick();
        expect(find("pageCardFrame")).toBeNull();

        component?.$destroy();
        mount();
        await vi.waitFor(() => expect(find("pageCardLoad")).not.toBeNull());
        expect(find("pageCardFrame")).toBeNull();

        find("pageCardLoad")?.click();
        await vi.waitFor(() => expect(find("pageCardFrame")).not.toBeNull());
    });

    it("lets a page go once it has been out of view for a while, and starts it again on return", async () => {
        let see: (seen: boolean) => void = () => {};
        vi.stubGlobal(
            "IntersectionObserver",
            class {
                constructor(report: (entries: { isIntersecting: boolean }[]) => void) {
                    see = (seen) => report([{ isIntersecting: seen }]);
                }
                observe() {}
                disconnect() {}
            }
        );
        vi.useFakeTimers();
        answer("<p>hi</p>");
        mount();
        await tick();
        expect(global.fetch).not.toHaveBeenCalled();

        see(true);
        await vi.waitFor(() => expect(find("pageCardFrame")).not.toBeNull());
        see(false);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(find("pageCardFrame")).toBeNull();
        see(true);
        await vi.waitFor(() => expect(find("pageCardFrame")).not.toBeNull());

        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("shows the plain file card for a file that is not text", async () => {
        answer("PK\u0003\u0004\u0000\u0000");
        mount();

        await vi.waitFor(() => expect(find("fileCard")).not.toBeNull());
        expect(find("pageCardFrame")).toBeNull();
    });
});

describe("when a web page file in the chat waits instead", () => {
    let target: HTMLElement;
    const cards: PageFileCard[] = [];

    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        target = document.createElement("div");
        document.body.appendChild(target);
    });

    afterEach(() => {
        cards.splice(0).forEach((card) => card.$destroy());
        target.remove();
        blackListManager.cancelBlackList("sara");
        vi.unstubAllGlobals();
    });

    function mount(sender?: Partial<MessageSenderInfo>): void {
        const context = sender
            ? new Map([[MESSAGE_SENDER_CONTEXT, { name: "Sara", isMine: false, ...sender }]])
            : undefined;
        cards.push(
            new PageFileCard({ target, context, props: { url: "https://elsewhere.test/week.html", name: "week.html" } })
        );
    }

    const frames = () => document.querySelectorAll('[data-testid="pageCardFrame"]').length;

    it("shows a Brick's page from a direct chat as a card with its own title, and opens it on a tap", async () => {
        answer("<title>Orders this week</title><script>document.title = 'ran'</script><p>hi</p>");
        mount({ uuid: "sara", messageId: "$brick", brickDirect: true });
        await vi.waitFor(() => expect(find("brickPageOpen")?.textContent).toContain("Orders this week"));
        expect(frames()).toBe(0);
        expect(target.textContent).toContain("By Sara");
        expect(find("pageCardLoad")).toBeNull();

        find("brickPageOpen")?.click();
        expect(actions.openChatFileInViewer).toHaveBeenCalledWith(
            expect.objectContaining({
                url: "https://elsewhere.test/week.html",
                name: "week.html",
                card: expect.objectContaining({ title: "Orders this week" }),
            })
        );
        expect(frames()).toBe(0);
    });

    it("stops before fetching if the card closes while checking a nearby file", async () => {
        answer("<title>Tour</title>");
        let finish!: (ours: boolean) => void;
        vi.mocked(isOurFile).mockReturnValueOnce(
            new Promise<boolean>((resolve) => {
                finish = resolve;
            })
        );
        mount({ messageId: "$near", brick: true, nearby: true });
        await vi.waitFor(() => expect(isOurFile).toHaveBeenCalled());
        cards.pop()?.$destroy();
        finish(true);
        await tick();
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it("aborts the title read when the card closes, even if the server delivers the body later", async () => {
        let finish!: (response: Response) => void;
        const pending = new Promise<Response>((resolve) => {
            finish = resolve;
        });
        const fetch = vi.fn((_url: string, _options?: RequestInit) => pending);
        vi.stubGlobal("fetch", fetch);
        mount({ messageId: "$late", brick: true });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
        const signal = fetch.mock.calls[0][1]?.signal;
        expect(signal?.aborted).toBe(false);
        cards.pop()?.$destroy();
        expect(signal?.aborted).toBe(true);
        const blob = vi.fn();
        finish({ ok: true, headers: new Headers(), blob } as unknown as Response);
        await tick();
        await tick();
        expect(blob).not.toHaveBeenCalled();
    });

    it("reads only the title from inert markup without parsing a separate page", async () => {
        const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
        try {
            answer('<title>News &amp; notes</title><img src="/unused"><iframe src="/unused"></iframe>');
            mount({ messageId: "$inert", brick: true });
            await vi.waitFor(() => expect(find("brickPageOpen")?.textContent).toContain("News & notes"));
            expect(parse).not.toHaveBeenCalled();
            expect(target.querySelector("img, iframe")).toBeNull();
        } finally {
            parse.mockRestore();
        }
    });

    it("shows the same card for a Brick's page in a group or nearby, and runs nothing", async () => {
        answer("<title>Quiz night</title><p>hi</p>");
        mount({ uuid: "bot-scout", messageId: "$group", brick: true });
        await vi.waitFor(() => expect(find("brickPageOpen")?.textContent).toContain("Quiz night"));
        expect(frames()).toBe(0);
    });

    it("does not fetch a Brick's nearby file that is not on our uploader before the tap", async () => {
        answer("<title>Away</title>");
        mount({ uuid: "bot-scout", messageId: "$away", brick: true, nearby: true });
        await tick();
        await tick();
        expect(global.fetch).not.toHaveBeenCalled();
        find("brickPageOpen")?.click();
        expect(actions.openChatFileInViewer).toHaveBeenCalled();
    });

    it("leaves a big nearby Brick file on the server, saying its size", async () => {
        const blob = answer("<title>Big</title>", 24 * 1048576, 24 * 1048576);
        cards.push(
            new PageFileCard({
                target,
                context: new Map([
                    [MESSAGE_SENDER_CONTEXT, { name: "Scout", isMine: false, brick: true, nearby: true }],
                ]),
                props: { url: "https://uploader.test/upload-file/big.html", name: "big.html" },
            })
        );
        await vi.waitFor(() => expect(find("brickPageOpen")?.textContent).toContain("24"));
        expect(blob).not.toHaveBeenCalled();
    });

    it("keeps a held-back Brick's page open as one window when the file is downloaded meanwhile", async () => {
        answer("<title>Tour</title><p>big</p>");
        const card: PageFileCard = new PageFileCard({
            target,
            context: new Map([
                [MESSAGE_SENDER_CONTEXT, { name: "Nour", isMine: false, uuid: "sara", brickDirect: true }],
            ]),
            props: {
                url: undefined,
                name: "tour.html",
                deferred: { size: 24 * 1048576, address: "later-file:$tour", load: vi.fn() },
            },
        });
        cards.push(card);
        await tick();
        find("brickPageOpen")?.click();
        (viewerKeys as Writable<Set<string>>).set(new Set(["chat:later-file:$tour"]));

        card.$set({ url: "https://files.test/tour.html" });
        await tick();

        expect(find("brickPageOpen")?.classList.contains("open")).toBe(true);
        find("brickPageOpen")?.click();
        expect(vi.mocked(actions.openChatFileInViewer).mock.calls.map(([file]) => file.url)).toEqual([
            "later-file:$tour",
            "later-file:$tour",
        ]);
        (viewerKeys as Writable<Set<string>>).set(new Set());
    });

    it("does not download a Brick's held-back page before the tap", async () => {
        answer("<p>big</p>");
        cards.push(
            new PageFileCard({
                target,
                context: new Map([
                    [MESSAGE_SENDER_CONTEXT, { name: "Nour", isMine: false, uuid: "sara", brickDirect: true }],
                ]),
                props: {
                    url: undefined,
                    name: "tour.html",
                    deferred: { size: 24 * 1048576, address: "later-file:$big", load: vi.fn() },
                },
            })
        );
        await tick();
        expect(find("brickPageOpen")?.textContent).toContain("24");
        expect(global.fetch).not.toHaveBeenCalled();

        // The window fetches it (openFileViewer)
        find("brickPageOpen")?.click();
        expect(actions.openChatFileInViewer).toHaveBeenCalledWith(expect.objectContaining({ url: "later-file:$big" }));
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it("can be asked for again when a held-back file did not come", async () => {
        blackListManager.blackList("sara");
        const load = vi.fn();
        cards.push(
            new PageFileCard({
                target,
                context: new Map([[MESSAGE_SENDER_CONTEXT, { name: "Sara", isMine: false, uuid: "sara" }]]),
                props: {
                    url: undefined,
                    name: "tour.html",
                    deferred: { size: 24 * 1048576, address: "later-file:$two", load },
                },
            })
        );
        await tick();
        find("pageCardLoad")?.click();
        await tick();
        // Asked, and the chat never said it was on its way (it failed): the button works again
        expect(load).toHaveBeenCalledTimes(1);
        expect((find("pageCardLoad") as HTMLButtonElement).disabled).toBe(false);
    });

    it("stops when you block its sender, and runs again when you lift the block", async () => {
        answer("<p>hi</p>");
        mount({ uuid: "sara", messageId: "$one" });
        await vi.waitFor(() => expect(frames()).toBe(1));

        blackListManager.blackList("sara");
        await tick();
        expect(frames()).toBe(0);
        expect(find("pageCardLoad")).not.toBeNull();

        blackListManager.cancelBlackList("sara");
        await vi.waitFor(() => expect(frames()).toBe(1));
    });

    it("does not fetch a blocked sender's page until asked", async () => {
        answer("<p>hi</p>");
        blackListManager.blackList("sara");
        mount({ uuid: "sara", messageId: "$one" });
        await vi.waitFor(() => expect(find("pageCardLoad")).not.toBeNull());

        expect(global.fetch).not.toHaveBeenCalled();
        find("pageCardLoad")?.click();
        await vi.waitFor(() => expect(frames()).toBe(1));
    });

    it("leaves a nearby file that is not on our uploader until asked", async () => {
        answer("<p>hi</p>");
        mount({ nearby: true, messageId: "$one" });
        await vi.waitFor(() => expect(find("pageCardLoad")).not.toBeNull());

        expect(frames()).toBe(0);
        find("pageCardLoad")?.click();
        await vi.waitFor(() => expect(frames()).toBe(1));
    });

    it("runs two at once on a touch screen, and the next on a tap or a free place", async () => {
        vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)" }));
        answer("<p>hi</p>");
        mount({ messageId: "$one" });
        mount({ messageId: "$two" });
        await vi.waitFor(() => expect(frames()).toBe(2));
        mount({ messageId: "$three" });
        await vi.waitFor(() => expect(find("pageCardLoad")).not.toBeNull());
        expect(frames()).toBe(2);

        find("pageCardStop")?.click();
        await vi.waitFor(() => expect(frames()).toBe(2));
    });

    it("keeps a blocked person's page stopped when it comes back into view after giving up its place", async () => {
        const see: ((seen: boolean) => void)[] = [];
        vi.stubGlobal(
            "IntersectionObserver",
            class {
                constructor(report: (entries: { isIntersecting: boolean }[]) => void) {
                    see.push((seen) => report([{ isIntersecting: seen }]));
                }
                observe() {}
                disconnect() {}
            }
        );
        vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)" }));
        answer("<p>hi</p>");
        mount({ uuid: "sara", messageId: "$one" });
        mount({ messageId: "$two" });
        see[0](true);
        see[1](true);
        await vi.waitFor(() => expect(frames()).toBe(2));
        see[0](false);
        const first = () => document.querySelector(".page-card")?.querySelector("iframe") ?? null;
        mount({ messageId: "$three" });
        see[2](true);
        await vi.waitFor(() => expect(first()).toBeNull());
        await vi.waitFor(() => expect(frames()).toBe(2));

        blackListManager.blackList("sara");
        await tick();
        // A place is there to take: another card has left the view.
        see[1](false);
        see[0](true);
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });

        expect(first()).toBeNull();
        expect(frames()).toBe(2);
    });
});
