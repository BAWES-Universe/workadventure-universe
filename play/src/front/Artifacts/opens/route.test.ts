import { afterEach, describe, expect, it, vi } from "vitest";
import { ArtifactController } from "../../../pusher/controllers/ArtifactController";
import { authenticated } from "../../../pusher/middlewares/Authenticated";
import { artifactsService, ArtifactsService } from "../../../pusher/services/ArtifactsService";

vi.mock("../../../pusher/enums/EnvironmentVariable", () => ({ ADMIN_API_URL: undefined, ADMIN_API_TOKEN: undefined }));
vi.mock("../../../pusher/services/SocketManager", () => ({ socketManager: { isUserInSpace: vi.fn(() => false) } }));

const id = "11111111-1111-4111-8111-111111111111";
const person = { signedIn: true, identifier: "fixture-reader" };
const range = { opened: 3, capped: false, people: null, small: true, series: null, sources: null };
const report = { since: null, ranges: { "7": range, "30": range, all: range } };

describe("private opens in the Game", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("uses the authenticated account regardless of the body, refuses guests and never caches", async () => {
        const app = { options: vi.fn(), post: vi.fn() };
        new ArtifactController(app as never);
        const [, auth, handle] = app.post.mock.calls.find(([url]) => url === "/artifacts/:id/opens") ?? [];
        expect(auth).toEqual([authenticated]);
        const opens = vi.spyOn(artifactsService, "opens").mockResolvedValue(report);
        const req = { params: { id }, headers: {}, body: { person: { identifier: "fixture-maker" } } };
        const res = {
            userIdentifier: person.identifier,
            isLogged: true,
            status: vi.fn().mockReturnThis(),
            json: vi.fn(),
            setHeader: vi.fn(),
        };
        await handle(req, res);
        expect(opens).toHaveBeenCalledWith(id, person);
        expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
        expect(res.json).toHaveBeenCalledWith(report);
        await handle(req, { ...res, isLogged: false });
        expect(res.status).toHaveBeenLastCalledWith(404);
        expect(opens).toHaveBeenCalledOnce();
    });

    it("keeps only aggregate fields from Orbit, and never adds a number to a chat", async () => {
        const opens7d = { opened: 3, capped: false };
        const row = {
            id,
            title: "Floor plan sketch",
            kind: "svg",
            makerName: "Moss",
            owner: null,
            version: 1,
            openScope: "link",
            changeScope: "owner",
            chatKind: "nearby",
            expiresAt: null,
            updatedAt: "2026-12-28",
            yours: true,
        };
        const withCount = { ...row, opens7d: { ...opens7d, extra: "ignored" } };
        const page = { artifacts: [withCount], total: 1, next: null };
        const http = {
            post: vi
                .fn()
                .mockResolvedValueOnce({
                    data: { since: null, ranges: { ...report.ranges, all: { ...range, extra: "ignored" } } },
                })
                .mockResolvedValueOnce({ data: page })
                .mockResolvedValueOnce({ data: page })
                .mockResolvedValueOnce({ data: { ...page, artifacts: [row] } }),
            put: vi.fn(),
        };
        const service = new ArtifactsService("https://orbit.test", "fixture", http);
        expect(await service.opens(id, person)).toEqual(report);
        expect(http.post).toHaveBeenCalledWith(
            `https://orbit.test/api/artifacts/${id}/opens`,
            { person },
            { headers: { Authorization: "fixture" } }
        );
        expect((await service.listOwned(person)).artifacts[0].opens7d).toEqual(opens7d);
        expect((await service.listInChat({ person, inChat: true })).artifacts[0]).not.toHaveProperty("opens7d");
        expect((await service.listOwned(person)).artifacts[0]).not.toHaveProperty("opens7d");
    });
});
