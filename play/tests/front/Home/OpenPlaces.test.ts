import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openPlacesOf } from "../../../src/front/Home/OpenPlaces";
import type { OpenPlaces } from "../../../src/front/Home/OrbitPlaces";

const { readOpenPlaces } = vi.hoisted(() => ({ readOpenPlaces: vi.fn() }));
vi.mock("../../../src/front/Home/OrbitPlaces", () => ({ readOpenPlaces }));

const page = (total: number, ...ids: string[]) =>
    ({ kind: "rooms", total, places: ids.map((id) => ({ id })) } as unknown as OpenPlaces);
const shown = (list: ReturnType<typeof openPlacesOf>) => get(list).places?.places.map(({ id }) => id);

describe("openPlacesOf", () => {
    beforeEach(() => {
        readOpenPlaces.mockReset();
        vi.spyOn(console, "info").mockImplementation(() => {});
    });

    it("adds the next page, and shows a place that moved down only once", async () => {
        const list = openPlacesOf("rooms", "popular");
        readOpenPlaces.mockResolvedValueOnce(page(30, "a", "b")).mockResolvedValueOnce(page(30, "b", "c"));
        await list.refresh();
        expect(get(list)).toMatchObject({ status: "ready", more: true });
        await list.readOn();
        expect(shown(list)).toEqual(["a", "b", "c"]);
        expect(get(list).more).toBe(false);
        await list.readOn();
        expect(readOpenPlaces).toHaveBeenCalledTimes(2);
    });

    it("keeps what it shows when a page can't be read", async () => {
        const list = openPlacesOf("rooms", "new");
        readOpenPlaces.mockResolvedValueOnce(page(30, "a")).mockRejectedValueOnce(new Error("offline"));
        await list.refresh();
        await list.readOn();
        expect(get(list).status).toBe("failed");
        expect(shown(list)).toEqual(["a"]);
    });

    it("lets the newest read win", async () => {
        const list = openPlacesOf("rooms", "live");
        let late: (places: OpenPlaces) => void = () => {};
        readOpenPlaces
            .mockReturnValueOnce(
                new Promise<OpenPlaces>((resolve) => {
                    late = resolve;
                })
            )
            .mockResolvedValueOnce(page(1, "new"));
        const first = list.refresh();
        await list.refresh();
        late(page(1, "old"));
        await first;
        expect(shown(list)).toEqual(["new"]);
    });

    it("shows a list again as it was left", () => {
        expect(openPlacesOf("rooms", "popular")).toBe(openPlacesOf("rooms", "popular"));
    });
});
