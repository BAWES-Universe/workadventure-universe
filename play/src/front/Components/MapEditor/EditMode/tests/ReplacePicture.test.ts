import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get } from "svelte/store";
import type { EntityPrefab } from "@workadventure/map-editor";

vi.mock("../../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    // Every text is its own key, so the page renders without the real translations
    const texts = (path: string): unknown =>
        new Proxy(() => path, {
            get: (_target, key) => texts(`${path}.${String(key)}`),
        });
    const LL = readable(texts("LL"));
    return { LL, default: LL };
});
vi.mock("../../../../Stores/MapEditorStore", async () => {
    const { writable } = await import("svelte/store");
    return { mapEditorReplaceCustomEntityPictureEventStore: writable(undefined) };
});

import { mapEditorReplaceCustomEntityPictureEventStore } from "../../../../Stores/MapEditorStore";
import ReplacePicture from "../ReplacePicture.svelte";
import { fileNameOf, replaceMessage } from "../replacePicture";

const picture = {
    id: "lamp",
    name: "Lamp",
    imagePath: "https://maps.example.test/assets/entities/0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0-lamp.png",
    direction: "Down",
    color: "",
} as unknown as EntityPrefab;

const settle = async () => {
    await new Promise((resolve) => {
        setTimeout(resolve, 0);
    });
    await tick();
};

describe("Replace the picture", () => {
    let target: HTMLElement;
    let page: ReplacePicture | undefined;

    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
        mapEditorReplaceCustomEntityPictureEventStore.set(undefined);
        URL.createObjectURL = vi.fn(() => "blob:new");
        URL.revokeObjectURL = vi.fn();
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.resolve(new Response(new Uint8Array([7]))))
        );
    });

    afterEach(() => {
        page?.$destroy();
        page = undefined;
        target.remove();
        vi.unstubAllGlobals();
    });

    function load(img: HTMLImageElement | null, width: number, height: number) {
        if (!img) throw new Error("no picture");
        Object.defineProperty(img, "naturalWidth", { value: width, configurable: true });
        Object.defineProperty(img, "naturalHeight", { value: height, configurable: true });
        img.dispatchEvent(new Event("load"));
    }

    async function open(width: number, height: number) {
        page = new ReplacePicture({
            target,
            props: {
                pictures: [picture],
                loadPlacedIn: () =>
                    Promise.resolve([
                        { name: "Lobby", count: 1, thisRoom: true },
                        { name: "Lounge", count: 2, thisRoom: false },
                    ]),
            },
        });
        await settle();
        load(target.querySelector("figure .em-box img"), 64, 96);
        const input = target.querySelector<HTMLInputElement>('[data-testid="replace-file"]');
        if (!input) throw new Error("no file input");
        const file = new File([new Uint8Array([1, 2])], "new lamp.png", { type: "image/png" });
        // jsdom's File has no arrayBuffer
        file.arrayBuffer = () => Promise.resolve(new Uint8Array([1, 2]).buffer);
        Object.defineProperty(input, "files", { value: { item: () => file } });
        input.dispatchEvent(new Event("change"));
        await tick();
        load(target.querySelector(".em-new img"), width, height);
        await tick();
    }

    const confirm = () => {
        const button = target.querySelector<HTMLButtonElement>('[data-testid="replace-confirm"]');
        if (!button) throw new Error("no button");
        return button;
    };

    it("lists every room that changes", async () => {
        await open(64, 96);
        expect(target.querySelectorAll('[data-testid="replace-room"]')).toHaveLength(2);
    });

    it("takes no picture of another size", async () => {
        await open(64, 64);
        expect(confirm().disabled).toBe(true);
    });

    it("sends the new picture once, and keeps the old one for Undo when the object changes", async () => {
        await open(64, 96);
        const replaced = vi.fn();
        page?.$on("replaced", (event: CustomEvent) => replaced(event.detail));
        confirm().click();
        confirm().click();
        await settle();

        const sent = get(mapEditorReplaceCustomEntityPictureEventStore);
        expect(sent?.id).toBe("lamp");
        expect(sent?.imagePath.endsWith("-new lamp.png")).toBe(true);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(replaced).not.toHaveBeenCalled();

        // map-storage answered: the object shows its new address
        page?.$set({ pictures: [{ ...picture, imagePath: "https://maps.example.test/assets/entities/new.png" }] });
        await settle();
        expect(replaced).toHaveBeenCalledWith({
            id: "lamp",
            before: { bytes: new Uint8Array([7]), fileName: "lamp.png" },
        });
    });

    it("names files without the ids put before them", () => {
        expect(fileNameOf(picture.imagePath)).toBe("lamp.png");
        expect(replaceMessage("lamp", new Uint8Array(), "lamp.png").imagePath).toMatch(/^[0-9a-f-]{36}-lamp\.png$/);
    });
});
