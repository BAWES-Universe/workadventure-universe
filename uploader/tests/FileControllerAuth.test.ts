import { AddressInfo } from "net";
import http from "http";
import axios from "axios";
import express from "express";
import bodyParser from "body-parser";
import FormData from "form-data";
import Jwt from "jsonwebtoken";
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";

const SECRET = "test-secret-key";
const BOT_TOKEN = "bot-service-secret";

jest.mock("../src/Enum/EnvironmentVariable", () => ({
  get ADMIN_API_URL() {
    return "http://admin.test";
  },
  get ENABLE_CHAT_UPLOAD() {
    return true;
  },
  get UPLOAD_MAX_FILESIZE() {
    return "100";
  },
  get SECRET_KEY() {
    return "test-secret-key";
  },
  get BOT_SERVICE_TOKEN() {
    return "bot-service-secret";
  },
  get UPLOADER_URL() {
    return "http://uploader.test";
  },
  get S3_CDN_USER_REFS_PUBLIC_URL() {
    return undefined;
  },
  get S3_CDN_BOT_GENS_PUBLIC_URL() {
    return undefined;
  },
  get S3_CDN_USER_REFS_BUCKET() {
    return undefined;
  },
  get S3_CDN_BOT_GENS_BUCKET() {
    return undefined;
  },
}));

const uploadFile = jest.fn<(name: string) => Promise<string>>();
const uploadTempFile = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
const deleteFileById = jest.fn<(id: string) => Promise<void>>();
jest.mock("../src/Service/UploaderService", () => ({
  uploaderService: {
    uploadFile: (name: string) => uploadFile(name),
    uploadTempFile: () => uploadTempFile(),
    deleteFileById: (id: string) => deleteFileById(id),
  },
  CdnNotConfiguredError: class CdnNotConfiguredError extends Error {},
}));
jest.mock("../src/Service/StorageProviderService", () => ({
  getCdnProvider: () => undefined,
  isCdnConfigured: () => false,
}));

import { FileController } from "../src/Controller/FileController";
import { uploadTiming } from "../src/Service/UploadMemory";
import { ageChatFileLimits, chatFileLimits, limitsSettled, resetChatFileLimits } from "../src/Service/ChatFileLimits";

function sessionToken(payload: Record<string, unknown>, secret = SECRET, options = {}) {
  return Jwt.sign(payload, secret, options);
}

function body(files: { name: string; contents: string }[]) {
  const form = new FormData();
  files.forEach((file) => form.append("file", Buffer.from(file.contents), file.name));
  form.append("userRoomToken", "room-token");
  return form;
}

