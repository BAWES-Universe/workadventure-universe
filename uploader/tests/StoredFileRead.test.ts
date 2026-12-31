import http from "http";
import { AddressInfo, Socket } from "net";
import { PassThrough, pipeline } from "stream";
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { S3StorageProvider } from "../src/Service/S3StorageProvider";

describe("reading a stored file from storage", () => {
  let storage: http.Server;
  let endpoint: string;
  let closed: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => (closed = resolve));
  const open = new Set<Socket>();

  beforeAll((done) => {
    // Sends the start of a large file and then waits, as a slow download does
    storage = http.createServer((request, response) => {
      open.add(request.socket);
      if (request.method !== "GET") {
        response.end();
        return;
      }
      request.socket.once("close", () => closed());
      response.writeHead(200, { "Content-Length": String(10 * 1024 * 1024) });
      response.write(Buffer.alloc(64 * 1024));
    });
    storage.listen(0, () => {
      endpoint = `http://127.0.0.1:${(storage.address() as AddressInfo).port}`;
      done();
    });
  });

  afterAll((done) => {
    open.forEach((socket) => socket.destroy());
    storage.close(() => done());
  });

  it("ends the request to storage when the download is cancelled", async () => {
    const provider = new S3StorageProvider("bucket", "us-east-1", endpoint, "test", "test");
    const out = new PassThrough();
    pipeline(provider.read("a.pdf"), out, () => undefined);
    out.once("data", () => out.destroy());

    await expect(ended).resolves.toBeUndefined();
  }, 5000);
});
