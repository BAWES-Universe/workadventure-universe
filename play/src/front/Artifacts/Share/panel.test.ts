import { describe, expect, it } from "vitest";
import type { LibraryTeam } from "../../../common/Library";
import type { DiscoverStatus } from "../Discover/api";
import { accessOf, behind, discoverRowOf, stopOf, stripOf, whyOf, type Holder } from "./panel";

const at = "2026-12-12T09:00:00Z";
const published = { kind: "published", version: 3, at, changes: false } as const;
const team = (over: Partial<NonNullable<LibraryTeam["copy"]>> = {}): Holder => ({
    id: "sunny",
    name: "Sunny Studio",
    slug: "sunny",
    members: 4,
    copy: {
        itemId: "c",
        sourceVersion: 3,
        latestVersion: 1,
        updatedAt: at,
        mine: true,
        follows: true,
        behind: false,
        ...over,
    },
});
const status: DiscoverStatus = {
    itemId: "i",
    state: "on_discover",
    on: true,
    version: 3,
    reason: null,
    shelf: { chosen: "games", source: null, maker: { state: "unanswered", shelfId: null }, auto: null, lock: null },
};
const strip = (input: Partial<Parameters<typeof stripOf>[0]> = {}) =>
    stripOf({ openScope: "link", publication: published, latest: 3, teams: [], status: undefined, ...input });

describe("what the Share panel says, from what the server confirmed", () => {
    it("has no strip when nothing is newer anywhere", () => {
        expect(strip({ teams: [team()] })).toBeUndefined();
        // A Library that does not follow is behind, and Publish has nothing to bring it
        expect(strip({ teams: [team({ follows: false, behind: true })] })).toBeUndefined();
    });
    it("asks only the place that did not take a publish again", () => {
        const failed = team({ behind: true, sourceVersion: 2 });
        expect(strip({ teams: [failed] })).toEqual({ kind: "retry", teams: [failed] });
        // Someone else added it: theirs to update
        expect(strip({ teams: [team({ behind: true, mine: false })] })).toBeUndefined();
    });
    it("offers Update to a Library behind a page that is shared by link but not published", () => {
        // Nothing is published, so the link opens for nobody: like any page with no link, Update reaches the Library only
        const older = team({ behind: true, sourceVersion: 2 });
        expect(strip({ openScope: "link", publication: { kind: "notPublished" }, teams: [older] })).toEqual({
            kind: "update",
            teams: [older],
        });
    });
    it("says the link of an older page shows every change", () => {
        expect(strip({ publication: { kind: "live" } })).toEqual({ kind: "live" });
    });
    it("works out behind itself where Orbit does not say", () => {
        expect(behind(team({ behind: undefined, sourceVersion: 2 }), published, 4)).toBe(true);
        expect(behind(team({ behind: undefined, sourceVersion: 3 }), published, 4)).toBe(false);
        expect(behind(team({ behind: undefined, sourceVersion: null }), published, 4)).toBe(false);
    });
    it("reads who can open it from the scope, and leaves the Libraries unknown until read", () => {
        expect(accessOf({ openScope: "public", publication: published, inItsChat: false, teams: [] })).toEqual({
            kind: "link",
            published: "published",
        });
        expect(
            accessOf({ openScope: "chat", publication: { kind: "none" }, inItsChat: false, teams: undefined })
        ).toEqual({ kind: "off", teams: undefined });
    });
    it("shows Discover off once nothing is published, and a held page as not listed", () => {
        const row = (over: Partial<Parameters<typeof discoverRowOf>[0]>) =>
            discoverRowOf({
                status,
                problem: undefined,
                delayed: false,
                publication: published,
                shelves: [],
                language: "en",
                ...over,
            }).kind;
        expect(row({})).toBe("on");
        expect(row({ publication: { kind: "notPublished" } })).toBe("off");
        expect(row({ status: { ...status, state: "needs_changes", held: true } })).toBe("notListed");
        expect(row({ status: undefined })).toBe("loading");
        expect(row({ status: undefined, problem: "no" })).toBe("unknown");
    });
    it("lists as stopping only what there is to stop", () => {
        const stop = stopOf({ openScope: "me", publication: { kind: "none" }, status: undefined, teams: [team()] });
        expect(stop).toMatchObject({ link: false, discover: false, ask: false });
        expect(stop.keeps).toHaveLength(1);
    });
    it("gives each kind of finding its own page", () => {
        const found = (code: string) => whyOf({ ...status, state: "needs_changes", reason: { code, en: "", ar: "" } });
        // Held back by an Orbit that still asks: no page of its own, its own line, and a Brick can fix it
        expect(found("partly_read_embed")).toEqual({ kind: "reason", fix: true });
        // A reason this game has never heard of still has a page
        expect(found("something_new")).toEqual({ kind: "reason", fix: false });
        expect(found("secret_found")).toEqual({ kind: "secret" });
        expect(found("does_not_load")).toEqual({ kind: "reason", fix: true });
        for (const rule of ["policy_scam", "policy_hate", "policy_violence", "policy_sexual"]) {
            expect(found(rule)).toEqual({ kind: "reason", fix: true });
        }
        expect(found("coverage_missing")).toEqual({ kind: "reason", fix: false });
        // A name that every object has is not a cause
        expect(found("constructor")).toEqual({ kind: "reason", fix: false });
    });
});
