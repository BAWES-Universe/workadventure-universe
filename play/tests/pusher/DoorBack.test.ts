import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/pusher/services/AdminService", () => ({ adminService: {} }));
vi.mock("../../src/pusher/services/ApiClientRepository", () => ({ apiClientRepository: {} }));
vi.mock("../../src/pusher/services/JWTTokenManager", () => ({ jwtTokenManager: {} }));
vi.mock("../../src/pusher/services/BotTokenTags", () => ({ memberTagsFor: () => [] }));
vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({ GRPC_MAX_MESSAGE_SIZE: 1 }));

import { otherRoomOfThisServer } from "../../src/pusher/services/DoorBack";

const HERE = "https://play.example.test/@/acme/office/lobby";

describe("the other room a door back is asked about", () => {
    it("is another room of this server", () => {
        expect(otherRoomOfThisServer("/@/acme/office/cafe?x=1#start", HERE)).toBe(
            "https://play.example.test/@/acme/office/cafe"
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
