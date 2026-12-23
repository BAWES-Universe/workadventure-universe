import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

// The Stages already on the map, by area id: their speaker property and name.
const areas = new Map<string, { id: string; properties: unknown[] }>();

vi.mock("../../../../Phaser/Game/GameManager", () => ({
    gameManager: {
        tryGetCurrentGameScene: () => ({
            getGameMap: () => ({ getGameMapAreas: () => ({ getAreas: () => areas }) }),
        }),
    },
}));
vi.mock("../../../../Stores/UserInputStore", async () => {
    const { writable } = await import("svelte/store");
    return { inputFormFocusStore: writable(false) };
});
vi.mock("../../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    const text = (value: string) => () => value;
    const LL = readable({
        mapEditor: {
            properties: {
                chatEnabled: text("Associate a dedicated chat channel"),
                speakerMegaphone: {
                    label: text("Stage"),
                    pairingNote: text("People in its Audience see and hear whoever is here."),
                    otherStage: ({ name }: { name: string }) => `This map already has a Stage: ${name}.`,
                    watchIt: text("Should people here watch it?"),
                    makeAudience: text("Make this an Audience"),
                    nameLabel: text("Name"),
                    namePlaceholder: text("MainStage"),
                    nameTaken: ({ name }: { name: string }) => `A Stage called ${name} already exists.`,
                    nameEmpty: text("Give this Stage a name."),
                    seeAttendees: text("See the audience's cameras"),
                    seeAttendeesHelp: text(
                        "Speakers see the people in the audience who have their camera on. They don't hear them. The audience is told."
                    ),
                },
            },
        },
        form: { optional: text("Optional") },
    });
    return { LL, default: LL };
});

import SpeakerMegaphonePropertyEditor from "../SpeakerMegaphonePropertyEditor.svelte";

function stage(areaId: string, name: string) {
    areas.set(areaId, {
        id: areaId,
        properties: [{ id: `${areaId}-stage`, type: "speakerMegaphone", name, chatEnabled: false }],
    });
}

describe("the Stage name field", () => {
    let target: HTMLElement;
    let editor: SpeakerMegaphonePropertyEditor | undefined;
    let changes: number;
    const property = { id: "mine", type: "speakerMegaphone" as const, name: "MySpeakerZone2", chatEnabled: false };

    beforeEach(() => {
        areas.clear();
        stage("hall", "Main Stage");
        target = document.createElement("div");
        document.body.appendChild(target);
        changes = 0;
        editor = new SpeakerMegaphonePropertyEditor({ target, props: { property: { ...property } } });
        editor.$on("change", () => changes++);
    });

    afterEach(() => {
        editor?.$destroy();
        editor = undefined;
        target.remove();
    });

    async function type(value: string): Promise<HTMLInputElement> {
        const input = target.querySelector<HTMLInputElement>("input#tabLink");
        if (!input) throw new Error("no name field");
        input.value = value;
        input.dispatchEvent(new Event("input"));
        input.dispatchEvent(new Event("change"));
        await tick();
        return input;
    }

    it("keeps spaces, capitals and Arabic as typed", async () => {
        expect((await type("  Keynote Hall ")).value).toBe("Keynote Hall");
        expect((await type("المسرح الرئيسي")).value).toBe("المسرح الرئيسي");
        expect(changes).toBe(2);
        expect(target.textContent).not.toContain("already exists");
    });

    it.each(["Main Stage", "main stage", "MAINSTAGE", "Main-Stage"])(
        "refuses %s next to a Stage called Main Stage, and saves nothing",
        async (name) => {
            await type(name);
            expect(target.textContent).toContain("A Stage called Main Stage already exists.");
            expect(changes).toBe(0);
        }
    );

    it("refuses an empty name", async () => {
        await type("   ");
        expect(target.textContent).toContain("Give this Stage a name.");
        expect(changes).toBe(0);
    });

    it("lets the Stage keep its own name", async () => {
        areas.set("mine-area", {
            id: "mine-area",
            properties: [{ ...property, name: "Main Stage 2" }],
        });
        await type("Main Stage 2");
        expect(changes).toBe(1);
    });

    it("puts the last saved name back when the chat switch changes after a refused name", async () => {
        const input = await type("main stage");
        const chat = target.querySelector<HTMLInputElement>("input#chatEnabled");
        chat?.click();
        await tick();
        expect(input.value).toBe("MySpeakerZone2");
        expect(target.textContent).not.toContain("already exists");
        expect(changes).toBe(1);
    });

    it("takes the saved name from a new copy of the property (an undo while the page is open)", async () => {
        await type("Keynote");
        editor?.$set({ property: { ...property, name: "After Undo" } });
        await tick();
        const input = await type("main stage");
        target.querySelector<HTMLInputElement>("input#chatEnabled")?.click();
        await tick();
        expect(input.value).toBe("After Undo");
    });

    it('shows the saved "See the audience\'s cameras" from a new copy of the property (an undo while the page is open)', async () => {
        const seeSwitch = () => target.querySelector('[data-testid="seeAttendees"]')?.getAttribute("aria-checked");
        expect(seeSwitch()).toBe("false");
        editor?.$set({ property: { ...property, seeAttendees: true } });
        await tick();
        expect(seeSwitch()).toBe("true");
        editor?.$set({ property: { ...property } });
        await tick();
        expect(seeSwitch()).toBe("false");
    });

    it('turns "See the audience\'s cameras" on and off from its switch', async () => {
        const input = () => target.querySelector<HTMLInputElement>("input#seeAttendees");
        const seeSwitch = () => target.querySelector('[data-testid="seeAttendees"]')?.getAttribute("aria-checked");
        input()?.click();
        await tick();
        expect(seeSwitch()).toBe("true");
        expect(changes).toBe(1);
        input()?.click();
        await tick();
        expect(seeSwitch()).toBe("false");
        expect(changes).toBe(2);
    });

    const offer = () => target.querySelector('[data-testid="speaker-other-stage"]');

    // The page as it opens on an area of the map that holds this Stage.
    async function openOnMap(name: string): Promise<string[]> {
        areas.set("seats", { id: "seats", properties: [{ ...property, name }] });
        editor?.$destroy();
        editor = new SpeakerMegaphonePropertyEditor({ target, props: { property: { ...property, name } } });
        const asked: string[] = [];
        editor.$on("makeAudience", (event: CustomEvent<string>) => asked.push(event.detail));
        await tick();
        return asked;
    }

    it("offers to make a second, unnamed Stage an Audience of the first", async () => {
        const asked = await openOnMap("MySpeakerZone2");
        expect(offer()?.textContent).toContain("This map already has a Stage: Main Stage.");
        target.querySelector<HTMLButtonElement>('[data-testid="speaker-make-audience"]')?.click();
        expect(asked).toEqual(["hall"]);
    });

    it("does not offer it once the Stage has a name of its own, or an Audience points at it", async () => {
        await openOnMap("Keynote");
        expect(offer()).toBeNull();
        areas.set("chairs", {
            id: "chairs",
            properties: [{ id: "a", type: "listenerMegaphone", speakerZoneName: "seats" }],
        });
        await openOnMap("MySpeakerZone2");
        expect(offer()).toBeNull();
    });
});
