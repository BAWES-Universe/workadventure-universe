// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const { bricks, openBrickChat, loadMyBricks } = vi.hoisted(() => {
    let value: { id: string }[] | undefined = [];
    const subscribers = new Set<(value: { id: string }[] | undefined) => void>();
    return {
        bricks: {
            subscribe(run: (value: { id: string }[] | undefined) => void) {
                run(value);
                subscribers.add(run);
                return () => subscribers.delete(run);
            },
            set(next: { id: string }[] | undefined) {
                value = next;
                subscribers.forEach((run) => run(value));
            },
        },
        openBrickChat: vi.fn(() => Promise.resolve(undefined)),
        loadMyBricks: vi.fn(() => Promise.resolve()),
    };
});
const { openAppsPage } = vi.hoisted(() => ({ openAppsPage: vi.fn() }));
vi.mock("../Apps/OpenApps", () => ({ APPS_LINK: "#apps", openAppsPage }));
const { openUsagePage } = vi.hoisted(() => ({ openUsagePage: vi.fn() }));
vi.mock("../OpenUsage", () => ({ openUsagePage }));
const { openGoalsPage, openWakeMax } = vi.hoisted(() => ({ openGoalsPage: vi.fn(), openWakeMax: vi.fn() }));
vi.mock("../OpenGoals", () => ({ GOALS_LINK: "#goals", WAKE_MAX_LINK: "#wake-max=", openGoalsPage, openWakeMax }));
vi.mock("../BrickChat", () => ({ openBrickChat }));
vi.mock("../MyBricksStore", () => ({ myBricksStore: bricks, loadMyBricks }));

import { get } from "svelte/store";
import { appPageStart, takeAppPageStart } from "../Apps/AppLink";
import { closeKeyFormSheet, keyFormOpen } from "../Apps/KeyFormLink";
import { usageLinkRequest } from "../UsageLink";
import { BRICK_CHAT_LINK, brickChatLinkId, brickChatLinks, linksBrickChat, openBrickChatLink } from "../BrickChatLink";

const flush = () =>
    new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });

function listWithLink(href: string): { list: HTMLElement; link: HTMLAnchorElement } {
    const list = document.createElement("ul");
    list.innerHTML = `<li><p>Done. <a href="${href}" target="_blank"><b>Open its chat</b></a>, or find it in Chats.</p></li>`;
    document.body.appendChild(list);
    return { list, link: list.querySelector("a")! };
}
function tap(target: Element, type = "click", button = type === "auxclick" ? 1 : 0): MouseEvent {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button });
    target.dispatchEvent(event);
    return event;
}

beforeEach(() => {
    vi.clearAllMocks();
    bricks.set([{ id: "11" }]);
    document.body.innerHTML = "";
});

describe("a link to a Brick's chat inside an answer", () => {
    it("is read from its address, and from nothing else", () => {
        expect(brickChatLinkId(`${BRICK_CHAT_LINK}11`)).toBe("11");
        expect(brickChatLinkId("#brick-chat=7b0f3c1e-52a4-4d0b-9a3e-6f1d2c3b4a5e")).toBe(
            "7b0f3c1e-52a4-4d0b-9a3e-6f1d2c3b4a5e"
        );
        expect(brickChatLinkId("#brick-chat=")).toBeUndefined();
        expect(brickChatLinkId("#brick-chat=11/../x")).toBeUndefined();
        expect(brickChatLinkId("https://example.com/#brick-chat=11")).toBeUndefined();
        expect(brickChatLinkId(null)).toBeUndefined();
    });

    it("is found in the words of an answer, per Brick", () => {
        const body = "Done. Recipe Brick is ready. [Open its chat](#brick-chat=11), or find it in Chats any time.";
        expect(linksBrickChat(body, "11")).toBe(true);
        expect(linksBrickChat(body, "1")).toBe(false);
        expect(linksBrickChat("Open its chat, or find it in Chats.", "11")).toBe(false);
        expect(linksBrickChat(undefined, "11")).toBe(false);
    });

    it("opens the chat of the person's own Brick on a tap, and is never followed", async () => {
        const { list, link } = listWithLink("#brick-chat=11");
        const action = brickChatLinks(list);
        const event = tap(link.querySelector("b")!);
        await flush();
        expect(event.defaultPrevented).toBe(true);
        expect(openBrickChat).toHaveBeenCalledWith("11");
        expect(loadMyBricks).not.toHaveBeenCalled();

        // A middle click would open the game again in a new tab: it opens the chat too, once
        openBrickChat.mockClear();
        expect(tap(link, "auxclick").defaultPrevented).toBe(true);
        await flush();
        expect(openBrickChat).toHaveBeenCalledTimes(1);
        expect(openBrickChat).toHaveBeenCalledWith("11");
        // A right click opens the browser's menu as anywhere else
        expect(tap(link, "auxclick", 2).defaultPrevented).toBe(false);

        action.destroy();
        expect(tap(link).defaultPrevented).toBe(false);
    });

    it("reads the list once more for a Brick made a moment ago", async () => {
        bricks.set([]);
        loadMyBricks.mockImplementationOnce(() => {
            bricks.set([{ id: "11" }]);
            return Promise.resolve();
        });
        await openBrickChatLink("11");
        expect(loadMyBricks).toHaveBeenCalledTimes(1);
        expect(openBrickChat).toHaveBeenCalledWith("11");
    });

    it("does nothing for a Brick that is not theirs, or a broken link, and still is not followed", async () => {
        const { list, link } = listWithLink("#brick-chat=99");
        brickChatLinks(list);
        expect(tap(link).defaultPrevented).toBe(true);
        await flush();
        expect(loadMyBricks).toHaveBeenCalledTimes(1);
        expect(openBrickChat).not.toHaveBeenCalled();

        const broken = listWithLink("#brick-chat=a b");
        brickChatLinks(broken.list);
        expect(tap(broken.link).defaultPrevented).toBe(true);
        await flush();
        expect(openBrickChat).not.toHaveBeenCalled();
    });

    it("leaves every other link alone", () => {
        const { list, link } = listWithLink("https://example.com/");
        brickChatLinks(list);
        expect(tap(link).defaultPrevented).toBe(false);
        expect(openBrickChat).not.toHaveBeenCalled();
    });
});

