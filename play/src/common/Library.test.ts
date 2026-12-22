import { describe, expect, it } from "vitest";
import { libraryRoutes } from "./Library";

/** What goes to Orbit for one question the browser asked. */
function sent(action: string, body: object) {
    const route = libraryRoutes[action];
    const parsed = route.body.parse(body);
    return { path: route.path(parsed), body: route.send(parsed) };
}

describe("team Library questions", () => {
    it("names the team and the item the way Orbit does", () => {
        expect(sent("list", { teamId: "u1", query: "plan", offset: 20 })).toEqual({
            path: "list",
            body: { universeId: "u1", query: "plan", offset: 20 },
        });
        expect(sent("open", { itemId: "i1", version: 2 })).toEqual({ path: "items/i1/open", body: { version: 2 } });
        expect(sent("update", { itemId: "i1", version: 3, teamVersion: 1 })).toEqual({
            path: "items/i1/update",
            body: { version: 3, teamVersion: 1 },
        });
        expect(sent("clearReports", { itemId: "i1" })).toEqual({ path: "items/i1/report/clear", body: {} });
        expect(sent("place", { shelfId: "s1", itemId: "i1" })).toEqual({
            path: "shelves/s1/place",
            body: { itemId: "i1" },
        });
    });

    it("passes on the person's time zone with Add and Update, for their publishing days", () => {
        const timeZone = "Asia/Kuwait";
        expect(sent("add", { teamId: "u1", artifactId: "a1", version: 2, timeZone }).body).toEqual({
            universeId: "u1",
            artifactId: "a1",
            version: 2,
            timeZone,
        });
        expect(sent("update", { itemId: "i1", version: 3, timeZone }).body).toEqual({ version: 3, timeZone });
    });

    it("lets nothing into Orbit's path but an id, and no person or extra field from the browser", () => {
        for (const itemId of ["../teams", "i1/report", "i1?x=1", "", "a".repeat(129)])
            expect(libraryRoutes.open.body.safeParse({ itemId }).success).toBe(false);
        for (const [action, route] of Object.entries(libraryRoutes)) {
            const all = { teamId: "u1", itemId: "i1", shelfId: "s1", artifactId: "a1", version: 1, name: "n" };
            const fits = Object.fromEntries(
                Object.entries(all).filter(([key]) => route.body.safeParse({ [key]: "x" }).error?.issues.length !== 0)
            );
            expect(route.body.safeParse({ ...fits, person: { identifier: "someone" } }).success, action).toBe(false);
        }
    });

    it("keeps whether adding counted for the day", () => {
        const item = {
            id: "i1",
            universeId: "u1",
            title: "Plan",
            kind: "markdown",
            makerName: "Scout",
            addedByName: "Sara",
            latestVersion: 1,
            createdAt: "2026-12-10T07:00:00.000Z",
            updatedAt: "2026-12-10T07:00:00.000Z",
            withdrawn: false,
            shelfIds: [],
        };
        expect(libraryRoutes.add.answer.parse({ item, dayEarned: true, localDate: "2026-12-10" })).toMatchObject({
            dayEarned: true,
            localDate: "2026-12-10",
        });
    });
});
