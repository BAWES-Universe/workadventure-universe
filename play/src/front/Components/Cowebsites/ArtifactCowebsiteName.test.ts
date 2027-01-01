/* eslint-disable no-await-in-loop -- the tests wait for the screen to settle, one step after another */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

const api = vi.hoisted(() => ({
    fetchArtifact: vi.fn(),
    shareArtifact: vi.fn(),
    fetchArtifactVersions: vi.fn(() => Promise.resolve([] as unknown[])),
}));
vi.mock("../../Artifacts/ArtifactApi", () => {
    class ArtifactRequestError extends Error {
        constructor(public readonly status: number, public readonly code: string) {
            super(code);
        }
    }
    return {
        ArtifactRequestError,
        artifactLink: (id: string) => `https://orbit.test/a/${id}`,
        fetchArtifact: api.fetchArtifact,
        fetchArtifactCode: vi.fn(() => Promise.resolve({ version: { number: 2 }, content: "# Trip\n" })),
        fetchArtifactVersions: api.fetchArtifactVersions,
        restoreArtifactVersion: vi.fn(),
        shareArtifact: api.shareArtifact,
        // One tap on "Anyone with the link" publishes too: it stays on its way here
        publishArtifact: vi.fn(
            () =>
                new Promise<never>(() => {
                    // Never answers
                })
        ),
        payOnArtifact: vi.fn(),
    };
});
// Nothing about Discover is read or saved here
vi.mock("../../Artifacts/Discover/shareState", async () => {
    const { readable } = await import("svelte/store");
    return {
        discoverShare: () => ({
            ...readable({ status: undefined, shelves: [] }),
            connect: vi.fn(),
            read: vi.fn(),
            save: vi.fn(),
            turnOff: vi.fn(() => Promise.resolve(true)),
            shelves: vi.fn(),
            turnOnNext: vi.fn(),
            forget: vi.fn(),
        }),
    };
});
vi.mock("../EmbedScreens/OpenHereItemIcon.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));
vi.mock("./FileViewer/CodeView.svelte", async () => ({ default: (await import("./ArtifactTestStub.svelte")).default }));

import { loadLocale } from "../../../i18n/i18n-util.sync";
import { setLocale } from "../../../i18n/i18n-svelte";
import ArtifactCowebsiteComponent from "./ArtifactCowebsiteComponent.svelte";

const artifact = (over: Record<string, unknown> = {}) => ({
    id: "d1",
    title: "Dubai trip",
    kind: "markdown",
    makerName: "Brick",
    owner: { name: "AH(Melon)" },
    version: 2,
    openScope: "link",
    changeScope: "owner",
    chatKind: null,
    expiresAt: null,
    published: { version: 2, at: "2026-11-20T09:12:00.000Z" },
    ...over,
});

const settle = async () => {
    for (let i = 0; i < 6; i++) await tick();
    await Promise.resolve();
    await tick();
};

async function open(over: Record<string, unknown> = {}, owner = true) {
    api.fetchArtifact.mockResolvedValue({
        artifact: artifact(over),
        version: {
            number: 2,
            summary: null,
            askedByName: null,
            sizeBytes: 10,
            createdAt: "2026-11-11T10:00:00.000Z",
            url: null,
        },
        you: { owner, change: owner, manage: owner, copy: owner },
    });
    const target = document.createElement("div");
    document.body.appendChild(target);
    const view = new ArtifactCowebsiteComponent({
        target,
        props: {
            actualCowebsite: {
                artifactId: "d1",
                chat: undefined,
                version: writable<number | undefined>(undefined),
                summary: writable({ title: "Dubai trip", kind: "markdown", makerName: "Brick" }),
            } as never,
            visible: true,
        },
    });
    await settle();
    return { target, view };
}

const byId = (target: HTMLElement, testId: string) => target.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const words = (element: Element | null) => element?.textContent?.replace(/\s+/g, " ").trim() ?? "";

async function share(target: HTMLElement) {
    byId(target, "artifactShare")?.click();
    await settle();
}

describe("whose page it is, in the artifact window (game #1816)", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        document.body.innerHTML = "";
        vi.clearAllMocks();
    });

    it("says 'you' to its owner and names them to anyone else, with the Brick", async () => {
        const mine = await open();
        expect(words(mine.target.querySelector(".open-here-row small"))).toContain("By you with Brick");
        mine.view.$destroy();
        document.body.innerHTML = "";

        const theirs = await open({}, false);
        expect(words(theirs.target.querySelector(".open-here-row small"))).toContain("By AH(Melon) with Brick");
        theirs.view.$destroy();
    });

    it('says "Brick" after the Brick\'s name beside each change not published yet', async () => {
        const change = { summary: null, sizeBytes: 10, createdAt: "2026-11-21T10:00:00.000Z", url: null };
        api.fetchArtifactVersions.mockResolvedValue([
            { ...change, number: 1, askedByName: "Sara" },
            { ...change, number: 2, askedByName: null },
        ]);
        const { target, view } = await open({
            makerName: "Midas",
            published: { version: 0, at: "2026-11-20T09:12:00.000Z" },
        });
        byId(target, "artifactPublishBar")?.click();
        await settle();
        const rows = [...target.querySelectorAll('[data-testid="artifactChangeRow"] small')].map(words);
        expect(rows).toEqual(["Midas Brick made it when Sara asked", "Midas Brick made it"]);
        view.$destroy();
    });

    it("asks nothing about names in Share: that is one setting on Orbit's Sharing page", async () => {
        const { target, view } = await open({ openScope: "chat", published: null });
        await share(target);
        api.shareArtifact.mockResolvedValue(artifact({ published: null }));
        byId(target, "shareAccess")?.click();
        await settle();
        byId(target, "artifactOpenLink")?.click();
        await settle();
        expect(api.shareArtifact).toHaveBeenCalledWith("d1", { openScope: "link" }, undefined);
        expect(target.querySelector('[role="switch"]')).toBeNull();
        expect(words(byId(target, "artifactPanel"))).not.toContain("my name");
        view.$destroy();
    });
});