describe("chat file uploads, who may upload and delete", () => {
  let server: http.Server;
  let url: string;
  const original = global.fetch;
  const config = jest.fn<typeof fetch>();

  beforeAll(async () => {
    global.fetch = config;
    const app = express();
    app.use(bodyParser.json());
    app.use(bodyParser.urlencoded({ extended: true }));
    new FileController(app);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    url = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    global.fetch = original;
    await new Promise((resolve) => server.close(resolve));
  });

  // Orbit changed a limit and the uploader has read it (uploads never wait for that read themselves)
  async function orbitSays(values: Record<string, number>) {
    config.mockReset().mockImplementation(() => Promise.resolve(Response.json({ values })));
    await resetChatFileLimits();
    void chatFileLimits();
    await limitsSettled();
  }

  beforeEach(async () => {
    await orbitSays({ personFileMb: 20, brickFileMb: 10, filesPerSend: 10 });
    uploadFile.mockReset();
    uploadFile.mockResolvedValue("stored.txt");
    deleteFileById.mockReset();
    deleteFileById.mockResolvedValue(undefined);
  });

  function post(files: { name: string; contents: string }[], headers: Record<string, string> = {}) {
    const form = body(files);
    return axios.post(`${url}/upload-file`, form.getBuffer(), {
      headers: { ...form.getHeaders(), ...headers },
      validateStatus: () => true,
    });
  }

  const one = [{ name: "a.txt", contents: "hello" }];

  it("lets a signed-in player upload", async () => {
    const token = sessionToken({ identifier: "user@example.com", accessToken: "oidc" });
    const response = await post(one, { Authorization: token });
    expect(response.status).toBe(200);
    expect(response.data[0].name).toBe("a.txt");
    expect(uploadFile).toHaveBeenCalledTimes(1);
  });

  it("lets a guest upload (a guest has a game session without a sign-in)", async () => {
    const token = sessionToken({ identifier: "3f1c2b8e-guest-uuid" });
    const response = await post(one, { Authorization: token });
    expect(response.status).toBe(200);
    expect(uploadFile).toHaveBeenCalledTimes(1);
  });

  it("lets the bot server upload with its service token and no session", async () => {
    const response = await post(one, { "x-bot-service-token": BOT_TOKEN });
    expect(response.status).toBe(200);
    expect(uploadFile).toHaveBeenCalledTimes(1);
  });

  // Orbit's address is set here, and Orbit gives players no room token: the session is what lets them in.
  it("lets a player upload with no room token", async () => {
    const form = new FormData();
    form.append("file", Buffer.from("hello"), "a.txt");
    const response = await axios.post(`${url}/upload-file`, form.getBuffer(), {
      headers: { ...form.getHeaders(), Authorization: sessionToken({ identifier: "guest" }) },
      validateStatus: () => true,
    });
    expect(response.status).toBe(200);
  });

  it("lets a service send a file of exactly its limit", async () => {
    const exact = [{ name: "exact.txt", contents: "x".repeat(100) }];
    expect((await post(exact, { "x-bot-service-token": BOT_TOKEN })).status).toBe(200);
  });

  const big = (mb: number) => ({ name: "big.txt", contents: "x".repeat(mb * 1048576) });
  const as = (identifier: string) => ({ Authorization: sessionToken({ identifier }) });

  it("holds only so much in memory: for one request, one player, and everyone", async () => {
    // Files of up to 20 MB: one player may have 61 MB on the way, all players 122 MB.
    const tooMuch = await post([big(20), big(20), big(20), big(3)], as("a"));
    expect(tooMuch.status).toBe(413);
    expect(uploadFile).not.toHaveBeenCalled();
    // What it sent stays counted until its request is over
    await new Promise((resolve) => setTimeout(resolve, uploadTiming.refusalMs + 500));

    let finish: () => void = () => undefined;
    const stored = new Promise<string>((resolve) => (finish = () => resolve("stored.txt")));
    uploadFile.mockImplementation(() => stored);
    const sent = ["a", "a", "a"].map((who) => post([big(20)], as(who)));
    while (uploadFile.mock.calls.length < 3) await new Promise((resolve) => setTimeout(resolve, 10));
    // One player's own limit, while others still get in
    expect((await post([big(3)], as("a"))).status).toBe(503);
    sent.push(...["b", "b", "b"].map((who) => post([big(20)], as(who))));
    while (uploadFile.mock.calls.length < 6) await new Promise((resolve) => setTimeout(resolve, 10));
    const busy = await post([big(3)], as("c"));
    expect(busy.status).toBe(503);
    expect(busy.data).toEqual({ message: "busy" });
    // A refused connection is not used again
    expect(busy.headers.connection).toBe("close");

    finish();
    expect((await Promise.all(sent)).map((response) => response.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect((await post([big(3)], as("a"))).status).toBe(200);
  }, 60_000);

  /** Starts an upload of `mb` and then says nothing more. */
  function stall(identifier: string, mb: number, sent: () => void = () => undefined): Promise<number> {
    const form = body([big(mb)]);
    const bytes = form.getBuffer();
    return new Promise((resolve) => {
      const request = http.request(`${url}/upload-file`, {
        method: "POST",
        headers: { ...form.getHeaders(), ...as(identifier), "content-length": String(bytes.length) },
      });
      let status = 0;
      request.on("response", (response) => {
        status = response.statusCode ?? 0;
        response.resume();
      });
      request.on("error", () => undefined);
      request.on("close", () => resolve(status));
      request.write(bytes.subarray(0, bytes.length - 100), () => sent());
    });
  }

  it("cuts off a sender that goes quiet, and gives the room back", async () => {
    uploadTiming.idleMs = 500;
    uploadTiming.refusalMs = 100;
    try {
      const statuses = await Promise.all([stall("a", 20), stall("a", 20), stall("a", 20)]);
      expect(statuses).toEqual([408, 408, 408]);
      expect((await post([big(20), big(20), big(20)], as("a"))).status).toBe(200);
    } finally {
      uploadTiming.idleMs = 60_000;
      uploadTiming.refusalMs = 2_000;
    }
  }, 30_000);

  it("gives a full room to a newer upload by cutting the one that has been arriving longest", async () => {
    uploadTiming.idleMs = 3_000;
    uploadTiming.slowMs = 200;
    uploadTiming.refusalMs = 100;
    try {
      // Two players who send everything but the end, and fill the shared room
      let handedOver = 0;
      const parked = ["d", "d", "d", "e", "e", "e"].map((who) => stall(who, 20, () => handedOver++));
      while (handedOver < 6) await new Promise((resolve) => setTimeout(resolve, 10));
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect((await post([big(3)], as("f"))).status).toBe(200);
      const statuses = await Promise.all(parked);
      // At least one made way, and was told why; the rest were cut later for going quiet
      expect(statuses.filter((status) => status === 503).length).toBeGreaterThan(0);
      expect(statuses.filter((status) => status === 408).length).toBeGreaterThan(0);
    } finally {
      uploadTiming.idleMs = 60_000;
      uploadTiming.slowMs = 30_000;
      uploadTiming.refusalMs = 2_000;
    }
  }, 30_000);

  it("cuts nobody when cutting would not free enough", async () => {
    uploadTiming.idleMs = 3_000;
    uploadTiming.slowMs = 200;
    uploadTiming.refusalMs = 100;
    let finish: () => void = () => undefined;
    const stored = new Promise<string>((resolve) => (finish = () => resolve("stored.txt")));
    uploadFile.mockImplementation(() => stored);
    try {
      // 120 MB being stored, which is never cut, and one small quiet upload
      const sent = ["g", "g", "g", "h", "h", "h"].map((who) => post([big(20)], as(who)));
      while (uploadFile.mock.calls.length < 6) await new Promise((resolve) => setTimeout(resolve, 10));
      const small = stall("i", 1);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect((await post([big(3)], as("j"))).status).toBe(503);
      expect(await small).toBe(408);
      finish();
      expect((await Promise.all(sent)).map((response) => response.status)).toEqual([200, 200, 200, 200, 200, 200]);
    } finally {
      finish();
      uploadTiming.idleMs = 60_000;
      uploadTiming.slowMs = 30_000;
      uploadTiming.refusalMs = 2_000;
    }
  }, 30_000);

  it.each([
    ["nothing", {}],
    ["a wrong service token", { "x-bot-service-token": "nope" }],
    ["a token signed with another key", { Authorization: sessionToken({ identifier: "x" }, "another-key") }],
    ["an expired token", { Authorization: sessionToken({ identifier: "x" }, SECRET, { expiresIn: -10 }) }],
    ["a token without an identifier", { Authorization: sessionToken({ accessToken: "oidc" }) }],
    ["some text that is not a token", { Authorization: "hello" }],
  ])("refuses an upload that comes with %s, and stores nothing", async (_name, headers) => {
    const response = await post(one, headers as Record<string, string>);
    expect(response.status).toBe(401);
    expect(response.data).toEqual({ message: "not-logged" });
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it("checks audio authorization first, then the independent broadcast limit and signature", async () => {
    const token = sessionToken({ identifier: "test-player", accessToken: "test-oidc" });
    async function postAudio(size: number, auth: string, valid = true) {
      const form = new FormData();
      const wave = Buffer.alloc(size);
      if (valid) {
        wave.write("RIFF");
        wave.write("WAVEfmt ", 8);
      }
      form.append("file", wave, { filename: "test.wav", contentType: "audio/wav" });
      return axios.post(`${url}/upload-audio-message`, form.getBuffer(), {
        headers: { ...form.getHeaders(), Authorization: auth },
        validateStatus: () => true,
      });
    }
    await orbitSays({ broadcastAudioMb: 1, personFileMb: 20 });
    config.mockClear();
    expect((await postAudio(16, "")).status).toBe(401);
    expect(config).not.toHaveBeenCalled();
    expect((await postAudio(16, token, false)).status).toBe(415);
    const over = await postAudio(1048577, token);
    expect(over.status).toBe(413);
    expect(over.data.maxFileSize).toBe(1048576);
    expect(uploadTempFile).not.toHaveBeenCalled();
    expect((await postAudio(1048576, token)).status).toBe(200);
    expect(uploadTempFile).toHaveBeenCalledTimes(1);
  });

  it.each([19.9, 20, 20.1])("uses the inclusive person limit at %s MB", async (mb) => {
    const token = sessionToken({ identifier: "guest" });
    const response = await post([{ name: "sample.txt", contents: "x".repeat(Math.round(mb * 1048576)) }], { Authorization: token });
    expect(response.status).toBe(mb > 20 ? 413 : 200);
    if (mb > 20) expect(response.data).toEqual({ message: "file-too-big", maxFileSize: 20 * 1048576 });
    expect(uploadFile).toHaveBeenCalledTimes(mb > 20 ? 0 : 1);
  });

  it("takes changed settings before storage, including a smaller count and no partial batch", async () => {
    const token = sessionToken({ identifier: "guest" });
    await orbitSays({ personFileMb: 1, filesPerSend: 2 });
    const response = await post([...one, { name: "over.txt", contents: "x".repeat(1048577) }], { Authorization: token });
    expect(response.status).toBe(413);
    expect(response.data).toEqual({ message: "file-too-big", maxFileSize: 1048576 });
    expect(uploadFile).not.toHaveBeenCalled();
    await orbitSays({ personFileMb: 2, filesPerSend: 1 });
    expect((await post([...one, ...one], { Authorization: token })).status).toBe(400);
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it("never makes an upload wait for Orbit: a slow Orbit leaves the last limits in force", async () => {
    const token = sessionToken({ identifier: "guest" });
    await resetChatFileLimits();
    let release: () => void = () => undefined;
    config.mockReset().mockImplementation(() => new Promise<Response>((resolve) => {
      release = () => resolve(Response.json({ values: { personFileMb: 20 } }));
    }));
    const started = Date.now();
    const response = await post([{ name: "sample.txt", contents: "x".repeat(1048576 * 12) }], { Authorization: token });
    expect(response.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(config).toHaveBeenCalledTimes(1);
    // 20 MB is the built-in person limit while Orbit has said nothing
    expect((await post([{ name: "big.txt", contents: "x".repeat(1048576 * 21) }], { Authorization: token })).status).toBe(413);
    // Asked once, not once per upload
    expect(config).toHaveBeenCalledTimes(1);
    release();
    await limitsSettled();
  });

  it("asks Orbit again once its answer is old, and takes the new limit for the uploads after that", async () => {
    const token = sessionToken({ identifier: "guest" });
    await orbitSays({ personFileMb: 20 });
    config.mockClear();
    ageChatFileLimits(11_000);
    config.mockImplementation(() => Promise.resolve(Response.json({ values: { personFileMb: 1 } })));
    // This upload still runs on the old limit; the read it starts lands in the background
    expect((await post([{ name: "a.txt", contents: "x".repeat(1048577) }], { Authorization: token })).status).toBe(200);
    await limitsSettled();
    expect(config).toHaveBeenCalledTimes(1);
    expect((await post([{ name: "b.txt", contents: "x".repeat(1048577) }], { Authorization: token })).status).toBe(413);
    expect(config).toHaveBeenCalledTimes(1);
  });

  it("preserves the separate service limit even when a person can send more", async () => {
    config.mockClear();
    const response = await post([{ name: "big.txt", contents: "x".repeat(500) }], { "x-bot-service-token": BOT_TOKEN });
    expect(response.status).toBe(413);
    expect(response.data).toEqual({ message: "file-too-big", maxFileSize: "100" });
    expect(uploadFile).not.toHaveBeenCalled();
    expect(config).not.toHaveBeenCalled();
  });

  it("accepts ten files and refuses an eleventh, with the same answer as before", async () => {
    const token = sessionToken({ identifier: "guest" });
    const files = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ name: `f${index}.txt`, contents: "hi" }));

    expect((await post(files(10), { Authorization: token })).status).toBe(200);
    expect(uploadFile).toHaveBeenCalledTimes(10);

    uploadFile.mockClear();
    const tooMany = await post(files(11), { Authorization: token });
    expect(tooMany.status).toBe(400);
    expect(tooMany.data).toEqual({ message: "too-many-files" });
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it("still refuses a blocked file type", async () => {
    const token = sessionToken({ identifier: "guest" });
    const response = await post([{ name: "run.exe", contents: "x" }], { Authorization: token });
    expect(response.status).toBe(500);
    expect(uploadFile).not.toHaveBeenCalled();
  });

  describe("deleting", () => {
    it("is refused to a player, even with a real session", async () => {
      const token = sessionToken({ identifier: "user@example.com", accessToken: "oidc" });
      const response = await axios.delete(`${url}/upload-file/stored.txt`, {
        headers: { Authorization: token },
        validateStatus: () => true,
      });
      expect(response.status).toBe(401);
      expect(deleteFileById).not.toHaveBeenCalled();
    });

    it("is refused to anybody without the service token", async () => {
      const response = await axios.delete(`${url}/upload-file/stored.txt`, { validateStatus: () => true });
      expect(response.status).toBe(401);
      expect(deleteFileById).not.toHaveBeenCalled();
    });

    it("works for our own services", async () => {
      const response = await axios.delete(`${url}/upload-file/stored.txt`, {
        headers: { "x-bot-service-token": BOT_TOKEN },
        validateStatus: () => true,
      });
      expect(response.status).toBe(200);
      expect(deleteFileById).toHaveBeenCalledWith("stored.txt");
    });
  });
});
