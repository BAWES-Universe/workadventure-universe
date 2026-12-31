import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

vi.mock("../../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    const texts = (path: string): unknown =>
        new Proxy((params?: unknown) => (params ? `${path} ${JSON.stringify(params)}` : path), {
            get: (_target, key) => texts(`${path}.${String(key)}`),
        });
    const LL = readable(texts("LL"));
    return { LL, default: LL };
});

import UploadList from "../UploadList.svelte";
import type { EntityVariant } from "../../../../Phaser/Game/MapEditor/Entities/EntityVariant";

const variant = (id: string, name: string, ownerId: string, ownerName: string) =>
    ({
        id,
        defaultPrefab: { id, name, ownerId, ownerName, imagePath: `https://maps.example.test/${id}.png` },
    } as unknown as EntityVariant);

describe("Your uploads", () => {
    let target: HTMLElement;
    let list: UploadList | undefined;

    afterEach(() => {
        list?.$destroy();
        list = undefined;
        target.remove();
        vi.restoreAllMocks();
    });

    it("says where each upload is placed and who added someone else's, and searches by name", async () => {
        target = document.createElement("div");
        document.body.appendChild(target);
        vi.spyOn(console, "warn").mockImplementation(() => {});
        list = new UploadList({
            target,
            props: {
                uploads: [variant("a", "Bookcase", "me", "Me"), variant("b", "Sign", "other", "Sara")],
                viewer: { uuid: "me", name: "Me", tags: [], canEditMap: true },
                canUpload: true,
                loadPlacedIn: (id: string) =>
                    id === "a"
                        ? Promise.resolve([
                              { name: "Lobby", count: 1, thisRoom: true },
                              { name: "Lounge", count: 2, thisRoom: false },
                          ])
                        : Promise.reject(new Error("not allowed")),
            },
        });
        await new Promise((resolve) => {
            setTimeout(resolve, 10);
        });
        await tick();

        const rows = () => [...target.querySelectorAll('[data-testid="upload-row"]')].map((row) => row.textContent);
        expect(rows()).toHaveLength(2);
        expect(rows()[0]).toContain('uploads.places {"places":3,"rooms":2}');
        expect(rows()[1]).toContain("Sara");
        expect(rows()[1]).not.toContain("places");

        const search = target.querySelector<HTMLInputElement>('[data-testid="uploads-search"]');
        if (!search) throw new Error("no search");
        search.value = "sig";
        search.dispatchEvent(new Event("input"));
        await tick();
        expect(rows()).toHaveLength(1);
        expect(rows()[0]).toContain("Sign");
    });
});
