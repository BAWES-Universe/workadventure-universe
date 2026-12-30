import { beforeEach, describe, expect, it, vi } from "vitest";
import { DoorBackAction, type DoorBackQuery } from "@workadventure/messages";

const fakes = vi.hoisted(() => ({
    fetchMemberDataByUuid: vi.fn(),
    getClient: vi.fn(),
    handleDoorBack: vi.fn(),
}));
vi.mock("../../src/pusher/services/AdminService", () => ({
    adminService: { fetchMemberDataByUuid: fakes.fetchMemberDataByUuid },
}));
vi.mock("../../src/pusher/services/ApiClientRepository", () => ({
    apiClientRepository: { getClient: fakes.getClient },
}));
vi.mock("../../src/pusher/services/JWTTokenManager", () => ({ jwtTokenManager: {} }));
vi.mock("../../src/pusher/services/BotTokenTags", () => ({ memberTagsFor: () => [] }));
vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({ GRPC_MAX_MESSAGE_SIZE: 1 }));

import { askDoorBack, otherRoomOfThisServer } from "../../src/pusher/services/DoorBack";
import type { SocketData } from "../../src/pusher/models/Websocket/SocketData";

const HERE = "https://play.example.test/@/acme/office/lobby";

describe("the other room a door back is asked about", () => {
    it("is another room of this server", () => {
        expect(otherRoomOfThisServer("/@/acme/office/cafe?x=1#start", HERE)).toBe(
            "https://play.example.test/@/acme/office/cafe"
        );
    });

    it("has one address, with or without a closing slash", () => {
        expect(otherRoomOfThisServer("/@/acme/office/cafe/", HERE)).toBe(
            otherRoomOfThisServer("/@/acme/office/cafe", HERE)
        );
    });

    it("is never another server, this same room or a page that is not a room", () => {
        for (const target of [
            "https://elsewhere.example/@/acme/office/cafe",
            "/@/acme/office/lobby/",
            "/register/abc",
            "http://play.example.test/@/acme/office/cafe",
        ]) {
            expect(otherRoomOfThisServer(target, HERE)).toBeUndefined();
        }
    });
});

describe("who may ask about a door in another room", () => {
    const refused = { allowed: false, present: false, removable: false };
    const answer = { allowed: true, present: true, removable: true };
    const person = {
        roomId: HERE,
        userIdentifier: "u1",
        ipAddress: "127.0.0.1",
        isLogged: true,
        name: "Sara",
    } as unknown as SocketData;
    const ask = (roomUrl: string): DoorBackQuery => ({
        roomUrl,
        action: DoorBackAction.DOOR_BACK_ADD,
        style: "wood",
        color: "",
        size: "m",
        image: "",
        label: "Lobby",
    });

    beforeEach(() => {
        vi.resetAllMocks();
        fakes.fetchMemberDataByUuid.mockResolvedValue({ status: "ok", canEdit: true, userUuid: "u1", tags: [] });
        fakes.handleDoorBack.mockImplementation((_request: unknown, done: (error: null, value: unknown) => void) =>
            done(null, answer)
        );
        fakes.getClient.mockResolvedValue({ handleDoorBack: fakes.handleDoorBack });
    });

    it.each([
        { status: "ok", canEdit: false, userUuid: "u1", tags: [] },
        { status: "error", type: "error", title: "Members only" },
    ])("touches nothing when the admin answers $status without the right to edit", async (member) => {
        fakes.fetchMemberDataByUuid.mockResolvedValue(member);
        expect(await askDoorBack(person, ask("/@/acme/office/cafe"))).toEqual(refused);
        expect(fakes.getClient).not.toHaveBeenCalled();
        expect(fakes.handleDoorBack).not.toHaveBeenCalled();
    });

    it("never asks about another server or this same room", async () => {
        expect(await askDoorBack(person, ask("https://elsewhere.example/@/acme/office/cafe"))).toEqual(refused);
        expect(await askDoorBack(person, ask(HERE))).toEqual(refused);
        expect(fakes.fetchMemberDataByUuid).not.toHaveBeenCalled();
        expect(fakes.getClient).not.toHaveBeenCalled();
    });

    it("asks about the other room without counting a visit, and names the room the person is really in", async () => {
        expect(await askDoorBack(person, ask("/@/acme/office/cafe"))).toEqual(answer);
        const asked = fakes.fetchMemberDataByUuid.mock.calls[0];
        expect(asked[2]).toBe("https://play.example.test/@/acme/office/cafe");
        expect(asked[11]).toBe(false);
        expect(fakes.handleDoorBack.mock.calls[0][0]).toMatchObject({ fromPath: "/@/acme/office/lobby" });
    });
});
