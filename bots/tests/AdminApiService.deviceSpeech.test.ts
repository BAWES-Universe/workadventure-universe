/**
 * A device turn's sound at Orbit (device link contract v2.2, part 8): claimed with the longest it may take and who pays, and
 * counted only on Orbit's own yes.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
    const claim = () => service.claimDeviceSpeech('dev:d:s:t', 30, 'universe-ai', 1000);
    const names = () => new Set(asked.map((call) => (call.body as { claim: string }).claim));

    it('is claimed with a name, the longest it may take and whose key makes it', async () => {
        answers = [{ status: 200, body: '{"speak":true}' }];
        const name = await claim();
        expect(name).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
        expect(asked).toEqual([{ url: '/api/devices/turns/speak', body: { turnId: 'dev:d:s:t', claim: name, seconds: 30, payer: 'universe-ai' } }]);
    });

    it('asks again under the same name when the answer is lost', async () => {
        answers = [{ status: 500, body: '{}' }, { status: 200, body: '{"speak":true}' }];
        const name = await claim();
        expect(asked).toHaveLength(2);
        expect(names()).toEqual(new Set([name]));
    });

    it('takes the claim back when no answer ever comes, and asks nothing more after a clear no', async () => {
        answers = [{ status: 500, body: '{}' }, { status: 500, body: '{}' }, { status: 200, body: '{"recorded":true}' }];
        expect(await claim()).toBeNull();
        await vi.waitFor(() => expect(asked).toHaveLength(3));
        expect(asked.map((call) => call.url)).toEqual([...Array(2).fill('/api/devices/turns/speak'), '/api/devices/turns/spoken']);
        expect(asked[2].body).toMatchObject({ seconds: 0 });
        expect(names().size).toBe(1);

        asked = [];
        answers = [{ status: 200, body: '{"speak":false}' }];
        expect(await claim()).toBeNull();
        expect(asked).toHaveLength(1);
    });

    it('takes an answer that is neither yes nor no as no answer', async () => {
        for (const body of ['{}', '<html>busy</html>']) {
            asked = [];
            answers = [{ status: 200, body }, { status: 200, body }, { status: 200, body: '{"recorded":true}' }];
            expect(await claim()).toBeNull();
            await vi.waitFor(() => expect(asked).toHaveLength(3));
            expect(asked.map((call) => call.url)).toEqual([...Array(2).fill('/api/devices/turns/speak'), '/api/devices/turns/spoken']);
            expect(asked[2].body).toMatchObject({ seconds: 0 });
        }
    });

    it('does not keep the caption waiting for the take-back', async () => {
        const slow = vi.spyOn(service, 'recordDeviceSpeech').mockReturnValue(new Promise<void>(() => undefined));
        answers = [{ status: 500, body: '{}' }, { status: 500, body: '{}' }];
        expect(await claim()).toBeNull();
        expect(slow).toHaveBeenCalledTimes(1);
        slow.mockRestore();
    });

    it('is counted only once Orbit says so, and asked again until then', async () => {
        answers = [{ status: 500, body: '{}' }, { status: 200, body: '{"recorded":false}' }, { status: 200, body: '{"recorded":true}' }];
        await service.recordDeviceSpeech('dev:d:s:t', 'claim-1', 3, 'owner', 1000);
        expect(asked).toHaveLength(3);
        expect(asked[2]).toEqual({ url: '/api/devices/turns/spoken', body: { turnId: 'dev:d:s:t', claim: 'claim-1', seconds: 3, payer: 'owner' } });
    });

    it('fails after three tries without that yes, and sends it again later', async () => {
        service.deviceSpeechLaterMs = [20, 20];
        answers = [{ status: 500, body: '{}' }, { status: 500, body: '{}' }, { status: 500, body: '{}' }, { status: 500, body: '{}' }, { status: 200, body: '{"recorded":true}' }];
        await expect(service.recordDeviceSpeech('dev:d:s:t', 'claim-1', 3, 'owner', 1000)).rejects.toThrow('did not take');
        expect(asked).toHaveLength(3);
        await vi.waitFor(() => expect(asked).toHaveLength(5));
    });
});

describe("whether a device turn may still be worked on", () => {
  it("is Orbit's own yes or no, and anything else is no answer", async () => {
    for (const [body, live] of [
      ['{"live":true}', true],
      ['{"live":false}', false],
      ["{}", null],
      ["<html>gateway page</html>", null],
      ['{"live":"yes"}', null],
    ] as const) {
      answers = [{ status: 200, body }];
      expect(await service.deviceTurnLive("dev:d:s:t", 2000), body).toBe(live);
    }
  });

  it("is not asked over plain http to a public address", async () => {
    const open = new AdminApiService("http://orbit.example.com", "admin-token");
    expect(await open.deviceTurnLive("dev:d:s:t", 200)).toBeNull();
    await expect(open.redeemDeviceTurn("bdu_x", 200)).rejects.toThrow("could not take a device turn");
    await expect(open.getVoiceActive("bot", 200)).rejects.toThrow("use https");
  });
});
