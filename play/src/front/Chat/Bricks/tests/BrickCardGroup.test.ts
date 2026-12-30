import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({
    getBrickCardChoices: vi.fn<(brickId: string) => Promise<unknown>>(),
    saveBrickCard: vi.fn<(brickId: string, card: unknown) => Promise<unknown>>(),
}));
// The tests run Svelte's server build; the group reads when it is opened.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../../Artifacts/openArtifact", () => ({ openArtifactFromLink: vi.fn() }));

import { artifactSharingChanged } from "../../../Artifacts/artifactSharing";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { settle } from "../../../Components/Woka/tests/i18nStub";
import BrickCardGroup from "../BrickCardGroup.svelte";

const choices = (shared: string) => ({
    tryFirst: null,
    work: [],
    pieces: [{ id: "a", title: "Night loop", kind: "app", shared }],
});

describe("On its card", () => {
    let target: HTMLElement;
    let component: BrickCardGroup | undefined;

    const byId = <T extends HTMLElement>(testId: string) => target.querySelector<T>(`[data-testid="${testId}"]`);

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });

    beforeEach(() => {
        game.getBrickCardChoices.mockReset();
        game.saveBrickCard.mockReset();
        target = document.createElement("div");
        document.body.appendChild(target);
    });

    afterEach(() => {
        component?.$destroy();
        target.remove();
    });

    it("reads the pieces again when a save is refused, so what changed is seen before the next one", async () => {
        game.getBrickCardChoices.mockResolvedValueOnce(choices("public")).mockResolvedValueOnce(choices("link"));
        game.saveBrickCard.mockRejectedValueOnce(Object.assign(new Error("no"), { status: 422 }));
        component = new BrickCardGroup({
            target,
            props: { brickId: "brick", name: "Nora", open: true, onToggle: () => {} },
        });
        await settle();
        byId<HTMLInputElement>("cardPick")?.click();
        await settle();
        expect(byId("cardLinkWarning")).toBeNull();
        byId("cardSave")?.click();
        await settle();
        expect(game.saveBrickCard).toHaveBeenLastCalledWith("brick", {
            tryFirst: null,
            work: ["a"],
            seenPublic: ["a"],
        });
        expect(game.getBrickCardChoices).toHaveBeenCalledTimes(2);
        expect(byId("cardLinkWarning")).not.toBeNull();

        game.saveBrickCard.mockResolvedValueOnce({ ok: true });
        byId("cardSave")?.click();
        await settle();
        expect(game.saveBrickCard).toHaveBeenLastCalledWith("brick", {
            tryFirst: null,
            work: ["a"],
            seenPublic: [],
        });
    });

    it("looks again after something was published, keeping what was typed", async () => {
        game.getBrickCardChoices.mockResolvedValueOnce(choices("private")).mockResolvedValueOnce(choices("public"));
        component = new BrickCardGroup({
            target,
            props: { brickId: "brick", name: "Nora", open: true, onToggle: () => {} },
        });
        await settle();
        const typed = byId<HTMLInputElement>("cardTryFirst");
        if (typed) typed.value = "Make a loop";
        typed?.dispatchEvent(new Event("input"));
        expect(byId("cardPublishFirst")).not.toBeNull();
        artifactSharingChanged();
        await settle();
        expect(byId("cardPublishFirst")).toBeNull();
        expect(byId("cardPick")).not.toBeNull();
        expect(byId<HTMLInputElement>("cardTryFirst")?.value).toBe("Make a loop");
    });

    it("does not call an edit saved that was made while the save was on its way", async () => {
        game.getBrickCardChoices.mockResolvedValue(choices("public"));
        let done: () => void = () => {};
        game.saveBrickCard.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    done = resolve;
                })
        );
        component = new BrickCardGroup({
            target,
            props: { brickId: "brick", name: "Nora", open: true, onToggle: () => {} },
        });
        await settle();
        byId("cardSave")?.click();
        byId<HTMLInputElement>("cardPick")?.click();
        done();
        await settle();
        expect(target.textContent).not.toContain("Saved");
    });
});
