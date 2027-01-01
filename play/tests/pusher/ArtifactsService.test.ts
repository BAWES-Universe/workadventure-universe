import { describe, expect, it, vi } from "vitest";
import type { AxiosResponse, InternalAxiosRequestConfig } from "axios";
import { AxiosError, AxiosHeaders } from "axios";
import { z } from "zod";
import { ArtifactsError, ArtifactsService } from "../../src/pusher/services/ArtifactsService";

vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({ ADMIN_API_URL: undefined, ADMIN_API_TOKEN: undefined }));

const ID = "11111111-1111-4111-8111-111111111111";
const viewer = { person: { signedIn: true, identifier: "uuid-alice" }, inChat: true };

const version = {
    number: 2,
    summary: "Bigger buttons",
    askedByName: "Alice",
    sizeBytes: 120,
    createdAt: "2026-10-26T10:00:00.000Z",
    url: "https://artifacts-dev.brick.vip/artifacts/x/v2-aa.html",
};
const opened = {
    artifact: {
        id: ID,
        title: "Quests board",
        kind: "app",
        makerName: "Brick",
        owner: { name: "Alice" },
        version: 2,
        openScope: "chat",
        changeScope: "owner",
        chatKind: "nearby",
        expiresAt: null,
        makerBotId: "bot1",
    },
    version,
    you: { owner: true, change: true, manage: true, copy: true, inChat: true },
};

function orbitError(status: number, data: unknown): AxiosError {
    const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
    const response: AxiosResponse = { status, statusText: "", data, headers: {}, config };
    return new AxiosError(`Request failed with status code ${status}`, "ERR_BAD_REQUEST", config, {}, response);
}

