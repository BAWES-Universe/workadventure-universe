import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { RoomDiscovery } from "./roomDiscovery";

/** Answers every request with a room's names and keeps the Authorization header each one carried. */
async function orbit(run: (baseUrl: string, seen: (string | undefined)[]) => Promise<void>): Promise<void> {
    const seen: (string | undefined)[] = [];
    const server = http.createServer((request, response) => {
        seen.push(request.headers.authorization);
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ universeName: "BAWES", worldName: "Office", roomName: "Finance" }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
        await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen);
    } finally {
        server.close();
    }
}

test("room names are asked with the admin token", async () => {
    await orbit(async (baseUrl, seen) => {
        const discovery = new RoomDiscovery("http://play.test", "admin-token", 30000, baseUrl);
        const metadata = await discovery.getRoomMetadata("bawes/office/finance");
        assert.equal(metadata?.roomName, "Finance");
        assert.deepEqual(seen, ["Bearer admin-token"]);
    });
});

test("the token is not sent to an address worked out from the pusher's", async () => {
    await orbit(async (baseUrl, seen) => {
        const discovery = new RoomDiscovery(baseUrl, "admin-token");
        await discovery.getRoomMetadata("bawes/office/finance");
        assert.deepEqual(seen, [undefined]);
    });
});
