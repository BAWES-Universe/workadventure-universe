import { FilterType } from "@workadventure/messages";
import { describe, expect, it } from "vitest";
import { checkSpaceJoin, SpaceJoinRefusedError, toServerSpaceName } from "../SpaceJoinPolicy";
import { callPrivacy, memberId } from "./MediaIdentity";
import { grantPrivateSpace, revokePrivateSpace } from "./Grants";

const localSpaceName = "private-call-cloud";
const media = ["cameraState", "microphoneState", "screenSharingState"];
const request = { localSpaceName, propertiesToSync: media, filterType: FilterType.ALL_USERS };
const socket = (userUuid: string) => ({
    userUuid,
    isLogged: true,
    grantedBubbleSpaces: new Set<string>(),
    megaphoneChannels: undefined,
});

describe("Private call spaces", () => {
    it("admits only the answering sockets, even when another account or tab knows the name", () => {
        const fern = socket("fern");
        const reed = socket("reed");
        grantPrivateSpace(fern, localSpaceName);
        grantPrivateSpace(reed, localSpaceName);
        expect(() => checkSpaceJoin(request, fern)).not.toThrow();
        expect(() => checkSpaceJoin(request, reed)).not.toThrow();
        expect(() => checkSpaceJoin(request, socket("lily"))).toThrow(SpaceJoinRefusedError);
        expect(() => checkSpaceJoin(request, socket("reed"))).toThrow(SpaceJoinRefusedError);
        revokePrivateSpace(reed, localSpaceName);
        expect(() => checkSpaceJoin(request, reed)).toThrow(SpaceJoinRefusedError);
        revokePrivateSpace(fern, localSpaceName);
    });

    it("requires a signed-in person and only the call's three media properties", () => {
        const fern = socket("fern");
        grantPrivateSpace(fern, localSpaceName);
        expect(() => checkSpaceJoin({ ...request, propertiesToSync: [...media, "chatID"] }, fern)).toThrow(
            SpaceJoinRefusedError
        );
        expect(() => checkSpaceJoin({ ...request, filterType: FilterType.LIVE_STREAMING_USERS }, fern)).toThrow(
            SpaceJoinRefusedError
        );
        fern.isLogged = false;
        expect(() => checkSpaceJoin(request, fern)).toThrow(SpaceJoinRefusedError);
        revokePrivateSpace(fern, localSpaceName);
    });

    it("uses an opaque member ID for signalling and leaves location and contact out of a private tile", () => {
        const tab = { spaceUserId: "garden_1" };
        const id = memberId(localSpaceName, tab);
        expect(id).not.toContain("garden");
        expect(memberId(localSpaceName, tab)).toBe(id);
        expect(memberId(localSpaceName, { ...tab })).not.toBe(id);
        expect(memberId("garden#circle", tab)).toBe(tab.spaceUserId);
        const room = { playUri: "garden", roomName: "garden", chatID: "fern", tags: ["guest"] };
        expect({ ...room, ...callPrivacy(localSpaceName) }).toMatchObject({
            playUri: undefined,
            roomName: undefined,
            chatID: undefined,
            tags: [],
        });
        expect({ ...room, ...callPrivacy("garden#circle") }).toEqual(room);
    });

    it("lands both worlds in the same call, leaving ordinary map names scoped to their world", () => {
        const one = { world: "dunes", roomId: "garden" };
        const two = { world: "lake", roomId: "lobby" };
        expect(toServerSpaceName(one, localSpaceName)).toBe(toServerSpaceName(two, localSpaceName));
        expect(toServerSpaceName(one, "studio")).not.toBe(toServerSpaceName(two, "studio"));
    });
});
