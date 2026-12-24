/**
 * A device turn's sound at Orbit (device link contract v2.2, part 8): claimed with the longest it may take and who pays, and
 * counted only on Orbit's own yes.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import http from "http";
import type { AddressInfo } from "net";
import { AdminApiService } from "../server/AdminApiService";

let server: http.Server;
let service: AdminApiService;
let answers: { status: number; body: string }[];
let asked: { url?: string; body: unknown }[];

beforeAll(async () => {
  process.env.BOT_SERVICE_TOKEN = "service-token";
  server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      asked.push({ url: request.url, body: JSON.parse(body) });
      const answer = answers.length > 1 ? answers.shift()! : answers[0];
      response.statusCode = answer.status;
      response.setHeader("content-type", "application/json");
      response.end(answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  service = new AdminApiService(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    "admin-token"
  );
});

beforeEach(() => {
  asked = [];
  answers = [{ status: 200, body: "{}" }];
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("a device turn's sound at Orbit", () => {
  it("is claimed with the longest it may take and whose key makes it", async () => {
    answers = [{ status: 200, body: '{"speak":true}' }];
    expect(
      await service.claimDeviceSpeech("dev:d:s:t", 30, "universe-ai", 1000)
    ).toBe(true);
    expect(asked).toEqual([
      {
        url: "/api/devices/turns/speak",
        body: { turnId: "dev:d:s:t", seconds: 30, payer: "universe-ai" },
      },
    ]);
  });

  it("is counted only once Orbit says so, and asked again until then", async () => {
    answers = [
      { status: 500, body: "{}" },
      { status: 200, body: '{"recorded":false}' },
      { status: 200, body: '{"recorded":true}' },
    ];
    await service.recordDeviceSpeech("dev:d:s:t", 3, "owner", 1000);
    expect(asked).toHaveLength(3);
    expect(asked[2]).toEqual({
      url: "/api/devices/turns/spoken",
      body: { turnId: "dev:d:s:t", seconds: 3, payer: "owner" },
    });
  });

  it("fails after three tries without that yes", async () => {
    answers = [{ status: 200, body: '{"recorded":false}' }];
    await expect(
      service.recordDeviceSpeech("dev:d:s:t", 3, "owner", 1000)
    ).rejects.toThrow("did not take");
    expect(asked).toHaveLength(3);
  });
});
