/** What the Share panel is given by the window, for tests: a published creation its maker is looking at. */
import { vi } from "vitest";
import type { ShareActions, ShareModel } from "./model";

export const model = (over: Partial<ShareModel> = {}): ShareModel => ({
    id: "summer",
    chat: undefined,
    title: "Summer meetup",
    pictureVersion: 2,
    sharedChoices: 0,
    credit: "By you with Brick",
    makerName: "Brick",
    shownVersion: 2,
    latest: 2,
    isLatest: true,
    openScope: "link",
    publication: { kind: "published", version: 2, at: "2026-12-12T09:00:00Z", changes: false },
    linkOpens: true,
    link: "https://orbit.test/a/summer",
    inItsChat: false,
    peopleHere: [],
    justYouHelp: "",
    compact: false,
    publishedWhen: "today 9:00 AM",
    busy: false,
    publishing: false,
    failed: undefined,
    copied: "no",
    canShare: false,
    ...over,
});

export const actions = (): ShareActions => ({
    close: vi.fn(),
    setAccess: vi.fn(),
    stop: vi.fn().mockResolvedValue(true),
    publishAndCopy: vi.fn(),
    publish: vi.fn(),
    copyLink: vi.fn(),
    shareLink: vi.fn(),
    backToLatest: vi.fn(),
    listOnDiscover: vi.fn(),
    seeOnDiscover: vi.fn(),
    seeInLibrary: vi.fn(),
    pictureSaved: vi.fn(),
    askBrick: undefined,
});
