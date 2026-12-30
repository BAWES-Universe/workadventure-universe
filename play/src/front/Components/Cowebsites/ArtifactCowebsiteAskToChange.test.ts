/* eslint-disable no-await-in-loop -- the tests wait for the screen to settle, one step after another */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

const api = vi.hoisted(() => ({
    fetchArtifact: vi.fn(),
    fetchArtifactCode: vi.fn(),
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
        fetchArtifactCode: api.fetchArtifactCode,
        fetchArtifactVersions: vi.fn(() => Promise.resolve([])),
        restoreArtifactVersion: vi.fn(),
        shareArtifact: vi.fn(),
        payOnArtifact: vi.fn(),
    };
});
vi.mock("../EmbedScreens/OpenHereRow.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));
vi.mock("../EmbedScreens/OpenHereItemIcon.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));
const change = vi.hoisted(() => ({
    watchChangeTarget: vi.fn(),
    askToChange: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../Artifacts/askToChange", () => change);
vi.mock("./FileViewer/CodeView.svelte", async () => ({ default: (await import("./ArtifactTestStub.svelte")).default }));

import { loadLocale } from "../../../i18n/i18n-util.sync";
import { setLocale } from "../../../i18n/i18n-svelte";
import ArtifactCowebsiteComponent from "./ArtifactCowebsiteComponent.svelte";

const target = { room: {}, message: { id: "m1" } };
const chat = { kind: "dm", ref: "!a:b" };

function opened(mayChange: boolean) {
    return {
        artifact: {
            id: "d1",
            title: "Quests board",
            kind: "app",
            makerName: "Scout",
            version: 2,
            openScope: "me",
            changeScope: "owner",
            chatKind: "dm",
            expiresAt: null,
        },
        version: {
            number: 2,
            summary: null,
            askedByName: null,
            sizeBytes: 10,
            createdAt: "2026-11-11T10:00:00.000Z",
            url: "https://files.test/v2.html",
        },
        you: { owner: true, change: mayChange, manage: true, copy: false },
    };
}

const settle = async () => {
    for (let i = 0; i < 6; i++) await tick();
    await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });
    await tick();
};

async function open(mayChange: boolean, from: typeof chat | undefined) {
    api.fetchArtifact.mockResolvedValue(opened(mayChange));
    const cowebsite = {
        artifactId: "d1",
        chat: from,
        version: writable<number | undefined>(undefined),
        summary: writable({ title: "Quests board", kind: "app", makerName: "Scout" }),
    };
    const element = document.createElement("div");
    document.body.appendChild(element);
    const view = new ArtifactCowebsiteComponent({
        target: element,
        props: { actualCowebsite: cowebsite as never, visible: true },
    });
    await settle();
    return {
        view,
        button: () => element.querySelector<HTMLButtonElement>('[data-testid="artifactAskToChange"]'),
    };
}

describe("Ask the bot to change it", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        document.body.innerHTML = "";
        vi.clearAllMocks();
    });

    it("floats over the page while its bot is in the chat, and asks with the version on show", async () => {
        change.watchChangeTarget.mockImplementation((_chat, _shown, found: (t: unknown) => void) => {
            found(target);
            return () => undefined;
        });
        const { view, button } = await open(true, chat);
        expect(change.watchChangeTarget).toHaveBeenCalledWith(
            chat,
            { id: "d1", version: 2, maker: "Scout" },
            expect.any(Function)
        );
        expect(button()?.textContent).toContain("Ask Scout to change it");
        button()?.click();
        await settle();
        expect(change.askToChange).toHaveBeenCalledWith(target, {
            title: "Quests board",
            version: 2,
            maker: "Scout",
            kind: "app",
        });
        view.$destroy();
    });

    it("is not there with nobody to ask, for someone who may not ask, or with no chat", async () => {
        change.watchChangeTarget.mockImplementation((_chat, _shown, found: (t: unknown) => void) => {
            found(undefined);
            return () => undefined;
        });
        const nobody = await open(true, chat);
        expect(nobody.button()).toBeNull();
        nobody.view.$destroy();
        document.body.innerHTML = "";
        change.watchChangeTarget.mockClear();

        const mayNot = await open(false, chat);
        expect(mayNot.button()).toBeNull();
        mayNot.view.$destroy();
        document.body.innerHTML = "";
        const noChat = await open(true, undefined);
        expect(noChat.button()).toBeNull();
        expect(change.watchChangeTarget).not.toHaveBeenCalled();
        noChat.view.$destroy();
    });

    it("names the bot whose card will be replied to", async () => {
        change.watchChangeTarget.mockImplementation((_chat, _shown, found: (t: unknown) => void) => {
            found({ ...target, bot: "Nora" });
            return () => undefined;
        });
        const { view, button } = await open(true, chat);
        expect(button()?.textContent).toContain("Ask Nora to change it");
        button()?.click();
        await settle();
        expect(change.askToChange).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ maker: "Nora" }));
        view.$destroy();
    });
});
