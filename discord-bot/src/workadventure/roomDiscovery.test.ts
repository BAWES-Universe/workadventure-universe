import { test } from "node:test";
import * as assert from "node:assert/strict";
import axios from "axios";
import { RoomDiscovery } from "./roomDiscovery";

/** The Authorization header the room lookup carries, for a bot set up with these addresses. */
async function sentWith(pusherUrl: string, adminApiUrl?: string): Promise<unknown> {
    const names = { universeName: "BAWES", worldName: "Office", roomName: "Finance" };
    const get = test.mock.method(axios, "get", async () => ({ data: names }));
    try {
        const discovery = new RoomDiscovery(pusherUrl, "admin-token", 30000, adminApiUrl);
        assert.deepEqual(await discovery.getRoomMetadata("bawes/office/finance"), names);
        const options = get.mock.calls[0].arguments[1] as { headers?: Record<string, string> };
        return options.headers?.Authorization;
    } finally {
        get.mock.restore();
    }
}

test("room names are asked with the admin token, so private rooms are still named", async () => {
    for (const orbit of [
        "https://orbit.example.com",
        "http://admin:3000",
        "http://127.0.0.1:3333",
        "http://10.0.0.5",
        "http://orbit.internal.",
    ]) {
        assert.equal(await sentWith("http://play.test", orbit), "Bearer admin-token", orbit);
    }
});

test("the token is not sent over plain http to a public host, nor to an address worked out from the pusher's", async () => {
    for (const orbit of ["http://orbit.example.com", "http://8.8.8.8", "not a url"]) {
        assert.equal(await sentWith("http://play.test", orbit), undefined, orbit);
    }
    assert.equal(await sentWith("https://play.example.com"), undefined);
});
