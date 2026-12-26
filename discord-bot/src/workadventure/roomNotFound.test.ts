import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { UNAVAILABLE_ROOM } from "../types";
import { RoomDiscovery } from "./roomDiscovery";

test("a room Orbit answers 404 for is not posted by address", async () => {
    const server = http.createServer((_request, response) => {
        response.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
        const discovery = new RoomDiscovery(baseUrl, "token", 1000, baseUrl);
        assert.deepEqual(await discovery.getRoomMetadata("acme/main/finance"), UNAVAILABLE_ROOM);
    } finally {
        server.close();
    }
});
