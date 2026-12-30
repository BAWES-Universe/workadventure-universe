import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The tests run Svelte's server build, where onMount does nothing; the screens need the browser one
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));

const mocks = vi.hoisted(() => ({ fetchCompanionList: vi.fn(), changeCompanion: vi.fn() }));

vi.mock("../../../Phaser/Game/GameManager", () => ({ gameManager: { canResumeGame: true } }));
vi.mock("../../../Phaser/Login/SelectCompanionScene", () => ({ SelectCompanionSceneName: "SelectCompanionScene" }));
vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: { getCompanionTextureId: () => "parrot" },
}));
vi.mock("../../../Administration/AnalyticsClient", () => ({ analyticsClient: { selectCompanion: vi.fn() } }));
vi.mock("../../Woka/WokaData", () => ({
    fetchCompanionList: mocks.fetchCompanionList,
    getWokaTextureUrl: (url: string) => url,
}));
vi.mock("../../You/saveChange", () => ({ changeCompanion: mocks.changeCompanion }));
vi.mock("../../Join/MyWoka.svelte", async () => await import("../../RoomScreen/tests/Nothing.svelte"));
vi.mock("../../Join/SheetSprite.svelte", async () => await import("../../RoomScreen/tests/Nothing.svelte"));
vi.mock("../../../../i18n/i18n-svelte", async () => (await import("../../Woka/tests/i18nStub")).i18nStub);

import SelectCompanionScene from "../SelectCompanionScene.svelte";
import { settle, stubBrowser } from "../../Woka/tests/i18nStub";

const pet = (id: string) => ({ id, name: id, url: `/${id}.png` });
const listA = [{ name: "Pets", position: 0, textures: [pet("dog")] }];
const listB = [{ name: "Pets", position: 0, textures: [pet("dog"), pet("parrot")] }];

/** A list request whose answer the test sends when it wants to. */
function pending() {
    let answer: (list: unknown) => void = () => undefined;
    mocks.fetchCompanionList.mockReturnValueOnce(
        new Promise((resolve) => {
            answer = resolve;
        })
    );
    return (list: unknown) => answer(list);
}

describe("the companion screen opened in the room", () => {
    let screens: SelectCompanionScene[] = [];
    let target: HTMLElement;

    function open() {
        const screen = new SelectCompanionScene({ target, props: { game: {} as never, inRoom: true } });
        screens.push(screen);
        return screen;
    }

    beforeEach(() => {
        stubBrowser();
        window.matchMedia = (() => ({ matches: false })) as unknown as typeof window.matchMedia;
        vi.clearAllMocks();
        mocks.changeCompanion.mockResolvedValue("saved");
        target = document.createElement("div");
        document.body.appendChild(target);
    });

    afterEach(() => {
        screens.forEach((screen) => screen.$destroy());
        screens = [];
        target.remove();
    });

    it.each(["the closed screen's answer first", "the open screen's answer first"])(
        "keeps to its own list when an earlier screen's request is still out: %s",
        async (order) => {
            const answerA = pending();
            const first = open();
            await settle();
            first.$destroy();
            screens = [];
            target.innerHTML = "";

            const answerB = pending();
            open();
            await settle();
            if (order === "the closed screen's answer first") {
                answerA(listA);
                await settle();
                // Its own list is not in yet: there is nothing to save
                target.querySelector<HTMLElement>(".selectCompanionSceneFormSubmit")?.click();
                expect(mocks.changeCompanion).not.toHaveBeenCalled();
                answerB(listB);
            } else {
                answerB(listB);
                await settle();
                answerA(listA);
            }
            await settle();

            expect(target.querySelector("#companion-parrot")?.getAttribute("aria-checked")).toBe("true");
            target.querySelector<HTMLElement>(".selectCompanionSceneFormSubmit")?.click();
            await settle();
            expect(mocks.changeCompanion).toHaveBeenCalledWith("parrot");
        }
    );
});
