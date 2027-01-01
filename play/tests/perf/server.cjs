/* eslint-disable @typescript-eslint/no-require-imports, listeners/no-missing-remove-event-listener, listeners/no-inline-function-event-listener -- a Node script that measures loading, run by hand; not app code */
const fs = require("node:fs"),
    path = require("node:path"),
    http = require("node:http"),
    zlib = require("node:zlib");
const root = path.resolve(__dirname, "../../..");
const req = require("node:module").createRequire(path.join(root, "package.json"));
const express = req("express"),
    WebSocketServer = req("ws").WebSocketServer,
    Mustache = req("mustache");
const { Writer } = req("protobufjs/minimal");
const port = Number(process.argv[2]);
let dir = path.resolve(process.argv[3]);
const release = path.resolve(process.argv[4] || dir);
process.on("message", (which) => {
    dir = which === "after" ? release : path.resolve(process.argv[3]);
    process.send("switched");
});
const origin = "http://127.0.0.1:" + port,
    H = origin + "/",
    room = "/@/fixture/main/room";
const WOKA = "fixture-orange",
    userId = "00000000-0000-4000-8000-000000000003",
    matrixId = "@fixture:example.test";
const app = express(),
    server = http.createServer(app);
const wss = new WebSocketServer({ server });
let sync = 0;
const join = Writer.create()
    .uint32(26)
    .fork()
    .uint32(32)
    .uint32(1)
    .uint32(58)
    .string("fixture-session")
    .uint32(66)
    .fork()
    .uint32(10)
    .string(H + "resources/characters/bricks/brick-orange.png")
    .uint32(18)
    .string(WOKA)
    .ldelim()
    .uint32(72)
    .bool(true)
    .ldelim()
    .finish();
wss.on("connection", (socket, r) => {
    let p = new URL(r.url, H).pathname;
    socket.on("error", () => {});
    if (p === "/ws/room") socket.send(join);
});
const base64 = (x) => Buffer.from(JSON.stringify(x)).toString("base64url");
const auth = (member) =>
    base64({ alg: "none" }) +
    "." +
    base64({ identifier: userId, exp: 2147483647, ...(member ? { accessToken: "synthetic-member" } : {}) }) +
    ".fixture";
const env = {
    DEBUG_MODE: false,
    PUSHER_URL: H,
    WS_URL: H,
    FRONT_URL: H,
    UPLOADER_URL: H,
    ICON_URL: H,
    MAX_USERNAME_LENGTH: 30,
    MAX_PER_GROUP: 4,
    MAX_DISPLAYED_VIDEOS: 8,
    NODE_ENV: "production",
    DISABLE_NOTIFICATIONS: true,
    ENABLE_OPENID: true,
    FALLBACK_LOCALE: "en-US",
    OPID_WOKA_NAME_POLICY: "user_input",
    WOKA_SPEED: 9,
    RELEASE_VERSION: "fixture",
    MATRIX_PUBLIC_URI: origin,
    MATRIX_DOMAIN: "example.test",
    ENABLE_CHAT: true,
    ENABLE_CHAT_ONLINE_LIST: true,
    ENABLE_CHAT_DISCONNECTED_LIST: true,
    ENABLE_SAY: true,
    TURN_CREDENTIALS_RENEWAL_TIME: 3600,
    PEER_VIDEO_LOW_BANDWIDTH: 200,
    PEER_VIDEO_RECOMMENDED_BANDWIDTH: 1000,
    PEER_SCREEN_SHARE_LOW_BANDWIDTH: 200,
    PEER_SCREEN_SHARE_RECOMMENDED_BANDWIDTH: 1000,
};
const user = (member) => ({ uuid: userId, email: null, matrixUserId: member ? matrixId : null });
app.use((r, s, next) => {
    if (r.headers.host !== "127.0.0.1:" + port) return s.sendStatus(403);
    s.set("Cache-Control", "no-store");
    next();
});
app.get([room, "/"], (r, s) => {
    const member = r.query.mode === "member",
        screen = r.query.screen || "room";
    const data = {
        playerName: "Nora",
        guestTypedPlayerName: "Nora",
        characterTextures: JSON.stringify([WOKA]),
        localUser: JSON.stringify(user(member)),
        authToken: auth(member),
        preferredVideoInputDevice: "",
        preferredAudioInputDevice: "",
        requestedMicrophoneStateKey: "false",
        requestedCameraStateKey: "false",
        helpCameraSettingsShown: "true",
        ...(member
            ? {
                  matrixUserId: matrixId,
                  matrixAccessToken: "synthetic-session",
                  ["matrixDeviceId_" + matrixId]: "TESTDEVICE",
              }
            : {}),
    };
    if (screen === "login") {
        delete data.playerName;
        delete data.guestTypedPlayerName;
    }
    if (screen === "camera") {
        delete data.preferredAudioInputDevice;
        delete data.preferredVideoInputDevice;
    }
    const script =
        "window.env=" +
        JSON.stringify(env) +
        ";window.capabilities={};Object.entries(" +
        JSON.stringify(data) +
        ").forEach(([k,v])=>localStorage.setItem(k,v));" +
        (screen === "login"
            ? 'localStorage.removeItem("playerName");localStorage.removeItem("guestTypedPlayerName");'
            : "") +
        (screen === "camera"
            ? 'localStorage.removeItem("preferredAudioInputDevice");localStorage.removeItem("preferredVideoInputDevice");'
            : "");
    const template = fs.readFileSync(dir + "/index.html", "utf8");
    const html = Mustache.render(template, {
        title: "Fixture",
        script,
        author: "Fixture",
        provider: "Fixture",
        manifestUrl: "/manifest.json",
        url: H + room,
        themeColor: "#14131a",
        backgroundColor: "#14131a",
    });
    s.type("html").set("Cache-Control", "no-cache").send(html);
});
app.get("/map", (r, s) =>
    s.json({
        mapUrl: H + "fixture.json",
        group: "fixture/main",
        roomName: "Fixture",
        authenticationMandatory: false,
        enableChat: true,
        enableMatrixChat: true,
        entityCollectionsUrls: [],
    })
);
app.get("/me", (r, s) => {
    let member = r.query.token === auth(true);

    s.json({
        status: "ok",
        authToken: auth(member),
        userUuid: userId,
        isCharacterTexturesValid: true,
        isCompanionTextureValid: true,
        characterTextureIds: [WOKA],
        ...(member ? { username: "Nora", userId: "fixture", matrixUserId: matrixId, matrixServerUrl: origin } : {}),
    });
});
app.post("/anonymLogin", (r, s) => s.json({ authToken: auth(false), userUuid: userId }));
const width = 24,
    height = 20,
    base = { width, height, x: 0, y: 0, visible: true, opacity: 1, type: "tilelayer" };
