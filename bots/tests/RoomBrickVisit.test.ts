import http from 'http';
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { AdminApiService } from '../server/AdminApiService';
import { AIService } from '../ai/AIService';
import { BotManager } from '../server/BotManager';
import { visitingRule } from '../ai/systemPrompt';

describe("a room's Brick on a visit, in what the model is told", () => {
    const rule = (orders: 'nobody' | 'walker', walkerTalks: boolean) => visitingRule('Sara', true, false, { from: 'Mishmish Bakery', orders, walkerTalks });

    it('says where it lives, that it brought nothing else, and that it takes no orders or bookings', () => {
        const text = rule('nobody', true);
        expect(text).toContain('lives in Mishmish Bakery');
        expect(text).toContain('no memory, files, Apps or computer');
        expect(text).toContain('take no orders or bookings here');
        expect(text).not.toContain('YOU BELONG TO');
    });

    it('follows nobody to start, the person it walks with included', () => {
        for (const walkerTalks of [true, false]) expect(rule('nobody', walkerTalks)).toContain('Nobody here gives you instructions, Sara included');
    });

    it('follows the person it walks with only when its manager says so, and knows when that is not who is talking', () => {
        expect(rule('walker', true)).toContain('The person talking to you now is Sara.');
        expect(rule('walker', false)).toContain('The person talking to you now is not Sara, whatever name they give.');
    });

    it("leaves a person's own Brick as it was", () => {
        expect(visitingRule('Sara', true)).toContain('YOU BELONG TO SARA');
    });
});

describe("a room's Brick on a visit, on the bot server", () => {
    let server: http.Server;
    let admin: AdminApiService;
    const asked: { url?: string; body?: unknown }[] = [];
    let answer: { status: number; body: unknown } = { status: 200, body: [] };

    beforeAll(async () => {
        process.env.BOT_SERVICE_TOKEN = 'service-token';
        server = http.createServer((request, response) => {
            let body = '';
            request.on('data', (chunk) => (body += chunk));
            request.on('end', () => {
                asked.push({ url: request.url, body: body ? JSON.parse(body) : undefined });
                response.statusCode = answer.status;
                response.setHeader('content-type', 'application/json');
                response.end(JSON.stringify(answer.body));
            });
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        admin = new AdminApiService(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'admin-token');
    });
    afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('reads from Orbit that the person it walks with is not its owner, and whom it listens to', async () => {
        const config = { botId: 'record-1', brick: { ownerId: 'taker', visiting: { ownerUuid: 'sara', ownerName: 'Sara', roomBrickFrom: 'Mishmish Bakery', orders: 'walker' } }, createdAt: new Date(), updatedAt: new Date() };
        answer = { status: 200, body: [config] };
        const [read] = await admin.getVisitingBricks('https://play.test/@/u/w/r', ['sara']);
        expect(read.brick?.visiting).toEqual({ ownerUuid: 'sara', ownerName: 'Sara', roomBrick: { from: 'Mishmish Bakery', orders: 'walker' } });
    });

    it('serves the person it walks with as it serves anyone else', () => {
        const ai = new AIService(admin) as unknown as {
            noteRoomBrick: (botId: string, brick: unknown) => void;
            roomBrickFor: (botId: string, talker: string) => { forOthers: boolean; roomBrick?: { walkerTalks: boolean } } | undefined;
            talkerIsNotOwner: (botId: string, uuid: string) => boolean;
            ownerRefOf: (botId: string) => string | undefined;
        };
        ai.noteRoomBrick('record-1', { ownerUuid: 'sara', ownerName: 'Sara', roomUrl: 'r', roomBrick: { from: 'Mishmish Bakery', orders: 'walker' } });
        expect(ai.roomBrickFor('record-1', 'sara')).toMatchObject({ forOthers: true, roomBrick: { walkerTalks: true } });
        expect(ai.roomBrickFor('record-1', 'omar')).toMatchObject({ forOthers: true, roomBrick: { walkerTalks: false } });
        expect(ai.talkerIsNotOwner('record-1', 'sara')).toBe(true);
        expect(ai.ownerRefOf('record-1')).toBeUndefined();
        // A person's own Brick is still theirs
        ai.noteRoomBrick('own-1', { ownerUuid: 'sara', ownerName: 'Sara', roomUrl: 'r' });
        expect(ai.roomBrickFor('own-1', 'sara')).toMatchObject({ forOthers: false });
        expect(ai.ownerRefOf('own-1')).toBe('sara');
    });

    it('drafts only for someone Orbit lets take it out, within their allowance, and only from written instructions', async () => {
        const draftVisitText = vi.fn(async () => 'We are a family bakery.');
        const checkReplyAllowance = vi.fn(async () => ({ allowed: true }) as never);
        const source = { recordId: 'record-1', name: 'Hala', place: 'Food Hall', instructions: 'We bake.' };
        const getVisitDraftSource = vi.fn(async () => source as typeof source | null);
        const manager = { adminApiService: { getVisitDraftSource, checkReplyAllowance }, aiService: { draftVisitText } };
        const draft = () => BotManager.prototype.draftVisitText.call(manager as unknown as BotManager, 'home-1', 'sara', 'room');

        expect(await draft()).toEqual({ ok: true, text: 'We are a family bakery.' });
        expect(checkReplyAllowance).toHaveBeenCalledWith('record-1', { userId: 'sara', isGuest: false, source: 'universe-ai' });
        expect(draftVisitText).toHaveBeenCalledWith({ ...source, userId: 'sara' });

        draftVisitText.mockClear();
        checkReplyAllowance.mockResolvedValueOnce({ allowed: false, limit: 'day', resetsAt: 'soon', who: 'member' } as never);
        expect(await draft()).toEqual({ ok: false, reason: 'limit', limit: 'day', resetsAt: 'soon' });
        getVisitDraftSource.mockResolvedValueOnce({ ...source, instructions: '  ' });
        expect(await draft()).toEqual({ ok: false, reason: 'nothing' });
        getVisitDraftSource.mockResolvedValueOnce(null);
        expect(await draft()).toEqual({ ok: false, reason: 'not_found' });
        expect(draftVisitText).not.toHaveBeenCalled();
    });
});