describe("the Goals and tasks link in what a Brick says after setting one", () => {
    it("opens the Goals and tasks page here on a tap, and is never followed", () => {
        const { list, link } = listWithLink("#goals");
        const action = brickChatLinks(list);
        const event = tap(link.querySelector("b")!);
        expect(event.defaultPrevented).toBe(true);
        expect(openGoalsPage).toHaveBeenCalledTimes(1);
        expect(openBrickChat).not.toHaveBeenCalled();
        action.destroy();
    });

    it("leaves any other address alone", () => {
        openGoalsPage.mockClear();
        const { list, link } = listWithLink("#goals-later");
        const action = brickChatLinks(list);
        expect(tap(link.querySelector("b")!).defaultPrevented).toBe(false);
        expect(openGoalsPage).not.toHaveBeenCalled();
        action.destroy();
    });
});

describe("the Apps link in what a Brick says after connecting an App", () => {
    it("opens the Apps page here on a tap, and is never followed", () => {
        const { list, link } = listWithLink("#apps");
        const action = brickChatLinks(list);
        const event = tap(link.querySelector("b")!);
        expect(event.defaultPrevented).toBe(true);
        expect(openAppsPage).toHaveBeenCalledTimes(1);
        expect(openBrickChat).not.toHaveBeenCalled();
        action.destroy();
    });

    it("leaves any other address alone", () => {
        const { list, link } = listWithLink("#apps-and-more");
        const action = brickChatLinks(list);
        const event = tap(link.querySelector("b")!);
        expect(event.defaultPrevented).toBe(false);
        expect(openAppsPage).not.toHaveBeenCalled();
        action.destroy();
    });
});

describe("the Change the limit link in the note a Brick leaves its owner (#2006)", () => {
    it("opens the Apps page on that App, and is never followed", () => {
        const { list, link } = listWithLink("#apps=conn_1");
        const action = brickChatLinks(list);
        const event = tap(link.querySelector("b")!);
        expect(event.defaultPrevented).toBe(true);
        expect(get(appPageStart)).toBe("conn_1");
        expect(openAppsPage).toHaveBeenCalledTimes(1);
        takeAppPageStart();
        action.destroy();
    });

    it("is never followed when broken, and opens nothing", () => {
        const { list, link } = listWithLink("#apps=a/../b");
        const action = brickChatLinks(list);
        const event = tap(link.querySelector("b")!);
        expect(event.defaultPrevented).toBe(true);
        expect(get(appPageStart)).toBeUndefined();
        expect(openAppsPage).not.toHaveBeenCalled();
        action.destroy();
    });
});

