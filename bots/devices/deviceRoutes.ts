/**
 * Where the device gateway hands over a spoken turn and reads its answer. The turn's one-time ticket is the only thing that
 * opens any of these: the gateway holds no token of this server's. Nothing of a request is logged.
 */
import express, { type Request, type Response, type Router } from 'express';
import type { DeviceTurns } from './DeviceTurns';

export const DEVICE_TURNS_PATH = '/api/devices/turns';
/** How long a look at a turn waits for something new, below a proxy's usual idle limit. */
export const WAIT_MS = 20_000;

function ticketOf(req: Request): string | null {
    const header = req.headers.authorization;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
    const ticket = header.slice('Bearer '.length);
    return ticket.startsWith('bdu_') && ticket.length <= 200 ? ticket : null;
}

/** A recording has this long to arrive: it holds one of the places for turns while it does. */
export const READ_MS = 30_000;

/**
 * The request's bytes, or null when there are more than `max`. They go into one buffer of that size, so what a request takes
 * of memory does not depend on how it is cut into pieces. Throws when they take too long.
 */
export function readUpTo(req: Request, max: number, withinMs = READ_MS): Promise<Buffer | null> {
    return new Promise((resolve, reject) => {
        if (Number(req.headers['content-length']) > max) {
            req.resume();
            resolve(null);
            return;
        }
        const held = Buffer.alloc(max);
        let size = 0;
        let settled = false;
        const data = (chunk: Buffer) => {
            if (size + chunk.byteLength > max) return finish(() => resolve(null));
            size += chunk.copy(held, size);
        };
        const end = () => finish(() => resolve(held.subarray(0, size)));
        const broke = (error: Error) => finish(() => reject(error));
        const aborted = () => finish(() => reject(new Error('aborted')));
        const finish = (settle: () => void) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            // Each listener holds the whole buffer, so a request left open past its time must keep none of them
            req.off('data', data).off('end', end).off('error', broke).off('aborted', aborted);
            // An error may still come, and one that nobody listens for ends the process
            req.on('error', () => undefined);
            req.resume();
            settle();
        };
        const timer = setTimeout(() => finish(() => reject(new Error('too slow'))), withinMs);
        timer.unref?.();
        req.on('data', data);
        req.on('end', end);
        req.on('error', broke);
        req.on('aborted', aborted);
    });
}

export function createDeviceTurnRoutes(turns: DeviceTurns, options: { waitMs?: number } = {}): Router {
    const router = express.Router();
    const waitMs = options.waitMs ?? WAIT_MS;

    const refuse = (req: Request, res: Response, status: number, reason: string): void => {
        req.resume();
        res.status(status).json({ reason });
    };

    /** The turn the request's ticket opens, or an answer already sent. */
    const turnOf = (req: Request, res: Response) => {
        res.setHeader('Cache-Control', 'no-store');
        const ticket = ticketOf(req);
        const turn = ticket ? turns.find(ticket) : undefined;
        if (!turn) refuse(req, res, 404, 'unknown');
        return turn;
    };

    router.post(DEVICE_TURNS_PATH, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const ticket = ticketOf(req);
        if (!ticket) return refuse(req, res, 404, 'unknown');
        try {
            // How long ago, by the gateway's clock, the board began to speak
            const held = Number(req.query.held);
            const taken = await turns.submit(ticket, (max) => readUpTo(req, max), req.query.held !== undefined && Number.isSafeInteger(held) && held >= 0 ? held : undefined);
            if ('reason' in taken) return refuse(req, res, taken.status, taken.reason);
            res.status(202).json({ ok: true });
        } catch {
            if (!res.headersSent) refuse(req, res, 500, 'failed');
        }
    });

    router.get(DEVICE_TURNS_PATH, async (req, res) => {
        const turn = turnOf(req, res);
        if (!turn) return;
        const after = Number(req.query.after);
        res.json(await turns.wait(turn, Number.isFinite(after) ? after : 0, waitMs));
    });

    router.get(`${DEVICE_TURNS_PATH}/sound`, (req, res) => {
        const turn = turnOf(req, res);
        if (!turn) return;
        if (!turn.sound) return refuse(req, res, 404, 'unknown');
        res.type('audio/mpeg').send(turn.sound);
    });

    router.post(`${DEVICE_TURNS_PATH}/stop`, (req, res) => {
        const turn = turnOf(req, res);
        if (!turn) return;
        req.resume();
        turns.stop(turn);
        res.json({ ok: true });
    });

    // Their button under "shall I make it?"
    router.post(`${DEVICE_TURNS_PATH}/say`, (req, res) => {
        const turn = turnOf(req, res);
        if (!turn) return;
        req.resume();
        const say = req.query.say;
        if (say !== 'yes' && say !== 'no' && say !== 'later') {
            res.status(400).json({ reason: 'failed' });
            return;
        }
        turns.say(turn, say);
        res.json({ ok: true });
    });

    router.post(`${DEVICE_TURNS_PATH}/done`, async (req, res) => {
        const turn = turnOf(req, res);
        if (!turn) return;
        req.resume();
        await turns.delivered(turn, req.query.whole === '1').catch(() => undefined);
        res.json({ ok: true });
    });

    return router;
}
