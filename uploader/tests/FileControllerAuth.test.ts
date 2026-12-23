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
const deleteFileById = jest.fn<(id: string) => Promise<void>>();
jest.mock("../src/Service/UploaderService", () => ({
  uploaderService: {
    uploadFile: (name: string) => uploadFile(name),
    deleteFileById: (id: string) => deleteFileById(id),
  },
  CdnNotConfiguredError: class CdnNotConfiguredError extends Error {},
}));
jest.mock("../src/Service/StorageProviderService", () => ({
  getCdnProvider: () => undefined,
  isCdnConfigured: () => false,
}));

import { FileController } from "../src/Controller/FileController";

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

  beforeAll(async () => {
    const app = express();
    app.use(bodyParser.json());
    app.use(bodyParser.urlencoded({ extended: true }));
    new FileController(app);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    url = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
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

  it("refuses a file over the size limit before storing anything, with the same answer as before", async () => {
    const token = sessionToken({ identifier: "guest" });
    const response = await post([{ name: "big.txt", contents: "x".repeat(500) }], { Authorization: token });
    expect(response.status).toBe(413);
    expect(response.data).toEqual({ message: "file-too-big", maxFileSize: "100" });
    expect(uploadFile).not.toHaveBeenCalled();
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

  describe("before a room is entered, with no room token", () => {
    const guest = () => sessionToken({ identifier: "3f1c2b8e-guest-uuid" });

    function postWithout(names: string[], token: string | undefined, purpose?: string, contents = "hello") {
      const form = new FormData();
      names.forEach((name) => form.append("file", Buffer.from(contents), name));
      if (purpose) form.append("purpose", purpose);
      return axios.post(`${url}/upload-file`, form.getBuffer(), {
        headers: { ...form.getHeaders(), ...(token ? { Authorization: token } : {}) },
        validateStatus: () => true,
      });
    }

    it.each(["photo.PNG", "notes.txt", "Voice message.m4a", "Voice message.weba", "paper.pdf"])(
      "takes a guest's %s for the guest Brick, with its receipt",
      async (name) => {
        const response = await postWithout([name], guest(), "guest-brick");
        expect(response.status).toBe(200);
        expect(response.data[0].receipt).toEqual(expect.any(String));
        expect(uploadFile).toHaveBeenCalledTimes(1);
      }
    );

    it.each(["page.html", "drawing.svg", "bundle.zip", "film.mp4", "noextension"])(
      "does not take %s, and stores nothing",
      async (name) => {
        const response = await postWithout([name], guest(), "guest-brick");
        expect(response.status).toBe(415);
        expect(response.data).toEqual({ message: "type-not-taken" });
        expect(uploadFile).not.toHaveBeenCalled();
      }
    );

    it.each([
      ["another purpose", ["a.txt"], guest(), "chat-file"],
      ["no purpose", ["a.txt"], guest(), undefined],
      [
        "a signed-in session",
        ["a.txt"],
        sessionToken({ identifier: "user@example.com", accessToken: "oidc" }),
        "guest-brick",
      ],
    ])("still asks for a room token with %s", async (_what, names, token, purpose) => {
      const response = await postWithout(names, token, purpose);
      expect(response.status).toBe(401);
      expect(response.data).toEqual({ message: "not-logged" });
      expect(uploadFile).not.toHaveBeenCalled();
    });

    it("takes one file at a time", async () => {
      const response = await postWithout(["a.txt", "b.txt"], guest(), "guest-brick");
      expect(response.status).toBe(400);
      expect(response.data).toEqual({ message: "one-file-per-upload" });
      expect(uploadFile).not.toHaveBeenCalled();
    });

    it("needs a game session", async () => {
      expect((await postWithout(["a.txt"], undefined, "guest-brick")).status).toBe(401);
      expect((await postWithout(["a.txt"], "hello", "guest-brick")).status).toBe(401);
      expect(uploadFile).not.toHaveBeenCalled();
    });

    it("keeps the uploader's size limit", async () => {
      const response = await postWithout(["big.txt"], guest(), "guest-brick", "x".repeat(500));
      expect(response.status).toBe(413);
      expect(uploadFile).not.toHaveBeenCalled();
    });
  });

  describe("a guest's upload for the guest Brick, with a room token", () => {
    const guest = () => sessionToken({ identifier: "3f1c2b8e-guest-uuid" });
    const signedIn = () => sessionToken({ identifier: "user@example.com", accessToken: "oidc" });

    function postInRoom(names: string[], token: string, purpose: string) {
      const form = body(names.map((name) => ({ name, contents: "hello" })));
      form.append("purpose", purpose);
      return axios.post(`${url}/upload-file`, form.getBuffer(), {
        headers: { ...form.getHeaders(), Authorization: token },
        validateStatus: () => true,
      });
    }

    it("takes one picture, document or sound", async () => {
      expect((await postInRoom(["photo.png"], guest(), "guest-brick")).status).toBe(200);
      expect(uploadFile).toHaveBeenCalledTimes(1);
    });

    it.each([
      [["a.txt", "b.txt"], 400, "one-file-per-upload"],
      [["film.mp4"], 415, "type-not-taken"],
      [["page.html"], 415, "type-not-taken"],
    ])("follows the same rules as before a room: %s", async (names, status, message) => {
      const response = await postInRoom(names, guest(), "guest-brick");
      expect(response.status).toBe(status);
      expect(response.data).toEqual({ message });
      expect(uploadFile).not.toHaveBeenCalled();
    });

    it.each([
      ["a signed-in player", signedIn(), "guest-brick"],
      ["a guest's chat file", guest(), "chat-file"],
    ])("leaves %s as before", async (_who, token, purpose) => {
      expect((await postInRoom(["film.mp4", "bundle.zip"], token, purpose)).status).toBe(200);
      expect(uploadFile).toHaveBeenCalledTimes(2);
    });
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
