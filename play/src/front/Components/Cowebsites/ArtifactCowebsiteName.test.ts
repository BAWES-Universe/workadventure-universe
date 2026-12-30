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
        fetchArtifactVersions: vi.fn(() => Promise.resolve([])),
        restoreArtifactVersion: vi.fn(),
        shareArtifact: api.shareArtifact,
        payOnArtifact: vi.fn(),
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
    nameOnLink: true,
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

    it("lets the owner take their name off the link and put it back", async () => {
        const { target, view } = await open();
        await share(target);
        const choice = () => byId(target, "artifactNameOnLink");
        expect(choice()?.getAttribute("aria-checked")).toBe("true");
        expect(words(choice())).toBe("Show my namePeople with the link see “By AH(Melon) with Brick”");

        api.shareArtifact.mockResolvedValue(artifact({ nameOnLink: false }));
        choice()?.click();
        await settle();
        expect(api.shareArtifact).toHaveBeenCalledWith("d1", { nameOnLink: false }, undefined);
        expect(choice()?.getAttribute("aria-checked")).toBe("false");
        expect(words(choice())).toBe("Show my nameOnly people inside Universe see your name");

        api.shareArtifact.mockResolvedValue(artifact({ nameOnLink: true }));
        choice()?.click();
        await settle();
        expect(api.shareArtifact).toHaveBeenLastCalledWith("d1", { nameOnLink: true }, undefined);
        expect(choice()?.getAttribute("aria-checked")).toBe("true");
        view.$destroy();
    });

    it("quotes the public name Orbit sends, not the account's, and offers nothing when there is none", async () => {
        const chosen = await open({ linkName: "Melon Studio" });
        await share(chosen.target);
        expect(words(byId(chosen.target, "artifactNameOnLink"))).toBe(
            "Show my namePeople with the link see “By Melon Studio with Brick”"
        );
        chosen.view.$destroy();
        document.body.innerHTML = "";

        const none = await open({ linkName: null });
        await share(none.target);
        expect(byId(none.target, "artifactNameOnLink")).toBeNull();
        none.view.$destroy();
    });

    it("stays as it was, and says so, when the choice can't be saved", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const { target, view } = await open({ nameOnLink: false });
        await share(target);
        api.shareArtifact.mockRejectedValue(new Error("offline"));
        byId(target, "artifactNameOnLink")?.click();
        await settle();
        expect(byId(target, "artifactNameOnLink")?.getAttribute("aria-checked")).toBe("false");
        expect(byId(target, "artifactShareFailed")).not.toBeNull();
        view.$destroy();
    });

    it("sends the name the first time the owner shares it by link, and waits for it to be saved", async () => {
        const { target, view } = await open({ openScope: "chat", published: null, nameOnLink: null });
        await share(target);
        api.shareArtifact.mockResolvedValue(artifact({ published: null, nameOnLink: true }));
        byId(target, "artifactOpenLink")?.click();
        await settle();
        expect(api.shareArtifact).toHaveBeenCalledWith("d1", { openScope: "link", nameOnLink: true }, undefined);
        expect(byId(target, "artifactNameOnLink")?.getAttribute("aria-checked")).toBe("true");
        view.$destroy();
    });

    it("sends no name for a link that was already open, or when there is none to show", async () => {
        const already = await open({ nameOnLink: null });
        await share(already.target);
        // Already open by its link: off until its owner turns it on
        expect(byId(already.target, "artifactNameOnLink")?.getAttribute("aria-checked")).toBe("false");
        already.view.$destroy();
        document.body.innerHTML = "";

        // A page published before shows again the moment its link opens: nothing is offered for it either
        const published = { version: 1, at: "2026-11-20T09:12:00.000Z" };
        for (const over of [{ owner: null }, { owner: { name: "melon@example.com" } }, { published }]) {
            const { target, view } = await open({ openScope: "chat", published: null, nameOnLink: null, ...over });
            await share(target);
            api.shareArtifact.mockResolvedValue(artifact({ published: null, nameOnLink: null, ...over }));
            byId(target, "artifactOpenLink")?.click();
            await settle();
            expect(api.shareArtifact).toHaveBeenLastCalledWith("d1", { openScope: "link" }, undefined);
            view.$destroy();
            document.body.innerHTML = "";
        }
    });

    it("lets nothing overtake the choice while it is being saved", async () => {
        const { target, view } = await open({ published: { version: 1, at: "2026-11-20T09:12:00.000Z" } });
        await share(target);
        let saved: (value: unknown) => void = () => undefined;
        api.shareArtifact.mockReturnValue(
            new Promise((resolve) => {
                saved = resolve;
            })
        );
        const choice = byId(target, "artifactNameOnLink");
        choice?.click();
        await settle();
        // Still in the tab order, so the keyboard stays where it was
        expect(choice?.getAttribute("aria-disabled")).toBe("true");
        expect(choice?.hasAttribute("disabled")).toBe(false);
        expect(byId(target, "artifactOpenLink")?.hasAttribute("disabled")).toBe(true);
        choice?.click();
        expect(api.shareArtifact).toHaveBeenCalledOnce();
        saved(artifact({ nameOnLink: false }));
        await settle();
        expect(byId(target, "artifactOpenLink")?.hasAttribute("disabled")).toBe(false);
        view.$destroy();
    });

    it("offers no such choice where it would do nothing", async () => {
        for (const over of [
            // Not open by a link
            { openScope: "chat", published: null },
            // An Orbit that does not have the choice yet
            { nameOnLink: undefined },
            // Nobody to name, or a name that reads as an email address, which the link never shows
            { owner: null },
            { owner: { name: "melon@example.com" } },
        ]) {
            const { target, view } = await open(over);
            await share(target);
            expect(byId(target, "artifactNameOnLink"), JSON.stringify(over)).toBeNull();
            view.$destroy();
            document.body.innerHTML = "";
        }
    });
});
