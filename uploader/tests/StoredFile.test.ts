import { AddressInfo } from "net";
import http from "http";
import { Readable } from "stream";
import axios from "axios";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";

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
    return "https://bots.cdn.test/";
  },
  get S3_CDN_USER_REFS_BUCKET() {
    return "user-refs";
  },
  get S3_CDN_BOT_GENS_BUCKET() {
    return "bot-gens";
  },
}));

const ID = "0b5c1a6e-3f2d-4c8b-9a71-2e4f6d8c0a1b.pdf";
const BODY = "0123456789";

const sizeOf = jest.fn<(key: string) => Promise<number | undefined>>();
const read = jest.fn((_key: string, part?: { start: number; end: number }) =>
  Readable.from([Buffer.from(part ? BODY.slice(part.start, part.end + 1) : BODY)])
);
jest.mock("../src/Service/UploaderService", () => ({
  uploaderService: {},
  CdnNotConfiguredError: class CdnNotConfiguredError extends Error {},
}));
jest.mock("../src/Service/StorageProviderService", () => ({
  getCdnProvider: () => ({ sizeOf, read }),
  isCdnConfigured: () => true,
}));

import { FileController, storedFileOf } from "../src/Controller/FileController";

describe("a stored chat file's bytes", () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    const app = express();
    new FileController(app);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    url = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    sizeOf.mockReset();
    sizeOf.mockResolvedValue(BODY.length);
    read.mockClear();
  });

  const open = (link: string, headers: Record<string, string> = {}) =>
    axios.get(`${url}/stored-file?link=${encodeURIComponent(link)}`, {
      headers,
      responseType: "text",
      transformResponse: (data: string) => data,
      validateStatus: () => true,
    });

  it("is read from a bucket's public link, and served so it can never run as a page here", async () => {
    const response = await open(`https://bots.cdn.test/${ID}`);
    expect(response.status).toBe(200);
    expect(response.data).toBe(BODY);
    expect(response.headers["content-type"]).toBe("application/octet-stream");
    expect(response.headers["content-disposition"]).toBe("attachment");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
    expect(read).toHaveBeenCalledWith(ID, undefined);
  });

  it("is read from the uploader's own lasting link too", () => {
    expect(storedFileOf(`http://uploader.test/chat-file/user-refs/${ID}`)).toEqual({ bucket: "user-refs", id: ID });
  });

  it("gives one part of a file when asked, for a video or a song to seek", async () => {
    const response = await open(`https://bots.cdn.test/${ID}`, { Range: "bytes=2-5" });
    expect(response.status).toBe(206);
    expect(response.data).toBe("2345");
    expect(response.headers["content-range"]).toBe("bytes 2-5/10");
  });

  it("refuses a part past the end", async () => {
    const response = await open(`https://bots.cdn.test/${ID}`, { Range: "bytes=50-" });
    expect(response.status).toBe(416);
    expect(read).not.toHaveBeenCalled();
  });

  it("looks up nothing for any other link", async () => {
    for (const link of [
      `https://elsewhere.test/${ID}`,
      `https://bots.cdn.test.elsewhere.test/${ID}`,
      `https://bots.cdn.test/secret.txt`,
      `https://bots.cdn.test/nested/${ID}`,
      `http://uploader.test/chat-file/other-bucket/${ID}`,
      `http://169.254.169.254/latest/meta-data`,
      "",
    ]) {
      expect((await open(link)).status).toBe(404);
    }
    expect((await axios.get(`${url}/stored-file?link=a&link=b`, { validateStatus: () => true })).status).toBe(404);
    expect(sizeOf).not.toHaveBeenCalled();
  });

  it("says so when the file is gone", async () => {
    sizeOf.mockResolvedValue(undefined);
    expect((await open(`https://bots.cdn.test/${ID}`)).status).toBe(404);
  });
});
