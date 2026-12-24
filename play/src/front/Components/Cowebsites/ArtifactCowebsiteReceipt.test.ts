import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { writable } from "svelte/store";

// The tests run Svelte's server build, where onMount does nothing: the window listens for the page's messages on mount.
vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount, onDestroy } = await import("svelte/internal");
    return { ...svelte, onMount, onDestroy };
});

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

const api = vi.hoisted(() => ({
    fetchArtifact: vi.fn(),
    publishArtifact: vi.fn(),
}));
vi.mock("../../Artifacts/ArtifactApi", () => {
    class ArtifactRequestError extends Error {
        constructor(public readonly status: number, public readonly code: string) {
            super(code);
        }
    }
    return {
        ArtifactRequestError,
        artifactLink: (id: string) => `https://play.test/a/${id}`,
        fetchArtifact: api.fetchArtifact,
        fetchArtifactCode: vi.fn(),
        fetchArtifactVersions: vi.fn(() => Promise.resolve([])),
        restoreArtifactVersion: vi.fn(),
        shareArtifact: vi.fn(),
        payOnArtifact: vi.fn(),
        publishArtifact: api.publishArtifact,
    };
});
vi.mock("../EmbedScreens/OpenHereRow.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));
vi.mock("../EmbedScreens/OpenHereItemIcon.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));
// The offer to ask for a change reaches the chat and the game: it has its own tests
vi.mock("../../Artifacts/askToChange", () => ({ watchChangeTarget: () => () => undefined, askToChange: vi.fn() }));
vi.mock("./FileViewer/CodeView.svelte", async () => ({ default: (await import("./ArtifactTestStub.svelte")).default }));

import { loadLocale } from "../../../i18n/i18n-util.sync";
import { setLocale } from "../../../i18n/i18n-svelte";
import ArtifactCowebsiteComponent from "./ArtifactCowebsiteComponent.svelte";

const artifact = (published: { version: number; at: string } | null) => ({
    id: "a1",
    title: "Coffee Club",
    kind: "html",
    makerName: "Nova",
    version: 3,
    openScope: "link",
    changeScope: "owner",
    chatKind: null,
    expiresAt: null,
    published,
});

const opened = {
    artifact: artifact(null),
    version: {
        number: 3,
        summary: null,
        askedByName: null,
        sizeBytes: 10,
        createdAt: "2026-11-11T10:00:00.000Z",
        url: "https://files.test/3",
        urlLifeMs: 300_000,
        urlHasMedia: false,
    },
    you: { owner: true, change: true, manage: true, copy: true },
};

const settle = async () => {
    await vi.advanceTimersByTimeAsync(0);
    await tick();
};

describe("the receipt bar after publishing in the artifact window", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        vi.useRealTimers();
        document.body.innerHTML = "";
        vi.clearAllMocks();
    });

    it("says the page is live in one level row with the Copy link button, with no stray dot between the two lines", async () => {
        vi.useFakeTimers();
        api.fetchArtifact.mockResolvedValue(opened);
        api.publishArtifact.mockResolvedValue(artifact({ version: 3, at: "2026-11-20T09:12:00Z" }));
        const target = document.createElement("div");
        document.body.appendChild(target);
        new ArtifactCowebsiteComponent({
            target,
            props: {
                actualCowebsite: {
                    artifactId: "a1",
                    chat: undefined,
                    version: writable<number | undefined>(undefined),
                    summary: writable({ title: "Coffee Club", kind: "html", makerName: "Nova" }),
                } as never,
                visible: true,
            },
        });
        await settle();
        (target.querySelector('[data-testid="artifactPublishBar"]') as HTMLButtonElement).click();
        await settle();

        const receipt = target.querySelector('[data-testid="artifactReceipt"]') as HTMLElement;
        expect(receipt).not.toBeNull();
        const message = receipt.querySelector('[data-testid="artifactReceiptMessage"]') as HTMLElement;
        // The title and the line under it are two pieces of the message row, so no loose "·" is left in the text
        expect(message.querySelector(".ok")?.textContent?.replace(/\s+/g, " ").trim()).toBe("Your page is live");
        expect(message.querySelector(".receipt-body")?.textContent).toBe("Anyone with the link sees it now.");
        expect(message.textContent).not.toContain("·");
        // Screen readers get a full stop between the two, so they do not read them as one run-on
        expect(message.querySelector('[data-testid="artifactReceiptStop"]')?.textContent).toBe(". ");
        expect(message.textContent?.replace(/\s+/g, " ")).toContain(
            "Your page is live. Anyone with the link sees it now."
        );
        // The message is the receipt's first child, beside the Copy link button
        expect(receipt.firstElementChild).toBe(message);
        expect(receipt.querySelector('[data-testid="artifactReceiptCopy"]')).not.toBeNull();
    });
});
