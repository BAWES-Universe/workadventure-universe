import type { AreaData } from "@workadventure/map-editor";
import { areaSpaceName } from "@workadventure/shared-utils/src/Space/areaSpaceName";
import { describe, expect, it, vi } from "vitest";
import { hasAudience, stageNearest, StageListener } from "../../../src/front/Home/HearStage";
import type { SpaceInterface } from "../../../src/front/Space/SpaceInterface";

vi.hoisted(() => Object.assign(window, { env: {} }));

const ROOM = "http://play.example.com/@/acme/office/lobby";
const name = (stage: string) => areaSpaceName(stage, ROOM);
const area = (id: string, x: number, property: object) =>
    [id, { id, name: id, x, y: 0, width: 100, height: 100, visible: true, properties: [property] }] as const;
const stage = (id: string, x: number, called: string, more: object = {}) =>
    area(id, x, { id: `p-${id}`, type: "speakerMegaphone", name: called, chatEnabled: false, ...more });
const audience = (id: string, x: number, of: string) =>
    area(id, x, { id: `p-${id}`, type: "listenerMegaphone", speakerZoneName: of, chatEnabled: false });
const map = (...areas: (readonly [string, object])[]) => new Map(areas) as Map<string, AreaData>;

const hall = map(
    stage("s1", 0, "Keynote"),
    audience("a1", 200, "s1"),
    stage("s2", 2000, "Panel"),
    audience("a2", 2200, "s2")
);

describe("stageNearest", () => {
    const both = new Set([name("Keynote"), name("Panel")]);

    it("is the one whose stage or audience is closest to what they look at", () => {
        expect(stageNearest({ x: 50, y: 50 }, hall, ROOM, both)).toBe(name("Keynote"));
        expect(stageNearest({ x: 900, y: 50 }, hall, ROOM, both)).toBe(name("Keynote"));
        expect(stageNearest({ x: 1500, y: 50 }, hall, ROOM, both)).toBe(name("Panel"));
        expect(stageNearest({ x: 2250, y: 900 }, hall, ROOM, both)).toBe(name("Panel"));
    });

    it("is only ever one the server named", () => {
        expect(stageNearest({ x: 50, y: 50 }, hall, ROOM, new Set([name("Panel")]))).toBe(name("Panel"));
        expect(stageNearest({ x: 50, y: 50 }, hall, ROOM, new Set())).toBeUndefined();
    });
});

describe("hasAudience", () => {
    it("tells a stage people hear from one nobody listens to", () => {
        expect(hasAudience(name("Keynote"), hall, ROOM)).toBe(true);
        expect(hasAudience(name("Alone"), map(stage("s", 0, "Alone")), ROOM)).toBe(false);
        const off = map(stage("s", 0, "Off", { disabled: true }), audience("a", 0, "s"));
        expect(hasAudience(name("Off"), off, ROOM)).toBe(false);
    });
});

describe("StageListener", () => {
    /** Spaces that take a moment to join and leave, and refuse to be joined twice. */
    function spaces() {
        const joined = new Set<string>();
        const log: string[] = [];
        const moment = () =>
            new Promise((done) => {
                setTimeout(done, 1);
            });
        return {
            joined,
            log,
            exist: (space: string) => joined.has(space),
            get: (space: string) => ({ getName: () => space } as SpaceInterface),
            joinSpace: async (space: string, _filter: unknown, _sync: unknown, signal: AbortSignal) => {
                await moment();
                if (signal.aborted) throw new Error("aborted");
                if (joined.has(space)) throw new Error("twice");
                joined.add(space);
                log.push(`+${space}`);
                return { getName: () => space } as SpaceInterface;
            },
            leaveSpace: async (space: SpaceInterface) => {
                await moment();
                joined.delete(space.getName());
                log.push(`-${space.getName()}`);
            },
        };
    }
    const settled = (check: () => void) => vi.waitFor(check, { interval: 2 });

    it("goes from one stage to the next, never listening to two", async () => {
        const all = spaces();
        const listener = new StageListener(all);
        listener.listenTo("one");
        await settled(() => expect(all.log).toEqual(["+one"]));
        listener.listenTo("two");
        await settled(() => expect(all.log).toEqual(["+one", "-one", "+two"]));
        listener.listenTo(undefined);
        await settled(() => expect(all.joined.size).toBe(0));
    });

    it("ends with the last one wanted, however fast it changed", async () => {
        const all = spaces();
        const listener = new StageListener(all);
        for (const wanted of ["one", "two", undefined, "one", "three"]) listener.listenTo(wanted);
        await settled(() => expect([...all.joined]).toEqual(["three"]));
        expect(all.log).toEqual(["+three"]);
    });

    it("does not ask again and again for one it may not join, and still takes the next", async () => {
        const all = spaces();
        const join = vi.fn(all.joinSpace);
        join.mockRejectedValueOnce(new Error("refused"));
        vi.spyOn(console, "warn").mockImplementationOnce(() => {});
        const listener = new StageListener({ ...all, joinSpace: join });
        listener.listenTo("one");
        await settled(() => expect(console.warn).toHaveBeenCalled());
        listener.listenTo("one");
        expect(join).toHaveBeenCalledOnce();
        listener.listenTo("two");
        await settled(() => expect([...all.joined]).toEqual(["two"]));
    });
});
