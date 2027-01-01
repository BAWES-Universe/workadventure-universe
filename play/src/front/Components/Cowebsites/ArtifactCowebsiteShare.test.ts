/* eslint-disable no-await-in-loop -- the tests wait for the screen to settle, one step after another */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, writable } from "svelte/store";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

const api = vi.hoisted(() => ({ fetchArtifact: vi.fn(), publishArtifact: vi.fn(), unpublishArtifact: vi.fn() }));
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
        publishArtifact: api.publishArtifact,
        unpublishArtifact: api.unpublishArtifact,
        fetchArtifactCode: vi.fn().mockResolvedValue({ version: { number: 2 }, content: "# Notes" }),
        fetchArtifactVersions: vi.fn(() => Promise.resolve([])),
        fetchArtifactPicture: vi.fn(() => Promise.resolve({ picture: null, createdAt: "today" })),
        post: vi.fn(() => Promise.resolve({ teams: [] })),
        restoreArtifactVersion: vi.fn(),
        shareArtifact: vi.fn(),
        payOnArtifact: vi.fn(),
    };
});
const discover = vi.hoisted(() => ({ forget: vi.fn(), turnOff: vi.fn() }));
vi.mock("../../Artifacts/Discover/shareState", async () => {
    const { readable } = await import("svelte/store");
    return {
        discoverShare: () => ({
            ...readable({ status: undefined, shelves: [] }),
            connect: vi.fn(),
            read: vi.fn(),
            save: vi.fn(),
            turnOff: discover.turnOff,
            shelves: vi.fn(),
            turnOnNext: vi.fn(),
            forget: discover.forget,
        }),
    };
});
vi.mock("../EmbedScreens/OpenHereRow.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));
vi.mock("../EmbedScreens/OpenHereItemIcon.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));
vi.mock("./FileViewer/CodeView.svelte", async () => ({ default: (await import("./ArtifactTestStub.svelte")).default }));

import { loadLocale } from "../../../i18n/i18n-util.sync";
import { setLocale } from "../../../i18n/i18n-svelte";
import { shareRequest } from "../../Artifacts/Share/open";
import ArtifactCowebsiteComponent from "./ArtifactCowebsiteComponent.svelte";

const artifact = (published: { version: number; at: string } | null) => ({
    id: "d1",
    title: "Calendar notes",
    kind: "markdown",
    makerName: "Nudge Brick",
    version: 2,
    openScope: "link",
    changeScope: "owner",
    chatKind: null,
    expiresAt: null,
    published,
});
const opened = {
    artifact: artifact(null),
    version: {
        number: 2,
        summary: null,
        askedByName: null,
        sizeBytes: 10,
        createdAt: "2026-11-11T10:00:00.000Z",
        url: null,
    },
    you: { owner: true, change: true, manage: true, copy: true },
};

const settle = async () => {
    for (let i = 0; i < 8; i++) {
        await new Promise((resolve) => {
            setTimeout(resolve, 0);
        });
        await tick();
    }
};
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function mount() {
    const target = document.createElement("div");
    document.body.appendChild(target);
    return new ArtifactCowebsiteComponent({
        target,
        props: {
            actualCowebsite: {
                artifactId: "d1",
                chat: undefined,
                version: writable<number | undefined>(undefined),
                summary: writable({ title: "Calendar notes", kind: "markdown", makerName: "Nudge Brick" }),
            } as never,
            visible: true,
        },
    });
}

/** What reached a clipboard that accepts text it is still waiting for. */
function clipboard() {
    const written: Promise<Blob>[] = [];
    vi.stubGlobal(
        "ClipboardItem",
        class {
            constructor(readonly items: Record<string, Promise<Blob>>) {}
        }
    );
    const write = vi.fn(async ([item]: { items: Record<string, Promise<Blob>> }[]) => {
        await item.items["text/plain"];
        written.push(item.items["text/plain"]);
    });
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write, writeText } });
    return { write, writeText, written };
}

describe("Share in the artifact window", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        discover.turnOff.mockResolvedValue(true);
    });
    afterEach(() => {
        document.body.replaceChildren();
        shareRequest.set(undefined);
        vi.clearAllMocks();
        vi.unstubAllGlobals();
        Reflect.deleteProperty(navigator, "clipboard");
    });

    it("takes nothing back and publishes nothing while Discover cannot be confirmed off", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        // Its status was never read, and Orbit does not confirm the Off
        discover.turnOff.mockResolvedValue(false);
        api.fetchArtifact.mockResolvedValue({
            ...opened,
            artifact: artifact({ version: 2, at: "2026-12-20T09:12:00Z" }),
        });
        shareRequest.set("d1");
        const view = mount();
        await settle();
        byId("shareAccess")?.click();
        await settle();
        byId("artifactOpenJustYou")?.click();
        await settle();
        byId("shareStopYes")?.click();
        await settle();
        expect(discover.turnOff).toHaveBeenCalled();
        expect(api.unpublishArtifact).not.toHaveBeenCalled();
        expect(byId("shareFailed")).not.toBeNull();
        view.$destroy();
        document.body.replaceChildren();

        api.fetchArtifact.mockResolvedValue(opened);
        shareRequest.set("d1");
        const unpublished = mount();
        await settle();
        byId("artifactPublish")?.click();
        await settle();
        expect(api.publishArtifact).not.toHaveBeenCalled();
        unpublished.$destroy();
        warn.mockRestore();
    });

    it("starts the copy inside the tap on Publish and copy link, and drops an earlier wish to be listed", async () => {
        const { write, writeText, written } = clipboard();
        api.fetchArtifact.mockResolvedValue(opened);
        let publish: (value: object) => void = () => undefined;
        api.publishArtifact.mockReturnValue(
            new Promise((resolve) => {
                publish = resolve;
            })
        );
        shareRequest.set("d1");
        const view = mount();
        await settle();
        byId("artifactPublish")?.click();
        // Asked for in the tap itself, before anything was answered
        expect(write).toHaveBeenCalledOnce();
        expect(discover.forget).toHaveBeenCalled();
        await settle();
        expect(written).toHaveLength(0);
        publish(artifact({ version: 2, at: "2026-12-20T09:12:00Z" }));
        await settle();
        expect(written).toHaveLength(1);
        expect(writeText).not.toHaveBeenCalled();
        expect(byId("artifactLinkCopied")).not.toBeNull();
        view.$destroy();
    });

    it("copies nothing when the publish fails", async () => {
        const { writeText, written } = clipboard();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        api.fetchArtifact.mockResolvedValue(opened);
        api.publishArtifact.mockRejectedValue(new Error("offline"));
        shareRequest.set("d1");
        const view = mount();
        await settle();
        byId("artifactPublish")?.click();
        await settle();
        expect(written).toHaveLength(0);
        expect(writeText).not.toHaveBeenCalled();
        expect(byId("artifactLinkCopied")).toBeNull();
        expect(byId("shareFailed")).not.toBeNull();
        view.$destroy();
        warn.mockRestore();
    });

    it("does not keep a request to open Share that it could not answer", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        api.fetchArtifact.mockRejectedValue(new Error("offline"));
        shareRequest.set("d1");
        const failed = mount();
        await settle();
        expect(get(shareRequest)).toBeUndefined();
        failed.$destroy();
        // Closed before it had loaded
        api.fetchArtifact.mockReturnValue(
            new Promise(() => {
                // Never answers
            })
        );
        shareRequest.set("d1");
        mount().$destroy();
        expect(get(shareRequest)).toBeUndefined();
        warn.mockRestore();
    });
});