describe("the key form link in what a Brick says when it needs a key", () => {
    it("opens the safe form here on a tap, and is never followed", () => {
        const { list, link } = listWithLink("#key-form=f-1");
        const action = brickChatLinks(list);
        const event = tap(link.querySelector("b")!);
        expect(event.defaultPrevented).toBe(true);
        expect(get(keyFormOpen)).toBe("f-1");
        expect(openBrickChat).not.toHaveBeenCalled();
        closeKeyFormSheet();
        // A middle click would open the game again in a new tab: it opens the form too
        expect(tap(link, "auxclick").defaultPrevented).toBe(true);
        expect(get(keyFormOpen)).toBe("f-1");
        closeKeyFormSheet();
        action.destroy();
    });

    it("opens nothing for a broken link, and still is not followed", () => {
        const { list, link } = listWithLink("#key-form=a b");
        brickChatLinks(list);
        expect(tap(link).defaultPrevented).toBe(true);
        expect(get(keyFormOpen)).toBeUndefined();
    });
});

describe("the Usage link under a Brick's answer after a paid task", () => {
    it("is read from its address, with or without a task, and from nothing else", () => {
        expect(usageLinkRequest("#usage")).toEqual({ receiptId: undefined });
        expect(usageLinkRequest("#usage=act_1")).toEqual({ receiptId: "act_1" });
        expect(usageLinkRequest("#usage=")).toEqual({ receiptId: undefined });
        // Not a plain id: the page opens, and no receipt is looked for
        expect(usageLinkRequest("#usage=a/../b")).toEqual({ receiptId: undefined });
        expect(usageLinkRequest("#usage-and-more")).toBeUndefined();
        expect(usageLinkRequest("https://example.com/#usage")).toBeUndefined();
        expect(usageLinkRequest(null)).toBeUndefined();
    });

    it("opens the Usage page here on that receipt, and is never followed", () => {
        const { list, link } = listWithLink("#usage=act_1");
        const action = brickChatLinks(list);
        const event = tap(link.querySelector("b")!);
        expect(event.defaultPrevented).toBe(true);
        expect(openUsagePage).toHaveBeenCalledWith({ receiptId: "act_1" });
        expect(openBrickChat).not.toHaveBeenCalled();
        action.destroy();
    });

    it("opens the page alone for a link with no task, and a middle click does the same", () => {
        const { list, link } = listWithLink("#usage");
        const action = brickChatLinks(list);
        expect(tap(link, "auxclick").defaultPrevented).toBe(true);
        expect(openUsagePage).toHaveBeenCalledWith({ receiptId: undefined });
        action.destroy();
    });

    it("leaves any other address alone", () => {
        const { list, link } = listWithLink("#usage-and-more");
        const action = brickChatLinks(list);
        expect(tap(link.querySelector("b")!).defaultPrevented).toBe(false);
        expect(openUsagePage).not.toHaveBeenCalled();
        action.destroy();
    });
});

describe("the button under the line that the day's most is used up", () => {
    it("opens Goals and tasks on that watch's number, and is never followed", () => {
        openWakeMax.mockClear();
        const { list, link } = listWithLink("#wake-max=0b8f067a-df0f-43f8-af12-8f03065ce1d0");
        const action = brickChatLinks(list);
        expect(tap(link).defaultPrevented).toBe(true);
        expect(openWakeMax).toHaveBeenCalledExactlyOnceWith("0b8f067a-df0f-43f8-af12-8f03065ce1d0");
        const broken = listWithLink("#wake-max=../x");
        const other = brickChatLinks(broken.list);
        expect(tap(broken.link).defaultPrevented).toBe(true);
        expect(openWakeMax).toHaveBeenCalledTimes(1);
        action.destroy();
        other.destroy();
    });
});

describe("Check the rest under a Brick's line", () => {
    const tapOn = (words: string, href = "#check-rest=11") => {
        const { list, link } = listWithLink(href);
        link.textContent = words;
        const action = brickChatLinks(list);
        const event = tap(link);
        return { event, action };
    };
    const send = vi.fn<(words: string) => Promise<void>>(() => Promise.resolve());

    beforeEach(() => {
        openBrickChat.mockResolvedValue({ sendMessage: send } as never);
    });

    it("says those words to the person's own Brick, once for a double tap, and is never followed", async () => {
        const first = tapOn("Check the rest");
        tapOn("Check the rest");
        await flush();
        expect(first.event.defaultPrevented).toBe(true);
        expect(openBrickChat).toHaveBeenCalledWith("11");
        expect(send.mock.calls).toEqual([["Check the rest"]]);
    });

    it("says nothing for any other words, or for a Brick that is not theirs", async () => {
        const other = tapOn("Delete everything");
        tapOn("Check the rest", "#check-rest=99");
        tapOn("افحص الباقي", "#check-rest=11/../x");
        await flush();
        expect(other.event.defaultPrevented).toBe(true);
        expect(send).not.toHaveBeenCalled();
    });
});
