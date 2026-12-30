/**
 * The two calls a website Brick's bubble makes to the bot server. No game token and no session: the visitor's own token is
 * checked by Orbit, and Orbit counts every limit. What is checked here is only the shape.
 */
import type { Application, Request, Response } from 'express';
import { BlockList, isIP } from 'net';
import type { WebsiteBrickService } from './WebsiteBrickService';

const KEY = /^pub_[A-Za-z0-9_-]{8,32}$/;
const ID = /^[A-Za-z0-9._:-]{8,64}$/;
const FILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILES_MAX = 10;

/** Where this server's own proxy connects from: this machine or its private network, never the open internet. */
const OWN_NETWORK = new BlockList();
for (const [network, prefix] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16]] as const) OWN_NETWORK.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [['::1', 128], ['fc00::', 7], ['fe80::', 10]] as const) OWN_NETWORK.addSubnet(network, prefix, 'ipv6');

/**
 * The address the nearest proxy saw: the last entry of X-Forwarded-For is the one it added itself, so a visitor cannot
 * write it. The header is read only when the connection comes from this server's own network, where that proxy is;
 * anyone connecting from elsewhere is known by their own socket address.
 */
export function visitorAddress(req: Pick<Request, 'headers' | 'socket'>): string {
    const peer = req.socket.remoteAddress ?? '';
    const family = isIP(peer);
    if (!family || !OWN_NETWORK.check(peer, family === 6 ? 'ipv6' : 'ipv4')) return peer.slice(0, 100);
    const forwarded = req.headers['x-forwarded-for'];
    const chain = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded ?? '').split(',');
    return (chain[chain.length - 1].trim() || peer).slice(0, 100);
}

const files = (value: unknown): string[] | null =>
    value === undefined ? [] : Array.isArray(value) && value.length <= FILES_MAX && value.every((id) => typeof id === 'string' && FILE_ID.test(id)) ? (value as string[]) : null;

export function registerWebsiteBrickRoutes(app: Application, service: () => WebsiteBrickService | null): void {
    const answer = async (res: Response, run: () => Promise<{ status: number; body: Record<string, unknown> }>) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const out = await run();
            res.status(out.status).json(out.body);
        } catch (error) {
            console.error('[BotAPI] A website Brick request failed:', error instanceof Error ? error.message : error);
            res.status(502).json({ error: 'Could not answer just now' });
        }
    };

    app.post('/api/website-brick/reply', async (req: Request, res: Response) => {
        const brick = service();
        if (!brick) {
            res.status(503).json({ error: 'Not available' });
            return;
        }
        const { key, token, turnId, message } = req.body ?? {};
        const attached = files(req.body?.files);
        if (typeof key !== 'string' || !KEY.test(key) || typeof token !== 'string' || token.length > 100 || typeof turnId !== 'string' || !ID.test(turnId) || typeof message !== 'string' || !attached || (!message.trim() && attached.length === 0)) {
            res.status(400).json({ error: 'Not a message' });
            return;
        }
        await answer(res, () => brick.reply({ key, token, turnId, message, files: attached, ip: visitorAddress(req) }));
    });

    app.post('/api/website-brick/handoff', async (req: Request, res: Response) => {
        const brick = service();
        if (!brick) {
            res.status(503).json({ error: 'Not available' });
            return;
        }
        const { key, token, requestId, question, email, includeChat } = req.body ?? {};
        const attached = files(req.body?.files);
        // One file that did not arrive, sent again by itself, has no question of its own
        const sent = req.body?.again;
        const again = sent && typeof sent.requestId === 'string' && ID.test(sent.requestId) && typeof sent.fileId === 'string' && FILE_ID.test(sent.fileId) ? { requestId: sent.requestId as string, fileId: sent.fileId as string } : undefined;
        if (typeof key !== 'string' || !KEY.test(key) || typeof token !== 'string' || token.length > 100 || typeof requestId !== 'string' || !ID.test(requestId) || typeof question !== 'string' || (!again && !question.trim()) || question.length > 4000 || (email !== undefined && (typeof email !== 'string' || email.length > 254)) || !attached) {
            res.status(400).json({ error: 'Not a request' });
            return;
        }
        // Nothing of the chat goes unless the visitor ticked it
        await answer(res, () => brick.handoff({ key, token, requestId, question, email: email ?? '', includeChat: includeChat === true, files: attached, ...(again ? { again } : {}), ip: visitorAddress(req) }));
    });
}