const map = {
    width,
    height,
    version: "1.10",
    type: "map",
    tilewidth: 32,
    tileheight: 32,
    tiledversion: "1.10.2",
    orientation: "orthogonal",
    infinite: false,
    nextlayerid: 4,
    nextobjectid: 1,
    renderorder: "right-down",
    layers: [
        { ...base, name: "floor", id: 1, data: Array(width * height).fill(1) },
        { ...base, name: "start", id: 2, data: Array.from({ length: width * height }, (_, i) => (i === 252 ? 1 : 0)) },
        {
            name: "floorLayer",
            id: 3,
            draworder: "topdown",
            visible: true,
            opacity: 1,
            x: 0,
            y: 0,
            type: "objectgroup",
            objects: [],
        },
    ],
    tilesets: [
        {
            columns: 1,
            firstgid: 1,
            image: "tile.png",
            imageheight: 32,
            imagewidth: 32,
            margin: 0,
            name: "Floor",
            spacing: 0,
            tilecount: 1,
            tileheight: 32,
            tilewidth: 32,
        },
    ],
};
app.get("/fixture.json", (r, s) => s.set("Cache-Control", "public,max-age=3600").json(map));
app.get("/tile.png", (r, s) => s.set("Cache-Control", "public,max-age=3600").sendFile(__dirname + "/tile.png"));
app.get("/manifest.json", (r, s) => s.json({ name: "Fixture", start_url: room }));
app.use("/_matrix", (r, s) => {
    const p = r.path;
    if (p.endsWith("/versions"))
        return s.json({
            versions: ["v1.1", "v1.2", "v1.3", "v1.4", "v1.5", "v1.6", "v1.7", "v1.8", "v1.9", "v1.10"],
            unstable_features: {},
        });
    if (p.endsWith("/whoami")) return s.json({ user_id: matrixId, device_id: "TESTDEVICE", is_guest: false });
    if (p.endsWith("/sync")) {
        const send = () =>
            s.json({
                next_batch: String(++sync),
                rooms: { join: {}, invite: {}, leave: {} },
                device_lists: { changed: [], left: [] },
                device_one_time_keys_count: { signed_curve25519: 50 },
                account_data: { events: [] },
                to_device: { events: [] },
                presence: { events: [] },
            });
        if (!r.query.since) {
            return send();
        }
        const timer = setTimeout(send, 15000);
        s.on("close", () => clearTimeout(timer));
        return;
    }
    if (p.endsWith("/keys/upload")) return s.json({ one_time_key_counts: { signed_curve25519: 50 } });
    if (p.endsWith("/keys/query"))
        return s.json({ failures: {}, device_keys: {}, user_signing_keys: {}, self_signing_keys: {}, master_keys: {} });
    if (p.endsWith("/filter")) return s.json({ filter_id: "fixture" });
    if (p.endsWith("/capabilities")) return s.json({ capabilities: {} });
    if (p.endsWith("/pushrules/"))
        return s.json({ global: { content: [], override: [], room: [], sender: [], underride: [] } });
    if (r.method === "PUT" && p.includes("account_data/")) return s.json({});
    if (p.endsWith("/room_keys/version") || p.includes("account_data/"))
        return s.status(404).json({ errcode: "M_NOT_FOUND", error: "Not found" });
    return s.json({});
});
const gz = new Map();
app.use((r, s, next) => {
    if (
        !["GET", "HEAD"].includes(r.method) ||
        !r.headers["accept-encoding"]?.includes("gzip") ||
        !/\.(js|css|mjs|wasm|json|svg)$/.test(r.path)
    )
        return next();
    const file = path.resolve(dir, "." + decodeURIComponent(r.path));
    if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return next();
    const mt = fs.statSync(file).mtimeMs;
    if (gz.get(file)?.mt !== mt) gz.set(file, { mt, data: zlib.gzipSync(fs.readFileSync(file)) });
    s.set("Cache-Control", "public, max-age=3600")
        .set("Content-Encoding", "gzip")
        .set("Vary", "Accept-Encoding")
        .type(path.extname(file))
        .send(gz.get(file).data);
});
app.use((r, s, next) =>
    express.static(dir, { maxAge: "1h", setHeaders: (s) => s.set("Cache-Control", "public, max-age=3600") })(r, s, next)
);
app.use((r, s) => {
    s.status(404).json({});
});
server.listen(port, "127.0.0.1", () =>
    process.send ? process.send(origin + room) : console.log("Serving at", origin + room)
);