describe("ArtifactsService", () => {
    it("asks about a page's AI job as the viewer, with the address only for counting, and keeps only what the window may know", async () => {
        const http = {
            put: vi.fn(),
            post: vi.fn().mockResolvedValue({
                data: {
                    state: "on",
                    usedUp: false,
                    makersServer: true,
                    apiKey: "never",
                    text: "a story",
                    status: "ok",
                },
            }),
        };
        const service = new ArtifactsService("http://orbit", "token", http);
        expect(await service.ai(ID, { inputs: { name: "Sara" } }, viewer, "203.0.113.7")).toEqual({
            state: "on",
            usedUp: false,
            makersServer: true,
            text: "a story",
            status: "ok",
        });
        expect(http.post).toHaveBeenCalledWith(
            `http://orbit/api/artifacts/${ID}/ai`,
            { viewer, address: "203.0.113.7", inputs: { name: "Sara" } },
            { headers: { Authorization: "token" } }
        );
        http.post.mockRejectedValue(orbitError(409, { error: "changed" }));
        await expect(service.ai(ID, { stop: true }, viewer)).rejects.toEqual(new ArtifactsError("changed", 409));
    });

    it("takes an owner's view whose key has no model of its own (Orbit sends null)", async () => {
        const owner = {
            job: { instruction: "Write", sends: [{ name: "name", label: "Name" }], returns: "A story", hash: "h" },
            state: "on",
            runsOn: "k1",
            usesPerDay: 5,
            usesPerVisitor: 2,
            triesPerVisitor: 4,
            answerTokens: null,
            answerMax: 32000,
            usedToday: 0,
            keys: [{ id: "k1", name: "My key", model: null, working: false, answerMax: 32000 }],
            universeLeft: null,
            universeResetsAt: null,
            liveStillRuns: false,
            waitsForPublish: false,
        };
        const answer = { state: "on", usedUp: true, makerOut: true, makersServer: false, owner };
        const http = { put: vi.fn(), post: vi.fn().mockResolvedValue({ data: answer }) };
        const service = new ArtifactsService("http://orbit", "token", http);
        expect(await service.ai(ID, {}, viewer)).toEqual(answer);
    });

    it("is unavailable without an admin", async () => {
        const http = { put: vi.fn(), post: vi.fn() };
        const service = new ArtifactsService(undefined, undefined, http);
        expect(service.isEnabled()).toBe(false);
        await expect(service.open(ID, viewer)).rejects.toEqual(new ArtifactsError("artifacts_unavailable", 503));
        expect(http.post).not.toHaveBeenCalled();
    });

    it("asks for a page's checkout and an order's state as the viewer, and keeps only what the window may know (game #2044)", async () => {
        const answer = {
            orderId: "o1",
            checkoutUrl: "https://checkout.examplepay.com/c1",
            app: "Example",
            amount: "1.000",
            currency: "KWD",
            apiKey: "sk_live_never",
        };
        const http = { put: vi.fn(), post: vi.fn(() => Promise.resolve({ data: answer })) };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        const started = await service.pay(ID, { start: true }, viewer);
        expect(http.post).toHaveBeenCalledWith(
            `https://orbit.test/api/artifacts/${ID}/pay`,
            { viewer, start: true },
            { headers: { Authorization: "secret" } }
        );
        expect(started).toEqual({ orderId: "o1", checkoutUrl: "https://checkout.examplepay.com/c1", app: "Example" });
        http.post.mockResolvedValueOnce({ data: { status: "paid", checkoutUrl: null, testPayment: true } } as never);
        expect(await service.pay(ID, { order: "o1" }, viewer)).toEqual({
            status: "paid",
            checkoutUrl: null,
            testPayment: true,
        });
        http.post.mockRejectedValueOnce(orbitError(429, { error: "limit" }));
        await expect(service.pay(ID, { start: true }, viewer)).rejects.toEqual(new ArtifactsError("limit", 429));
    });

    it("keeps whether a restore found the buyer's own order or a receipt's (via), and drops a word it does not know", async () => {
        const http = { put: vi.fn(), post: vi.fn() };
        const service = new ArtifactsService("http://orbit", "token", http);
        http.post.mockResolvedValueOnce({ data: { status: "checking", via: "own", pollAfterMs: 2000 } });
        expect(await service.pay(ID, { restore: true }, viewer)).toEqual({
            status: "checking",
            via: "own",
            pollAfterMs: 2000,
        });
        http.post.mockResolvedValueOnce({ data: { status: "checking", via: "receipt", orderId: "o1" } });
        expect(await service.pay(ID, { restore: true }, viewer)).toMatchObject({ via: "receipt", orderId: "o1" });
        http.post.mockResolvedValueOnce({ data: { status: "checking", via: "somebody" } });
        expect(await service.pay(ID, { restore: true }, viewer)).toEqual({ status: "checking" });
    });

    it("keeps Orbit's 'unsure' on a start's 409 refusal (an order may have been made), and nothing else about a plain refusal", async () => {
        const http = { put: vi.fn(), post: vi.fn() };
        const service = new ArtifactsService("http://orbit", "token", http);
        http.post.mockRejectedValueOnce(orbitError(409, { error: "unavailable", unsure: true }));
        await expect(service.pay(ID, { start: true, intentId: "w1234567890" }, viewer)).rejects.toEqual(
            new ArtifactsError("unavailable", 409, true)
        );
        http.post.mockRejectedValueOnce(orbitError(409, { error: "unavailable" }));
        const clear = await service.pay(ID, { start: true, intentId: "w1234567890" }, viewer).catch((e) => e);
        expect(clear).toMatchObject({ code: "unavailable", status: 409, unsure: false });
        // Only a real true counts
        http.post.mockRejectedValueOnce(orbitError(409, { error: "unavailable", unsure: "yes" }));
        const odd = await service.pay(ID, { start: true, intentId: "w1234567890" }, viewer).catch((e) => e);
        expect(odd).toMatchObject({ code: "unavailable", status: 409, unsure: false });
    });

    it("keeps longWait on a checking answer (a closed order the service has not settled), and drops anything that is not true without losing the answer", async () => {
        const http = { put: vi.fn(), post: vi.fn() };
        const service = new ArtifactsService("http://orbit", "token", http);
        http.post.mockResolvedValueOnce({
            data: { status: "checking", via: "own", orderId: "o1", longWait: true, pollAfterMs: 3000 },
        });
        expect(await service.pay(ID, { restore: true }, viewer)).toEqual({
            status: "checking",
            via: "own",
            orderId: "o1",
            longWait: true,
            pollAfterMs: 3000,
        });
        const odds = [false, "true", 1, null, { a: 1 }];
        for (const odd of odds) {
            http.post.mockResolvedValueOnce({ data: { status: "checking", orderId: "o1", longWait: odd } });
        }
        const answers = await Promise.all(
            odds.map(() => service.pay(ID, { check: true, orderId: "o1" } as never, viewer))
        );
        for (const answer of answers) {
            expect(answer).toMatchObject({ status: "checking", orderId: "o1" });
            expect(answer.longWait).toBeUndefined();
        }
        // an older Orbit says nothing of it
        http.post.mockResolvedValueOnce({ data: { status: "checking", orderId: "o1" } });
        expect((await service.pay(ID, { check: true, orderId: "o1" } as never, viewer)).longWait).toBeUndefined();
    });

    it("keeps the status of an answer whose pollAfterMs is odd (a fraction, a negative, a huge number, a word)", async () => {
        const http = { put: vi.fn(), post: vi.fn() };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        const answers = [
            [1500.5, 1500.5],
            [-5, -5],
            [99_999_999, 99_999_999],
            ["soon", undefined],
        ] as const;
        for (const [odd] of answers) {
            http.post.mockResolvedValueOnce({ data: { status: "paid", orderId: "o1", pollAfterMs: odd } } as never);
        }
        const told = await Promise.all(
            answers.map(() => service.pay(ID, { check: true, orderId: "o1" } as never, viewer))
        );
        expect(told.map((answer) => answer.status)).toEqual(["paid", "paid", "paid", "paid"]);
        expect(told.map((answer) => answer.pollAfterMs)).toEqual(answers.map(([, kept]) => kept));
    });

    it("sends a wish, a check, a restore and a guest's code to Orbit, and keeps what a window needs of the answer (pollAfterMs, none, paidAt)", async () => {
        const http = { put: vi.fn(), post: vi.fn() };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        const code = "R".repeat(43);
        http.post.mockResolvedValueOnce({
            data: {
                orderId: "o1",
                checkoutUrl: "https://checkout.examplepay.com/c1",
                app: "Example",
                amount: "1.000",
                currency: "KWD",
                reused: true,
            },
        } as never);
        expect(await service.pay(ID, { start: true, intentId: "w1234567890", recoveryCode: code }, viewer)).toEqual({
            orderId: "o1",
            checkoutUrl: "https://checkout.examplepay.com/c1",
            app: "Example",
            reused: true,
        });
        expect(http.post).toHaveBeenLastCalledWith(
            `https://orbit.test/api/artifacts/${ID}/pay`,
            { viewer, start: true, intentId: "w1234567890", recoveryCode: code },
            { headers: { Authorization: "secret" } }
        );
        http.post.mockResolvedValueOnce({
            data: {
                status: "checking",
                checkoutUrl: null,
                testPayment: false,
                orderId: "o1",
                pollAfterMs: 5000,
                secret: "x",
            },
        } as never);
        expect(await service.pay(ID, { check: true, intentId: "w1234567890", recoveryCode: code }, viewer)).toEqual({
            status: "checking",
            checkoutUrl: null,
            testPayment: false,
            orderId: "o1",
            pollAfterMs: 5000,
        });
        http.post.mockResolvedValueOnce({
            data: {
                status: "paid",
                testPayment: false,
                orderId: "o9",
                pollAfterMs: 3000,
                paidAt: "2026-11-19T08:00:00.000Z",
            },
        } as never);
        expect(await service.pay(ID, { restore: true, recoveryCode: code, receiptCode: code }, viewer)).toMatchObject({
            status: "paid",
            orderId: "o9",
            paidAt: "2026-11-19T08:00:00.000Z",
        });
        http.post.mockResolvedValueOnce({
            data: { status: "none", testPayment: false, orderId: null, pollAfterMs: 3000 },
        } as never);
        expect(await service.pay(ID, { restore: true, recoveryCode: code }, viewer)).toMatchObject({
            status: "none",
            orderId: null,
        });
        // A guest with no usable code is refused in words, not turned into a different error
        http.post.mockRejectedValueOnce(orbitError(400, { error: "buyer_required" }));
        await expect(service.pay(ID, { restore: true }, viewer)).rejects.toEqual(
            new ArtifactsError("buyer_required", 400)
        );
    });

    it("keeps who Orbit says the asking buyer is (account or guest) on every answer, and drops a word it does not know", async () => {
        const http = { put: vi.fn(), post: vi.fn() };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        http.post.mockResolvedValueOnce({
            data: { orderId: "o1", checkoutUrl: "https://checkout.examplepay.com/c1", app: "Example", buyer: "guest" },
        } as never);
        expect(
            await service.pay(ID, { start: true, intentId: "w1234567890", recoveryCode: "c".repeat(43) }, viewer)
        ).toMatchObject({ buyer: "guest" });
        http.post.mockResolvedValueOnce({ data: { status: "paid", testPayment: false, buyer: "account" } } as never);
        expect(
            await service.pay(ID, { check: true, intentId: "w1234567890", recoveryCode: "c".repeat(43) }, viewer)
        ).toMatchObject({ buyer: "account" });
        http.post.mockResolvedValueOnce({ data: { status: "none", buyer: "someone else" } } as never);
        const other = await service.pay(ID, { restore: true, recoveryCode: "c".repeat(43) }, viewer);
        expect(other).toEqual({ status: "none" });
    });

    it("opens an artifact as the viewer, with the admin token, and keeps only what the game uses", async () => {
        const http = { put: vi.fn(), post: vi.fn(() => Promise.resolve({ data: opened })) };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        const answer = await service.open(ID, viewer, 2);
        expect(http.post).toHaveBeenCalledWith(
            `https://orbit.test/api/artifacts/${ID}/open`,
            { viewer, version: 2 },
            { headers: { Authorization: "secret", "X-Artifact-Intent": "lookup" } }
        );
        expect(answer.version.url).toBe(version.url);
        expect(answer.you).toEqual({ owner: true, change: true, manage: true, copy: true, inChat: true });
        expect(answer.artifact).not.toHaveProperty("makerBotId");
        // An address of the bucket's never stops: nothing to tell about its life
        expect(answer.version).not.toHaveProperty("urlLifeMs");
        expect(answer.version).not.toHaveProperty("urlHasMedia");
    });

    it("keeps only a valid receipt for a non-owner window, without breaking older or malformed replies", async () => {
        const renderToken = `22222222-2222-4222-8222-222222222222.2.1700000000000.${"a".repeat(43)}.${"b".repeat(43)}`;
        const other = { ...opened, you: { ...opened.you, owner: false }, renderToken };
        const http = { put: vi.fn(), post: vi.fn().mockResolvedValue({ data: other }) };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        expect((await service.open(ID, viewer, 2, "window")).renderToken).toBe(renderToken);
        expect(http.post).toHaveBeenCalledWith(
            `https://orbit.test/api/artifacts/${ID}/open`,
            { viewer, version: 2 },
            { headers: { Authorization: "secret", "X-Artifact-Intent": "window" } }
        );
        expect((await service.open(ID, viewer, 2)).renderToken).toBeUndefined();
        http.post.mockResolvedValueOnce({ data: { ...opened, renderToken } });
        expect((await service.open(ID, viewer, 2, "window")).renderToken).toBeUndefined();
        const replies = [undefined, null, {}, "bad token"].map((bad) => {
            http.post.mockResolvedValueOnce({ data: { ...other, renderToken: bad } });
            return service.open(ID, viewer, 2, "window");
        });
        for (const answer of await Promise.all(replies)) {
            expect(answer.version.url).toBe(version.url);
            expect(answer.renderToken).toBeUndefined();
        }
    });

    describe('a "Just you" artifact (game #1994)', () => {
        const NOW = Date.parse("2026-11-11T09:00:00.000Z");
        const privateUrl = "https://orbit.test/af/PASS/2/index.html";
        const song = { name: "song.mp3", contentType: "audio/mpeg", sizeBytes: 900 };
        const openedPrivately = (extra: Record<string, unknown>) => ({
            ...opened,
            artifact: { ...opened.artifact, openScope: "me" },
            version: { ...version, url: privateUrl, urlExpiresAt: "2026-11-11T21:00:00.000Z", ...extra },
        });
        const serviceAnswering = (data: unknown) =>
            new ArtifactsService(
                "https://orbit.test",
                "secret",
                { put: vi.fn(), post: vi.fn(() => Promise.resolve({ data })) },
                () => NOW
            );

        it("tells its owner how long the address of this one opening goes on working, as a length of time", async () => {
            const answer = await serviceAnswering(openedPrivately({ media: [] })).open(ID, viewer);
            expect(answer.artifact.openScope).toBe("me");
            expect(answer.version.url).toBe(privateUrl);
            expect(answer.version.urlLifeMs).toBe(12 * 60 * 60 * 1000);
            // The moment it stops is Orbit's clock; the browser's may be wrong, so it is not passed on
            expect(answer.version).not.toHaveProperty("urlExpiresAt");
            expect(answer.version).not.toHaveProperty("media");
            expect(answer.version).not.toHaveProperty("urlHasMedia");
        });

        it("says when songs, pictures or videos sit beside the page, which it may fetch at any moment", async () => {
            const answer = await serviceAnswering(openedPrivately({ media: [song] })).open(ID, viewer);
            expect(answer.version.urlLifeMs).toBe(12 * 60 * 60 * 1000);
            expect(answer.version.urlHasMedia).toBe(true);
            expect(answer.version).not.toHaveProperty("media");
        });

        it.each(["soon", "2026-11-11T09:00:00.000Z", "2026-11-10T09:00:00.000Z"])(
            "tells no life it cannot read, or one that is over already (%s)",
            async (urlExpiresAt) => {
                const answer = await serviceAnswering(openedPrivately({ urlExpiresAt, media: [song] })).open(
                    ID,
                    viewer
                );
                expect(answer.version.url).toBe(privateUrl);
                expect(answer.version).not.toHaveProperty("urlLifeMs");
                expect(answer.version).not.toHaveProperty("urlHasMedia");
            }
        );

        it("has no address anywhere but in that opening: a document, the list of versions, the code, a restore", async () => {
            const hidden = { ...version, url: null };
            const document = await serviceAnswering({ ...opened, version: hidden }).open(ID, viewer);
            expect(document.version.url).toBeNull();
            expect(document.version).not.toHaveProperty("urlLifeMs");

            expect(await serviceAnswering({ versions: [hidden] }).listVersions(ID, viewer)).toEqual([hidden]);
            expect(await serviceAnswering({ version: hidden, content: "<h1>x</h1>" }).readCode(ID, 2, viewer)).toEqual({
                version: hidden,
                content: "<h1>x</h1>",
            });
            const restored = await serviceAnswering({ ...opened, version: hidden }).restore(ID, 1, viewer);
            expect(restored.version.url).toBeNull();
        });

        it("asks Orbit for it as one more choice of who can open it", async () => {
            const http = {
                post: vi.fn(),
                put: vi.fn(() => Promise.resolve({ data: { artifact: { ...opened.artifact, openScope: "me" } } })),
            };
            const service = new ArtifactsService("https://orbit.test", "secret", http);
            const answer = await service.share(ID, { openScope: "me" }, viewer);
            expect(http.put).toHaveBeenCalledWith(
                `https://orbit.test/api/artifacts/${ID}/share`,
                { viewer, openScope: "me" },
                { headers: { Authorization: "secret" } }
            );
            expect(answer.artifact.openScope).toBe("me");
        });

        it("passes on that its owner keeps it private, for someone in the chat it was made in", async () => {
            const kept = orbitError(404, { error: "kept_private", message: "Its owner keeps this one private." });
            const service = new ArtifactsService("https://orbit.test", "secret", {
                put: vi.fn(),
                post: vi.fn(() => Promise.reject(kept)),
            });
            await expect(service.open(ID, viewer)).rejects.toEqual(new ArtifactsError("kept_private", 404));
        });

        it("passes on that Orbit cannot keep files private as it is set up, and no other breakdown", async () => {
            const off = new ArtifactsService("https://orbit.test", "secret", {
                post: vi.fn(),
                put: vi.fn(() => Promise.reject(orbitError(503, { error: "private_files_not_configured" }))),
            });
            await expect(off.share(ID, { openScope: "me" }, viewer)).rejects.toEqual(
                new ArtifactsError("private_files_not_configured", 503)
            );
            const down = new ArtifactsService("https://orbit.test", "secret", {
                post: vi.fn(),
                put: vi.fn(() => Promise.reject(orbitError(503, { error: "database_down" }))),
            });
            await expect(down.share(ID, { openScope: "me" }, viewer)).rejects.not.toBeInstanceOf(ArtifactsError);
        });
    });

    it("asks Orbit for the picture of one version", async () => {
        const answer = { createdAt: "2026-12-25T10:00:00.000Z", picture: "https://files.example/a/.card.webp" };
        const http = { put: vi.fn(), post: vi.fn(() => Promise.resolve({ data: answer })) };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        expect(await service.readPicture(ID, 2, viewer)).toEqual(answer);
        expect(http.post).toHaveBeenCalledWith(
            `https://orbit.test/api/artifacts/${ID}/versions/2/picture`,
            { viewer },
            expect.anything()
        );
    });

    it("can read an older Orbit picture in Arabic without retrying a denial", async () => {
        const answer = { createdAt: "today", picture: null };
        const post = vi.fn().mockRejectedValueOnce(orbitError(400, {})).mockResolvedValueOnce({ data: answer });
        const service = new ArtifactsService("https://orbit.test", "secret", { post, put: vi.fn() });
        expect(await service.readPicture(ID, 2, viewer, "ar")).toEqual(answer);
        expect(post.mock.calls.map((args) => args[1])).toEqual([{ viewer, locale: "ar" }, { viewer }]);
        post.mockRejectedValueOnce(orbitError(403, {}));
        await expect(service.readPicture(ID, 2, viewer, "ar")).rejects.toMatchObject({ status: 403 });
        expect(post).toHaveBeenCalledTimes(3);
    });

    it("saves the owner's choice on the exact version and keeps the private summary out of Share", async () => {
        const answer = {
            picture: null,
            createdAt: "today",
            pictures: { card: null, clip: null, link: null, choice: "moment1", moments: ["frame"] },
            credit: "من Brick",
            title: "لعبة",
            line: null,
        };
        const http = { put: vi.fn().mockResolvedValue({ data: { ...answer, summary: "notes" } }), post: vi.fn() };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        expect(await service.editPicture(ID, 2, viewer, { choice: "moment1", line: null, locale: "ar" })).toEqual(
            answer
        );
        expect(http.put).toHaveBeenCalledWith(
            `https://orbit.test/api/artifacts/${ID}/versions/2/picture`,
            { viewer, choice: "moment1", line: null, locale: "ar" },
            expect.anything()
        );
    });

    it("lists the versions and reads the code of one", async () => {
        const http = {
            put: vi.fn(),
            post: vi.fn((url: string) =>
                Promise.resolve({
                    data: url.endsWith("/versions") ? { versions: [version] } : { version, content: "<h1>x</h1>" },
                })
            ),
        };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        expect(await service.listVersions(ID, viewer)).toEqual([version]);
        expect(await service.readCode(ID, 2, viewer)).toEqual({ version, content: "<h1>x</h1>" });
        expect(http.post).toHaveBeenLastCalledWith(
            `https://orbit.test/api/artifacts/${ID}/versions/2`,
            { viewer },
            expect.anything()
        );
    });

    it("restores a version as the viewer and passes on a refusal for anyone but the owner", async () => {
        const http = {
            put: vi.fn(),
            post: vi.fn(() => Promise.resolve({ data: { ...opened, version: { ...version, number: 3 } } })),
        };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        const answer = await service.restore(ID, 1, viewer);
        expect(http.post).toHaveBeenCalledWith(
            `https://orbit.test/api/artifacts/${ID}/restore`,
            { viewer, number: 1 },
            { headers: { Authorization: "secret" } }
        );
        expect(answer.version.number).toBe(3);

        const refused = new ArtifactsService("https://orbit.test", "secret", {
            put: vi.fn(),
            post: vi.fn(() => Promise.reject(orbitError(403, { error: "not_owner", message: "Only its owner." }))),
        });
        await expect(refused.restore(ID, 1, viewer)).rejects.toEqual(new ArtifactsError("not_owner", 403));
    });

    it("shares as the viewer with a PUT, sending only what changes", async () => {
        const http = {
            post: vi.fn(),
            put: vi.fn(() => Promise.resolve({ data: { artifact: { ...opened.artifact, openScope: "link" } } })),
        };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        const answer = await service.share(ID, { openScope: "link" }, viewer);
        expect(http.put).toHaveBeenCalledWith(
            `https://orbit.test/api/artifacts/${ID}/share`,
            { viewer, openScope: "link" },
            { headers: { Authorization: "secret" } }
        );
        expect(http.post).not.toHaveBeenCalled();
        expect(answer.artifact.openScope).toBe("link");
    });

    it("shares as Public, and publishes a version as the viewer with a POST, keeping what was published (game #2115)", async () => {
        const published = { version: 2, at: "2026-11-20T09:12:00.000Z" };
        const http = {
            put: vi.fn(() => Promise.resolve({ data: { artifact: { ...opened.artifact, openScope: "public" } } })),
            post: vi.fn(() =>
                Promise.resolve({ data: { artifact: { ...opened.artifact, openScope: "public", published } } })
            ),
        };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        expect((await service.share(ID, { openScope: "public" }, viewer)).artifact.openScope).toBe("public");
        const answer = await service.publish(ID, 2, viewer);
        expect(http.post).toHaveBeenCalledWith(
            `https://orbit.test/api/artifacts/${ID}/publish`,
            { viewer, version: 2 },
            { headers: { Authorization: "secret" } }
        );
        expect(answer.artifact.published).toEqual(published);
        // The owner's time zone goes with it, so the publishing day is their own
        await service.publish(ID, 2, viewer, false, "Asia/Kuwait");
        expect(http.post).toHaveBeenLastCalledWith(
            `https://orbit.test/api/artifacts/${ID}/publish`,
            { viewer, version: 2 },
            { headers: { Authorization: "secret", "X-Time-Zone": "Asia/Kuwait" } }
        );
        // An Orbit that does not say it yet is read as nothing published
        const old = new ArtifactsService("https://orbit.test", "secret", {
            put: vi.fn(),
            post: vi.fn(() => Promise.resolve({ data: { artifact: opened.artifact } })),
        });
        expect((await old.publish(ID, undefined, viewer)).artifact.published).toBeUndefined();
    });

    it("unpublishes as the viewer with a POST, and passes on the new fields of an Orbit that says them (Publish round 2)", async () => {
        const http = {
            put: vi.fn(),
            post: vi.fn(() =>
                Promise.resolve({
                    data: {
                        artifact: {
                            ...opened.artifact,
                            openScope: "link",
                            published: null,
                            followsLatest: false,
                            updatedAt: "2026-12-08T09:40:00.000Z",
                        },
                    },
                })
            ),
        };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        const answer = await service.unpublish(ID, viewer);
        expect(http.post).toHaveBeenCalledWith(
            `https://orbit.test/api/artifacts/${ID}/unpublish`,
            { viewer },
            { headers: { Authorization: "secret" } }
        );
        expect(answer.artifact).toMatchObject({
            published: null,
            followsLatest: false,
            updatedAt: "2026-12-08T09:40:00.000Z",
        });
        // Not the owner: the refusal is passed on with its status and code
        const notOwner = new ArtifactsService("https://orbit.test", "secret", {
            put: vi.fn(),
            post: vi.fn(() =>
                Promise.reject(orbitError(403, { error: "owner_only", message: "Only the owner can do this." }))
            ),
        });
        await expect(notOwner.unpublish(ID, viewer)).rejects.toEqual(new ArtifactsError("owner_only", 403));
    });

    it("keeps the title and the publish time of each version, and an older Orbit that does not say them still answers", async () => {
        const version = {
            number: 2,
            summary: "Changed",
            askedByName: "Sara",
            sizeBytes: 10,
            createdAt: "2026-12-08T09:40:00.000Z",
            url: "https://files.test/2.html",
        };
        const http = {
            put: vi.fn(),
            post: vi.fn().mockResolvedValueOnce({
                data: {
                    versions: [
                        { ...version, title: "Summer meetup", publishedAt: "2026-12-08T09:12:00.000Z" },
                        version,
                    ],
                },
            }),
        };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        const list = await service.listVersions(ID, viewer);
        expect(list[0]).toMatchObject({ title: "Summer meetup", publishedAt: "2026-12-08T09:12:00.000Z" });
        expect(list[1].title).toBeUndefined();
    });

    it("tells a published version that is gone to its owner, and passes on that it cannot be published", async () => {
        const http = {
            put: vi.fn(),
            post: vi.fn(() =>
                Promise.resolve({
                    data: {
                        ...opened,
                        artifact: {
                            ...opened.artifact,
                            published: { version: 1, at: "2026-11-20T09:12:00.000Z", available: false },
                        },
                    },
                })
            ),
        };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        expect((await service.open(ID, viewer)).artifact.published).toMatchObject({ version: 1, available: false });
        const notShared = new ArtifactsService("https://orbit.test", "secret", {
            put: vi.fn(),
            post: vi.fn(() => Promise.reject(orbitError(409, { error: "not_shared", message: "Share it first." }))),
        });
        await expect(notShared.publish(ID, 2, viewer)).rejects.toEqual(new ArtifactsError("not_shared", 409));
    });

    it("passes Orbit's refusal on with its status and code", async () => {
        const http = {
            put: vi.fn(),
            post: vi.fn(() => Promise.reject(orbitError(404, { error: "not_found", message: "No such artifact." }))),
        };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        await expect(service.open(ID, viewer)).rejects.toEqual(new ArtifactsError("not_found", 404));
    });

    it("does not pass on a server failure or an answer it cannot read as a refusal", async () => {
        const down = new ArtifactsService("https://orbit.test", "secret", {
            put: vi.fn(),
            post: vi.fn(() => Promise.reject(orbitError(500, "boom"))),
        });
        await expect(down.open(ID, viewer)).rejects.not.toBeInstanceOf(ArtifactsError);
        const odd = new ArtifactsService("https://orbit.test", "secret", {
            put: vi.fn(),
            post: vi.fn(() => Promise.resolve({ data: { nope: true } })),
        });
        await expect(odd.open(ID, viewer)).rejects.toThrow();
    });

    it("lists a chat's artifacts a page at a time, as the viewer, and keeps whether each is theirs", async () => {
        const row = { ...opened.artifact, yours: false, updatedAt: "2026-10-28T09:00:00.000Z" };
        const http = {
            put: vi.fn(),
            post: vi.fn(() => Promise.resolve({ data: { artifacts: [row], total: 51, next: 50 } })),
        };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        const chat = { kind: "dm" as const, ref: "!room:chat.example" };
        const answer = await service.listInChat({ ...viewer, inChat: false, chat }, 50);
        expect(http.post).toHaveBeenCalledWith(
            "https://orbit.test/api/artifacts/chat",
            { viewer: { ...viewer, inChat: false, chat }, offset: 50 },
            { headers: { Authorization: "secret" } }
        );
        expect(answer.total).toBe(51);
        expect(answer.next).toBe(50);
        expect(answer.artifacts[0]).toMatchObject({ id: ID, yours: false, updatedAt: row.updatedAt });
        expect(answer.artifacts[0]).not.toHaveProperty("makerBotId");
    });

    it("names the bot of a direct chat so its list also holds what the bot made elsewhere", async () => {
        const http = {
            put: vi.fn(),
            post: vi.fn(() => Promise.resolve({ data: { artifacts: [], total: 0, next: null } })),
        };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        const chat = { kind: "dm" as const, ref: "!room:chat.example" };
        await service.listInChat({ ...viewer, inChat: false, chat }, 0, "bot-1");
        expect(http.post).toHaveBeenCalledWith(
            "https://orbit.test/api/artifacts/chat",
            { viewer: { ...viewer, inChat: false, chat }, offset: 0, botId: "bot-1" },
            { headers: { Authorization: "secret" } }
        );
    });

    it("lists every artifact the person owns a page at a time, naming only the person", async () => {
        const row = { ...opened.artifact, updatedAt: "2026-10-28T09:00:00.000Z" };
        const http = {
            put: vi.fn(),
            post: vi.fn(() => Promise.resolve({ data: { artifacts: [row], total: 51, next: 50 } })),
        };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        const answer = await service.listOwned(viewer.person, 50);
        expect(http.post).toHaveBeenCalledWith(
            "https://orbit.test/api/artifacts/owned",
            { person: viewer.person, offset: 50 },
            { headers: { Authorization: "secret" } }
        );
        expect(answer).toMatchObject({ total: 51, next: 50 });
        expect(answer.artifacts[0]).toMatchObject({ id: ID, makerName: "Brick", updatedAt: row.updatedAt });
        expect(answer.artifacts[0]).not.toHaveProperty("makerBotId");
    });

    it("asks the team Library as the person, and keeps only Orbit's own word for a refusal", async () => {
        const http = { put: vi.fn(), post: vi.fn(() => Promise.resolve({ data: { ok: true, secret: "no" } })) };
        const service = new ArtifactsService("https://orbit.test", "secret", http);
        const answer = z.object({ ok: z.boolean() });
        const person = { signedIn: true as const, identifier: "uuid-alice" };
        // A person in the body is replaced by the one the pusher knows
        expect(await service.libraryRequest("items/i1/open", { person: "uuid-bob" }, person, answer)).toEqual({
            ok: true,
        });
        expect(http.post).toHaveBeenCalledWith(
            "https://orbit.test/api/library/items/i1/open",
            { person },
            { headers: { Authorization: "secret" }, maxRedirects: 0, timeout: 30_000 }
        );
        // A team publish counts on the person's own day: the zone goes in the header Orbit reads
        await service.libraryRequest("items", {}, person, answer, "Asia/Kuwait");
        expect(http.post).toHaveBeenLastCalledWith(
            "https://orbit.test/api/library/items",
            { person },
            { headers: { Authorization: "secret", "X-Time-Zone": "Asia/Kuwait" }, maxRedirects: 0, timeout: 30_000 }
        );
        const ask = () => service.libraryRequest("items", {}, person, answer);
        http.post.mockRejectedValueOnce(orbitError(409, { error: "shelf_full", message: "That shelf is full." }));
        await expect(ask()).rejects.toEqual(new ArtifactsError("shelf_full", 409));
        http.post.mockRejectedValueOnce(orbitError(503, { error: "busy" }));
        await expect(ask()).rejects.toEqual(new ArtifactsError("busy", 503));
        http.post.mockRejectedValueOnce(orbitError(400, { error: "Something long with names in it" }));
        await expect(ask()).rejects.toEqual(new ArtifactsError("refused", 400));
        http.post.mockRejectedValueOnce(orbitError(500, { error: "boom" }));
        await expect(ask()).rejects.toEqual(new ArtifactsError("unavailable", 502));
    });
});
