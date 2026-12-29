import type { WAMFileFormat } from "@workadventure/map-editor";
import { expect, it } from "vitest";
import { mergeWam } from "../WamMerge";

const area = (id: string, x: number) => ({
    id,
    name: id,
    x,
    y: 0,
    width: 32,
    height: 32,
    visible: true,
    properties: [],
});
const wam = (areas: ReturnType<typeof area>[], lastCommandId?: string): WAMFileFormat => ({
    version: "2.0.0",
    mapUrl: "map.tmj",
    entities: {},
    entityCollections: [],
    areas,
    lastCommandId,
});

it("merges areas by id: each side's additions, moves and removals", () => {
    const base = wam([area("kept", 0), area("moved", 0), area("removed", 0)], "a");
    const ours = wam([area("kept", 0), area("moved", 64), area("removed", 0), area("new-here", 0)], "ours");
    const theirs = { ...wam([area("kept", 0), area("moved", 0), area("new-there", 0)], "theirs"), mapUrl: "b.tmj" };
    const { merged, clashed } = mergeWam(base, ours, theirs);
    expect(merged.areas.map(({ id, x }) => [id, x])).toEqual([
        ["kept", 0],
        ["moved", 64],
        ["new-there", 0],
        ["new-here", 0],
    ]);
    expect(merged.mapUrl).toBe("b.tmj");
    expect(merged.lastCommandId).toBe("ours");
    expect(clashed).toBe(false);
});

it("says when both sides changed the same value, and keeps the editor's", () => {
    const { merged, clashed } = mergeWam(wam([area("a", 0)]), wam([area("a", 1)]), wam([area("a", 2)]));
    expect(merged.areas[0].x).toBe(1);
    expect(clashed).toBe(true);
});

it("keeps both items that share an id instead of turning them into one", () => {
    const base = wam([area("a", 0)]);
    const theirs = wam([area("a", 1), area("a", 2)]);
    const { merged, clashed } = mergeWam(base, wam([area("a", 3)]), theirs);
    expect(clashed).toBe(true);
    expect(merged.areas.map(({ x }) => x)).toEqual([3]);
    const other = mergeWam(base, theirs, wam([area("a", 3)]));
    expect(other.merged.areas.map(({ x }) => x)).toEqual([1, 2]);
    expect(other.clashed).toBe(true);
});

it("does not merge lists item by item from a base that repeats an id", () => {
    const base = wam([area("a", 0), area("a", 1)]);
    const ours = wam([area("a", 0), area("mine", 0)]);
    const theirs = wam([area("a", 0), area("theirs", 0)]);
    const { merged, clashed } = mergeWam(base, ours, theirs);
    expect(clashed).toBe(true);
    expect(merged.areas.map(({ id }) => id)).toEqual(["a", "mine"]);
});

it("counts as a clash a field that the merged kind of property cannot hold", () => {
    const withProperty = (property: object) =>
        ({ ...wam([area("a", 0)]), areas: [{ ...area("a", 0), properties: [property] }] } as unknown as WAMFileFormat);
    const { merged, clashed } = mergeWam(
        withProperty({ id: "p", type: "focusable" }),
        withProperty({ id: "p", type: "silent" }),
        withProperty({ id: "p", type: "focusable", zoom_margin: 42 })
    );
    expect(merged.areas[0].properties).toEqual([{ id: "p", type: "silent" }]);
    expect(clashed).toBe(true);
});
