import axios from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FriendsUpdateMessage } from "@workadventure/messages";
import { AvailabilityStatus } from "@workadventure/messages";
import type { SocketData } from "../../models/Websocket/SocketData";
import { PrivateCalls } from "./PrivateCalls";

vi.mock("../../enums/EnvironmentVariable", () => ({
    ADMIN_API_URL: "https://example.invalid",
    ADMIN_API_TOKEN: "fixture",
}));

function fixture(status = AvailabilityStatus.ONLINE) {
    const tab = (userUuid: string, availabilityStatus: AvailabilityStatus) => {
        const data = {
            userUuid,
            isLogged: true,
            name: userUuid,
            disconnecting: false,
            availabilityStatus,
        } as SocketData;
        return { getUserData: () => data, events: [] as FriendsUpdateMessage["update"][] };
    };
    const a = tab("A", AvailabilityStatus.ONLINE);
    const b = tab("B", status);
    const messages = [a, b];
    const service = new PrivateCalls<typeof a>({
        sockets: (uuid) => messages.filter((s) => s.getUserData().userUuid === uuid),
        send: (s, update) => s.events.push(update),
        evict: () => Promise.resolve(),
    });
    const query = (action: string) =>
        service.query(a, { action, targetUuid: "B", pageId: "page", callId: "", callFrom: "" });
    const answerFromB = () => {
        const ring = b.events.find((item) => item?.$case === "privateCallEvent");
        const callId = ring?.$case === "privateCallEvent" ? ring.privateCallEvent.callId : "";
        return service.query(b, { action: "answer", targetUuid: "", pageId: "other", callId, callFrom: "" });
    };
    return { a, b, query, answerFromB };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("private call dispatch", () => {
    it.each([AvailabilityStatus.BUSY, AvailabilityStatus.DO_NOT_DISTURB, AvailabilityStatus.BACK_IN_A_MOMENT])(
        "never disturbs quiet status %i and records exactly one missed call",
        async (status) => {
            const post = vi.spyOn(axios, "post").mockResolvedValue({
                data: {
                    allowed: true,
                    allowedByMe: false,
                    isFriend: true,
                    targetUuid: "B",
                    chatId: "@b:example.invalid",
                },
            });
            const { a, b, query } = fixture(status);
            await query("start");
            expect(post.mock.calls[0][1]).toMatchObject({ action: "check", userUuid: "A", targetUuid: "B" });
            expect(b.events).toHaveLength(0);
            expect(a.events.filter((item) => item?.$case === "privateCallHistory")).toHaveLength(1);
            expect(a.events[1]).toMatchObject({ privateCallEvent: { phase: "missed" } });
        }
    );

    it("treats an older Orbit as absent, then recovers when the route appears", async () => {
        const { query } = fixture();
        vi.spyOn(axios, "post")
            .mockRejectedValueOnce({ isAxiosError: true, response: { status: 404 } })
            .mockResolvedValueOnce({ data: { callFrom: "nobody", allowed: [] } });
        expect(await query("settings")).toMatchObject({ privateCallAnswer: { result: "absent" } });
        expect(await query("settings")).toMatchObject({ privateCallAnswer: { result: "ok", callFrom: "nobody" } });
    });

    it("sends no ring on invalid policy, refused permission, signed-out or roomless connections", async () => {
        const { a, b, query } = fixture();
        const post = vi
            .spyOn(axios, "post")
            .mockResolvedValueOnce({ data: { allowed: "true" } })
            .mockResolvedValueOnce({ data: { allowed: false, allowedByMe: false } });
        expect(await query("start")).toMatchObject({ privateCallAnswer: { result: "unavailable" } });
        expect(await query("start")).toMatchObject({ privateCallAnswer: { result: "denied" } });
        a.getUserData().isLogged = false;
        await query("start");
        a.getUserData().isLogged = true;
        a.getUserData().callOnly = true;
        await query("start");
        expect(post).toHaveBeenCalledTimes(2);
        expect(b.events).toHaveLength(0);
    });

    it("ends a running call on Stop, and leaves it for Allow and the door to new calls", async () => {
        vi.spyOn(axios, "post").mockImplementation((_url, body) =>
            Promise.resolve(
                (body as { action: string }).action === "check"
                    ? { data: { allowed: true, allowedByMe: false, isFriend: true, targetUuid: "B" } }
                    : { data: { callFrom: "nobody", allowed: [], changedUuid: "B" } }
            )
        );
        const { a, b, query, answerFromB } = fixture();
        const phases = () =>
            a.events.flatMap((item) => (item?.$case === "privateCallEvent" ? [item.privateCallEvent.phase] : []));
        await query("start");
        await answerFromB();
        await query("allow");
        await query("set");
        await vi.waitFor(() => expect(phases()[phases().length - 1]).toBe("active"));
        expect(b.events.length).toBeGreaterThan(0);
        await query("stop");
        expect(phases()[phases().length - 1]).toBe("ended");
    });
});
