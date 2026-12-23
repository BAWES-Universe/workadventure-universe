import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { createInputFilter, createScreenGateway, isInputMessage, screenOrbitFor, upstreamSocketUrl, type ScreenGateway, type ScreenMode, type ScreenOrbit } from '../server/ComputerScreenGateway';

const hello = Buffer.from('RFB 003.008\n', 'ascii');
const key = Buffer.from([4, 1, 0, 0, 0, 0, 0, 65]);
const pointer = Buffer.from([5, 1, 0, 10, 0, 20]);
const update = Buffer.from([3, 0, 0, 0, 0, 0, 0, 100, 0, 100]);
const pixelFormat = Buffer.concat([Buffer.from([0, 0, 0, 0]), Buffer.alloc(16)]);
const encodings = Buffer.concat([Buffer.from([2, 0, 0, 2]), Buffer.alloc(8)]);
const cutText = (text: string) => Buffer.concat([Buffer.from([6, 0, 0, 0]), (() => { const length = Buffer.alloc(4); length.writeUInt32BE(text.length); return length; })(), Buffer.from(text)]);
const handshake = [hello, Buffer.from([1]), Buffer.from([1])];
const shake = (filter: ReturnType<typeof createInputFilter>) => {
    for (const part of handshake) filter.push(part);
};
const joined = (parts: Buffer[]) => Buffer.concat(parts);

describe('what a viewer may send', () => {
    it('watch sends the handshake, pixel format, encodings and update requests on, and drops keys, pointer and clipboard', () => {
        const filter = createInputFilter('watch');
        const handshakeOut = joined(handshake.map((part) => joined(filter.push(part).forward)));
        expect(handshakeOut).toEqual(joined(handshake));
        const result = filter.push(joined([pixelFormat, encodings, key, pointer, cutText('secret'), update]));
        expect(result.close).toBe(false);
        expect(joined(result.forward)).toEqual(joined([pixelFormat, encodings, update]));
    });

    it('never passes on the encodings that make the viewer send longer or other pointer messages, so the stream stays in step', () => {
        const withExtras = Buffer.alloc(4 + 4 * 4);
        withExtras[0] = 2;
        withExtras.writeUInt16BE(4, 2);
        [0, -316, 7, -257].forEach((encoding, i) => withExtras.writeInt32BE(encoding, 4 + 4 * i));
        for (const mode of ['watch', 'input'] as const) {
            const filter = createInputFilter(mode);
            shake(filter);
            const out = joined(filter.push(joined([withExtras, update])).forward);
            const expected = Buffer.alloc(4 + 4 * 2);
            expected[0] = 2;
            expected.writeUInt16BE(2, 2);
            expected.writeInt32BE(0, 4);
            expected.writeInt32BE(7, 8);
            expect(out).toEqual(joined([expected, update]));
        }
    });

    it('keeps only what it passes on or waits for, never the large chunk it came in', () => {
        const filter = createInputFilter('watch');
        shake(filter);
        // A big clipboard that is dropped, a small update request that is kept, and the start of a message that waits for the rest
        const big = cutText('x'.repeat(900_000));
        const half = Buffer.from([2, 0, 0, 1000 >> 8]);
        const result = filter.push(joined([big, update, half]));
        expect(joined(result.forward)).toEqual(update);
        for (const part of result.forward) expect(part.buffer.byteLength).toBeLessThan(100_000);
        // and the part that waits is still completed by what follows
        const rest = filter.push(Buffer.alloc(0));
        expect(rest.close).toBe(false);
    });

    it('input sends everything on', () => {
        const filter = createInputFilter('input');
        shake(filter);
        const all = joined([key, pointer, cutText('hello'), update]);
        expect(joined(filter.push(all).forward)).toEqual(all);
    });

    it('is not fooled by messages cut anywhere: byte by byte is the same as all at once', () => {
        const filter = createInputFilter('watch');
        const stream = joined([...handshake, pixelFormat, key, encodings, pointer, cutText('abc'), update]);
        const out: Buffer[] = [];
        for (const byte of stream) {
            const result = filter.push(Buffer.from([byte]));
            expect(result.close).toBe(false);
            out.push(...result.forward);
        }
        expect(joined(out)).toEqual(joined([...handshake, pixelFormat, encodings, update]));
    });

    it('closes on a message it does not understand, on a security choice other than none, on a strange hello and on huge clipboard text', () => {
        const odd = createInputFilter('watch');
        shake(odd);
        expect(odd.push(Buffer.from([99, 0, 0, 0])).close).toBe(true);
        const security = createInputFilter('watch');
        security.push(hello);
        expect(security.push(Buffer.from([2])).close).toBe(true);
        expect(createInputFilter('watch').push(Buffer.from('GET / HTTP/1.1\r\n')).close).toBe(true);
        const big = createInputFilter('input');
        shake(big);
        const header = Buffer.from([6, 0, 0, 0, 0x7f, 0xff, 0xff, 0xff]);
        expect(big.push(header).close).toBe(true);
    });

    it('understands the extensions a viewer sends when the machine offers them: watch drops the QEMU key and the resize, and sends fence and continuous updates on', () => {
        const continuous = Buffer.from([150, 1, 0, 0, 0, 0, 3, 32, 2, 88]);
        const fence = Buffer.concat([Buffer.from([248, 0, 0, 0, 0, 0, 0, 1, 3]), Buffer.from('abc')]);
        const qemuKey = Buffer.concat([Buffer.from([255, 0, 0, 1]), Buffer.alloc(8)]);
        const resize = Buffer.concat([Buffer.from([251, 0, 3, 32, 2, 88, 1, 0]), Buffer.alloc(16)]);
        const watch = createInputFilter('watch');
        shake(watch);
        const result = watch.push(joined([continuous, qemuKey, fence, resize, update]));
        expect(result.close).toBe(false);
        expect(joined(result.forward)).toEqual(joined([continuous, fence, update]));
        const input = createInputFilter('input');
        shake(input);
        const all = joined([continuous, qemuKey, fence, resize]);
        expect(joined(input.push(all).forward)).toEqual(all);
        // A QEMU message of another kind is not understood
        const other = createInputFilter('input');
        shake(other);
        expect(other.push(Buffer.from([255, 1, 0, 0])).close).toBe(true);
    });

    it('reads the extended clipboard form (a negative length) by its size, and drops it when watching', () => {
        const extended = Buffer.concat([Buffer.from([6, 0, 0, 0, 0xff, 0xff, 0xff, 0xf8]), Buffer.from('12345678')]);
        const watch = createInputFilter('watch');
        shake(watch);
        const result = watch.push(joined([extended, update]));
        expect(result.close).toBe(false);
        expect(joined(result.forward)).toEqual(update);
        const input = createInputFilter('input');
        shake(input);
        expect(joined(input.push(joined([extended, update])).forward)).toEqual(joined([extended, update]));
    });

    it('kept while holding: past the limit a key down and a pointer move are dropped, but a key up and a button change are kept, and a flood ends the socket', () => {
        const filter = createInputFilter('input');
        shake(filter);
        filter.setMode('hold');
        const down = Buffer.from([4, 1, 0, 0, 0, 0, 0, 65]);
        const up = Buffer.from([4, 0, 0, 0, 0, 0, 0, 65]);
        const move = Buffer.from([5, 0, 0, 10, 0, 20]);
        const press = Buffer.from([5, 1, 0, 10, 0, 20]);
        const release = Buffer.from([5, 0, 0, 10, 0, 20]);
        for (let i = 0; i < 512; i++) expect(filter.push(down).close).toBe(false);
        // Past the limit: more downs and plain moves are not kept; the release of a key is
        filter.push(down);
        filter.push(move);
        filter.push(up);
        filter.push(press);
        filter.push(press);
        filter.push(release);
        const held = filter.takeHeld();
        expect(held).toHaveLength(512 + 3);
        expect(held.slice(512)).toEqual([up, press, release]);
        // The QEMU form: the down flag is in bytes 2 and 3
        const qemuUp = Buffer.from([255, 0, 0, 0, 0, 0, 0, 65, 0, 0, 0, 30]);
        const qemuDown = Buffer.from([255, 0, 0, 1, 0, 0, 0, 65, 0, 0, 0, 30]);
        for (let i = 0; i < 512; i++) filter.push(down);
        filter.push(qemuDown);
        filter.push(qemuUp);
        expect(filter.takeHeld().slice(512)).toEqual([qemuUp]);
        // A flood of releases ends the socket
        let closed = false;
        for (let i = 0; i < 2000 && !closed; i++) closed = filter.push(up).close;
        expect(closed).toBe(true);
    });

    it('what is dropped for a replaced ask leaves no button state behind: a later release is still kept at the limit', () => {
        const filter = createInputFilter('input');
        shake(filter);
        filter.setMode('hold');
        const down = Buffer.from([4, 1, 0, 0, 0, 0, 0, 65]);
        const press = Buffer.from([5, 1, 0, 10, 0, 20]);
        const release = Buffer.from([5, 0, 0, 10, 0, 20]);
        for (let i = 0; i < 511; i++) filter.push(down);
        filter.push(press);
        // The ask for these is replaced: a release typed for it is dropped, and so is the state it left
        filter.cut();
        filter.push(release);
        filter.dropAfterCut();
        // The next ask's release must be kept: the machine would otherwise be left with the button down
        filter.push(release);
        const held = filter.takeHeld();
        expect(held).toHaveLength(513);
        expect(held[512]).toEqual(release);
    });

    it('the next ask\'s press at the limit is kept even when the replaced ask ended with the same button down (CodeRabbit on #2207)', () => {
        const filter = createInputFilter('input');
        shake(filter);
        filter.setMode('hold');
        const down = Buffer.from([4, 1, 0, 0, 0, 0, 0, 65]);
        const press = Buffer.from([5, 1, 0, 10, 0, 20]);
        const move = Buffer.from([5, 1, 0, 11, 0, 21]);
        const release = Buffer.from([5, 0, 0, 11, 0, 21]);
        // The first take over fills the buffer and ends with button 1 down
        for (let i = 0; i < 511; i++) filter.push(down);
        filter.push(press);
        // A newer ask comes: its press is the first pointer event after the cut, and the first take over is handed back (buttons let go) before it is answered
        filter.cut();
        filter.push(press);
        filter.push(move);
        filter.push(move);
        filter.push(release);
        const held = filter.takeHeld();
        // the press and the release are kept; the moves with the button held are dropped at the limit, as before
        expect(held).toHaveLength(514);
        expect(held[512]).toEqual(press);
        expect(held[513]).toEqual(release);
    });

    it('a button that was sent on by an earlier take over is the baseline for the next one: its release is kept at the limit', () => {
        const filter = createInputFilter('input');
        shake(filter);
        const down = Buffer.from([4, 1, 0, 0, 0, 0, 0, 65]);
        const press = Buffer.from([5, 1, 0, 10, 0, 20]);
        const release = Buffer.from([5, 0, 0, 10, 0, 20]);
        // The first take over: the press is kept, and sent on with Orbit's yes
        filter.setMode('hold');
        filter.push(press);
        expect(filter.takeHeldBeforeCut()).toEqual([press]);
        // The next one: 512 keys, then the ask is replaced; what is dropped leaves nothing, and the release is still kept
        filter.setMode('hold');
        for (let i = 0; i < 512; i++) filter.push(down);
        filter.cut();
        filter.dropAfterCut();
        filter.push(release);
        const held = filter.takeHeld();
        expect(held).toHaveLength(513);
        expect(held[512]).toEqual(release);
    });

    it('a hand back that let go of the buttons itself is the baseline for the next take over: a press at the limit is kept, and so is its release', () => {
        const filter = createInputFilter('input');
        shake(filter);
        const down = Buffer.from([4, 1, 0, 0, 0, 0, 0, 65]);
        const press = Buffer.from([5, 1, 0, 10, 0, 20]);
        const release = Buffer.from([5, 0, 0, 10, 0, 20]);
        // A drag was sent on and the person's button is still down when the keyboard is handed back
        expect(filter.push(press).forward).toEqual([press]);
        // The gateway lets go of the button on the machine itself
        filter.releasedButtons();
        filter.setMode('hold');
        for (let i = 0; i < 512; i++) filter.push(down);
        filter.push(press);
        filter.push(release);
        const held = filter.takeHeld();
        expect(held).toHaveLength(514);
        expect(held.slice(512)).toEqual([press, release]);
        // What is kept now still holds its own state
        filter.setMode('hold');
        filter.push(press);
        filter.releasedButtons();
        for (let i = 0; i < 600; i++) filter.push(down);
        filter.push(release);
        expect(filter.takeHeld().at(-1)).toEqual(release);
    });

    it('what was kept for the next ask keeps its own button state when holding starts again: its release is kept at the limit', () => {
        const filter = createInputFilter('input');
        shake(filter);
        const down = Buffer.from([4, 1, 0, 0, 0, 0, 0, 65]);
        const press = Buffer.from([5, 1, 0, 10, 0, 20]);
        const release = Buffer.from([5, 0, 0, 10, 0, 20]);
        filter.setMode('hold');
        for (let i = 0; i < 511; i++) filter.push(down);
        filter.cut();
        // typed for the next ask
        filter.push(press);
        // the first ask is granted: only what came before the mark is sent
        expect(filter.takeHeldBeforeCut()).toHaveLength(511);
        filter.setMode('input');
        filter.setMode('hold');
        for (let i = 0; i < 511; i++) filter.push(down);
        filter.push(release);
        const held = filter.takeHeld();
        expect(held).toHaveLength(513);
        expect(held[512]).toEqual(release);
    });

    it('a refused ask’s kept input is discarded without counting as sent: the next ask’s press is still kept at the limit', () => {
        const filter = createInputFilter('input');
        shake(filter);
        const down = Buffer.from([4, 1, 0, 0, 0, 0, 0, 65]);
        const press = Buffer.from([5, 1, 0, 10, 0, 20]);
        const release = Buffer.from([5, 0, 0, 10, 0, 20]);
        filter.setMode('hold');
        filter.push(press);
        filter.cut();
        // the first ask is refused: its press never reached the machine, so the buttons are still as they were (none)
        filter.discardHeldBeforeCut();
        for (let i = 0; i < 512; i++) filter.push(down);
        filter.push(press);
        filter.push(release);
        const held = filter.takeHeld();
        expect(held.slice(512)).toEqual([press, release]);
    });

    it('tells what a viewer sends for the keyboard (keys, pointer, clipboard, size change) from the handshake and from what is always sent on', () => {
        const resize = Buffer.concat([Buffer.from([251, 0, 0, 100, 0, 100, 1, 0]), Buffer.alloc(16)]);
        const extended = Buffer.concat([Buffer.from([6, 0, 0, 0, 0xff, 0xff, 0xff, 0xf8]), Buffer.from('12345678')]);
        for (const part of [key, pointer, Buffer.from([255, 0, 0, 1, 0, 0, 0, 65, 0, 0, 0, 30]), cutText('hello'), extended, resize]) expect(isInputMessage(part)).toBe(true);
        for (const part of [hello, Buffer.from([1]), update, pixelFormat, encodings]) expect(isInputMessage(part)).toBe(false);
    });

    it('version 3.3 has no choice of security, so the next byte is the hello', () => {
        const filter = createInputFilter('watch');
        filter.push(Buffer.from('RFB 003.003\n'));
        filter.push(Buffer.from([1]));
        expect(joined(filter.push(joined([key, update])).forward)).toEqual(update);
    });
});

describe('where the machine’s screen socket is', () => {
    it('takes the link’s host and token and the socket path, and nothing else', () => {
        expect(upstreamSocketUrl('https://m1.agent37.app/vnc.html?a37_token=abc#x')).toBe('wss://m1.agent37.app/websockify?a37_token=abc');
        expect(upstreamSocketUrl('ftp://x')).toBeNull();
        expect(upstreamSocketUrl('not a url')).toBeNull();
    });
});

describe('asking Orbit', () => {
    it('reads what Orbit answers and throws when it cannot be understood', async () => {
        const admin = { computerScreenCall: vi.fn() };
        const orbit = screenOrbitFor(admin);
        admin.computerScreenCall.mockResolvedValueOnce({ status: 200, data: { ok: true, upstream: 'https://m', mode: 'input', checkEveryMs: 4000, maxMs: 9000 } });
        expect(await orbit.open('t')).toEqual({ ok: true, upstream: 'https://m', mode: 'input', checkEveryMs: 4000, maxMs: 9000 });
        admin.computerScreenCall.mockResolvedValueOnce({ status: 200, data: { ok: false, reason: 'resting' } });
        expect(await orbit.open('t')).toEqual({ ok: false, reason: 'resting' });
        admin.computerScreenCall.mockResolvedValueOnce({ status: 401, data: {} });
        await expect(orbit.open('t')).rejects.toThrow();
        admin.computerScreenCall.mockResolvedValueOnce({ status: 200, data: { ok: true } });
        expect(await orbit.check('t')).toEqual({ ok: true, mode: 'watch' });
        admin.computerScreenCall.mockResolvedValueOnce({ status: 200, data: { ok: false, reason: 'not_taken_over' } });
        expect(await orbit.check('t')).toEqual({ ok: false, reason: 'not_taken_over' });
        admin.computerScreenCall.mockResolvedValueOnce({ status: 500, data: {} });
        await expect(orbit.check('t')).rejects.toThrow();
    });

    it('says a check’s input socket was used only when it was (what Orbit’s idle close counts from)', async () => {
        const admin = { computerScreenCall: vi.fn().mockResolvedValue({ status: 200, data: { ok: true, mode: 'input' } }) };
        const orbit = screenOrbitFor(admin);
        await orbit.check('t', 's-0');
        expect(admin.computerScreenCall).toHaveBeenLastCalledWith('check', { ticket: 't', socket: 's-0' });
        await orbit.check('t', 's-0', true);
        expect(admin.computerScreenCall).toHaveBeenLastCalledWith('check', { ticket: 't', socket: 's-0', used: true });
    });
});

/** The gateway end to end, with a real viewer, a real bot-server socket and a pretend machine. */
describe('the screen gateway', () => {
    let http: Server;
    let machineServer: WebSocketServer;
    let machineUrl: string;
    let gatewayUrl: string;
    let gateway: ScreenGateway;
    let machineReceived: Buffer[];
    let machineSockets: WebSocket[];
    let connectedTo: string[];
    // The gateway's own end of each machine connection, and a way to hold back its 'close' event so a test can run something between the machine's Close and that event
    let gatewaySockets: WebSocket[];
    let holdMachineClose: boolean;
    let heldCloses: Array<() => void>;
    const orbit = { open: vi.fn(), check: vi.fn(), switch: vi.fn(), release: vi.fn() } satisfies ScreenOrbit;
    const opened = (mode: ScreenMode = 'watch', over: Record<string, unknown> = {}) => ({ ok: true as const, upstream: 'https://m1.agent37.app/?a37_token=zzz', mode, checkEveryMs: 1000, maxMs: 60_000, ...over });
    const viewers: WebSocket[] = [];

    const openMachine = (url: string) => {
        connectedTo.push(url);
        const socket = new WebSocket(machineUrl, 'binary');
        gatewaySockets.push(socket);
        const emit = socket.emit.bind(socket) as (event: string | symbol, ...args: unknown[]) => boolean;
        socket.emit = ((event: string | symbol, ...args: unknown[]) => {
            if (event === 'close' && holdMachineClose) {
                heldCloses.push(() => emit(event, ...args));
                return true;
            }
            return emit(event, ...args);
        }) as typeof socket.emit;
        return socket;
    };

    beforeEach(async () => {
        orbit.open.mockReset();
        orbit.check.mockReset();
        orbit.switch.mockReset();
        orbit.release.mockReset();
        orbit.release.mockResolvedValue(undefined);
        orbit.check.mockResolvedValue({ ok: true, mode: 'watch' });
        machineReceived = [];
        machineSockets = [];
        connectedTo = [];
        gatewaySockets = [];
        holdMachineClose = false;
        heldCloses = [];
        machineServer = new WebSocketServer({ port: 0, host: '127.0.0.1', handleProtocols: (protocols) => (protocols.has('binary') ? 'binary' : false) });
        machineServer.on('connection', (socket) => {
            machineSockets.push(socket);
            socket.on('message', (data) => machineReceived.push(Buffer.from(data as Buffer)));
        });
        await new Promise<void>((resolve) => machineServer.on('listening', () => resolve()));
        machineUrl = `ws://127.0.0.1:${(machineServer.address() as AddressInfo).port}`;
        gateway = createScreenGateway({
            orbit,
            connect: openMachine,
            log: { warn: () => undefined, error: () => undefined },
        });
        http = createServer((_request, response) => response.end('ok'));
        http.on('upgrade', (request, socket, head) => {
            if (!gateway.handleUpgrade(request, socket, head)) socket.destroy();
        });
        await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
        gatewayUrl = `ws://127.0.0.1:${(http.address() as AddressInfo).port}/computer/screen`;
    });

    afterEach(async () => {
        for (const viewer of viewers.splice(0)) viewer.terminate();
        gateway.close();
        for (const socket of machineSockets) socket.terminate();
        await new Promise<void>((resolve) => machineServer.close(() => resolve()));
        await new Promise<void>((resolve) => {
            http.closeAllConnections();
            http.close(() => resolve());
        });
    });

    const viewer = async (ticket = 'ticket-1'): Promise<WebSocket> => {
        const socket = new WebSocket(`${gatewayUrl}?ticket=${ticket}`, 'binary');
        viewers.push(socket);
        await new Promise<void>((resolve, reject) => {
            socket.once('open', () => resolve());
            socket.once('error', reject);
            socket.once('unexpected-response', (_request, response) => reject(new Error(`status ${response.statusCode}`)));
        });
        return socket;
    };
    const closed = (socket: WebSocket) => new Promise<number>((resolve) => socket.once('close', (code) => resolve(code)));
    const until = async (check: () => boolean, ms = 3000) => {
        const end = Date.now() + ms;
        while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
        expect(check()).toBe(true);
    };

    it('joins the viewer to the machine, with Agent37’s link used for the machine only, and drops what a watching viewer types', async () => {
        orbit.open.mockResolvedValue(opened('watch'));
        const socket = await viewer();
        const seen: Buffer[] = [];
        socket.on('message', (data) => seen.push(Buffer.from(data as Buffer)));
        for (const part of [...handshake, key, pointer, update]) socket.send(part);
        await until(() => machineReceived.length >= 4);
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(machineReceived).toEqual([...handshake, update]);
        expect(connectedTo).toEqual(['wss://m1.agent37.app/websockify?a37_token=zzz']);
        machineSockets[0].send(Buffer.from('pixels'));
        await until(() => seen.length === 1);
        expect(seen[0].toString()).toBe('pixels');
        // The viewer never saw the link
        expect(JSON.stringify(seen.map((part) => part.toString()))).not.toContain('zzz');
    });

    it('sends everything on to the machine for the person who took over', async () => {
        orbit.open.mockResolvedValue(opened('input'));
        orbit.check.mockResolvedValue({ ok: true, mode: 'input' });
        const socket = await viewer();
        for (const part of [...handshake, key, pointer]) socket.send(part);
        await until(() => machineReceived.length >= 5);
        expect(machineReceived.slice(3)).toEqual([key, pointer]);
    });

    it('tells Orbit the person used the keyboard or pointer once after they did, never what, and not while nothing is touched', async () => {
        orbit.open.mockResolvedValue(opened('input', { checkEveryMs: 1000 }));
        orbit.check.mockResolvedValue({ ok: true, mode: 'input' });
        const socket = await viewer();
        for (const part of [...handshake, update]) socket.send(part);
        const reported = () => orbit.check.mock.calls.filter((call) => call[2] === true).length;
        // Asking for pictures is not using it
        await until(() => orbit.check.mock.calls.length >= 2);
        expect(reported()).toBe(0);
        socket.send(key);
        await until(() => reported() === 1);
        const asked = orbit.check.mock.calls.length;
        await until(() => orbit.check.mock.calls.length >= asked + 2);
        expect(reported()).toBe(1);
        socket.send(pointer);
        await until(() => reported() === 2);
        expect(orbit.check.mock.calls.every((call) => call.length === 2 || call[2] === true)).toBe(true);
    });

    it('never counts a watching viewer as using it, whatever it sends', async () => {
        orbit.open.mockResolvedValue(opened('watch', { checkEveryMs: 1000 }));
        const socket = await viewer();
        for (const part of [...handshake, key, pointer, update]) socket.send(part);
        await until(() => orbit.check.mock.calls.length >= 1, 5000);
        expect(orbit.check.mock.calls.every((call) => call.length === 2)).toBe(true);
    });

    it('closes both sockets on a message it does not understand', async () => {
        orbit.open.mockResolvedValue(opened('watch'));
        const socket = await viewer();
        const code = closed(socket);
        for (const part of handshake) socket.send(part);
        socket.send(Buffer.from([99, 0, 0, 0]));
        expect(await code).toBe(1008);
        await until(() => machineSockets[0].readyState === WebSocket.CLOSED || machineSockets[0].readyState === WebSocket.CLOSING);
    });

    it('closes both sockets the moment Orbit says no: the job is over, the machine rests, or the keyboard was handed back', async () => {
        orbit.open.mockResolvedValue(opened('input'));
        orbit.check.mockResolvedValueOnce({ ok: true, mode: 'input' }).mockResolvedValue({ ok: false, reason: 'not_taken_over' });
        const socket = await viewer();
        expect(await closed(socket)).toBe(1008);
        await until(() => machineSockets[0].readyState !== WebSocket.OPEN);
        expect(orbit.check).toHaveBeenCalledWith('ticket-1', expect.any(String));
    });

    it('closes when Orbit cannot be reached, and when an input socket is only allowed to watch now', async () => {
        orbit.open.mockResolvedValue(opened('watch'));
        orbit.check.mockRejectedValue(new Error('down'));
        expect(await closed(await viewer())).toBe(1011);
        orbit.open.mockResolvedValue(opened('input'));
        orbit.check.mockResolvedValue({ ok: true, mode: 'watch' });
        expect(await closed(await viewer())).toBe(1008);
    });

    it('closes an input socket by its own deadline when Orbit’s check hangs, and does not wait for Orbit', async () => {
        await gateway.close();
        gateway = createScreenGateway({
            orbit,
            connect: () => new WebSocket(machineUrl, 'binary'),
            inputYesMs: 400,
            inputCheckMs: 1000,
            log: { warn: () => undefined, error: () => undefined },
        });
        // Orbit answers the open, then the first check never comes back (a hung Orbit)
        orbit.open.mockResolvedValue(opened('input', { checkEveryMs: 1000 }));
        orbit.check.mockImplementation(() => new Promise(() => undefined));
        const socket = await viewer();
        const startedAt = Date.now();
        const code = await Promise.race([closed(socket), new Promise<string>((resolve) => setTimeout(() => resolve('still open'), 3000))]);
        expect(code).toBe(1011);
        // Closed on its own deadline (0.4 s) although the one check that was asked never came back
        expect(Date.now() - startedAt).toBeLessThan(900);
        expect(orbit.check.mock.calls.length).toBeLessThanOrEqual(1);
    });

    it('keeps an input socket open while Orbit keeps saying yes, and counts the deadline from when each yes was asked for', async () => {
        await gateway.close();
        gateway = createScreenGateway({
            orbit,
            connect: () => new WebSocket(machineUrl, 'binary'),
            inputYesMs: 1500,
            inputCheckMs: 1000,
            log: { warn: () => undefined, error: () => undefined },
        });
        orbit.open.mockResolvedValue(opened('input', { checkEveryMs: 1000 }));
        orbit.check.mockResolvedValue({ ok: true, mode: 'input' });
        const socket = await viewer();
        let gone = false;
        void closed(socket).then(() => (gone = true));
        // Past the deadline of a socket that heard nothing: it is still open because every check was a yes
        await new Promise((resolve) => setTimeout(resolve, 3200));
        expect(gone).toBe(false);
        expect(orbit.check.mock.calls.length).toBeGreaterThanOrEqual(2);
        // Orbit stops answering: the deadline, counted from the last yes asked for, closes it
        orbit.check.mockImplementation(() => new Promise(() => undefined));
        expect(await Promise.race([closed(socket), new Promise<string>((resolve) => setTimeout(() => resolve('still open'), 3500))])).toBe(1011);
    });

    it('counts the first ask from when the open was asked for: a slow open is still confirmed before the deadline', async () => {
        await gateway.close();
        gateway = createScreenGateway({
            orbit,
            connect: () => new WebSocket(machineUrl, 'binary'),
            inputYesMs: 1500,
            // Longer than the deadline on purpose: only the deadline-relative limit on the wait can make the first ask come in time
            inputCheckMs: 60_000,
            log: { warn: () => undefined, error: () => undefined },
        });
        // Orbit takes 800 ms to answer the open: counted from the answer, the first ask would come at 1800 ms, after the 1500 ms deadline
        orbit.open.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(opened('input', { checkEveryMs: 60_000 })), 800)));
        orbit.check.mockResolvedValue({ ok: true, mode: 'input' });
        const socket = await viewer();
        let gone = false;
        void closed(socket).then(() => (gone = true));
        await new Promise((resolve) => setTimeout(resolve, 1000));
        expect(orbit.check).toHaveBeenCalled();
        expect(gone).toBe(false);
    });

    it('counts each deadline from when its yes was asked for, not from when the answer came back', async () => {
        await gateway.close();
        gateway = createScreenGateway({
            orbit,
            connect: () => new WebSocket(machineUrl, 'binary'),
            inputYesMs: 2000,
            inputCheckMs: 1000,
            log: { warn: () => undefined, error: () => undefined },
        });
        orbit.open.mockResolvedValue(opened('input', { checkEveryMs: 1000 }));
        // The first check is asked at about 1 s and answered yes 600 ms later; every check after it hangs
        orbit.check.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve({ ok: true, mode: 'input' }), 600)));
        orbit.check.mockImplementation(() => new Promise(() => undefined));
        const socket = await viewer();
        const startedAt = Date.now();
        expect(await Promise.race([closed(socket), new Promise<string>((resolve) => setTimeout(() => resolve('still open'), 4500))])).toBe(1011);
        const elapsed = Date.now() - startedAt;
        // Request time (about 1 s) + 2 s = about 3 s; counted from the answer it would be about 3.6 s
        expect(elapsed).toBeGreaterThanOrEqual(2600);
        expect(elapsed).toBeLessThan(3400);
    });

    it('asks an input socket often enough to stay open however long an interval Orbit names', async () => {
        await gateway.close();
        gateway = createScreenGateway({
            orbit,
            connect: () => new WebSocket(machineUrl, 'binary'),
            inputYesMs: 1500,
            // above the deadline on purpose: only the deadline-relative limit (60% of it) can make the asks come in time
            inputCheckMs: 10_000,
            log: { warn: () => undefined, error: () => undefined },
        });
        // Orbit says "ask every 60 s", longer than the socket's own deadline: it is still asked in time and stays open while the answer is yes
        orbit.open.mockResolvedValue(opened('input', { checkEveryMs: 60_000 }));
        orbit.check.mockResolvedValue({ ok: true, mode: 'input' });
        const socket = await viewer();
        let gone = false;
        void closed(socket).then(() => (gone = true));
        await new Promise((resolve) => setTimeout(resolve, 3200));
        expect(gone).toBe(false);
        expect(orbit.check.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it('does not put the input deadline on a watching socket: it only looks', async () => {
        await gateway.close();
        gateway = createScreenGateway({
            orbit,
            connect: () => new WebSocket(machineUrl, 'binary'),
            inputYesMs: 300,
            log: { warn: () => undefined, error: () => undefined },
        });
        orbit.open.mockResolvedValue(opened('watch', { checkEveryMs: 60_000 }));
        const socket = await viewer();
        let gone = false;
        void closed(socket).then(() => (gone = true));
        await new Promise((resolve) => setTimeout(resolve, 800));
        expect(gone).toBe(false);
    });

    it('closes the viewer when the machine closes its screen, and is never kept past the longest time Orbit allows', async () => {
        orbit.open.mockResolvedValue(opened('watch'));
        const socket = await viewer();
        await until(() => machineSockets.length === 1);
        const code = closed(socket);
        machineSockets[0].close();
        await code;
        orbit.open.mockResolvedValue(opened('watch', { maxMs: 1000, checkEveryMs: 60_000 }));
        const late = await viewer();
        expect(await closed(late)).toBe(1000);
    });

    it('opens nothing without a ticket, with a ticket Orbit refuses, with a resting machine, or when Orbit is down', async () => {
        const attempt = (query: string) =>
            new Promise<number>((resolve) => {
                const upgrade = httpRequest({ host: '127.0.0.1', port: (http.address() as AddressInfo).port, path: `/computer/screen${query}`, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' } });
                upgrade.on('response', (response) => resolve(response.statusCode ?? 0));
                upgrade.on('upgrade', (response) => resolve(response.statusCode ?? 0));
                upgrade.on('error', () => resolve(0));
                upgrade.end();
            });
        expect(await attempt('')).toBe(400);
        expect(orbit.open).not.toHaveBeenCalled();
        orbit.open.mockResolvedValueOnce({ ok: false, reason: 'invalid' });
        expect(await attempt('?ticket=bad')).toBe(403);
        orbit.open.mockResolvedValueOnce({ ok: false, reason: 'resting' });
        expect(await attempt('?ticket=t')).toBe(409);
        orbit.open.mockRejectedValueOnce(new Error('down'));
        expect(await attempt('?ticket=t')).toBe(503);
        expect(gateway.open()).toBe(0);
        expect(connectedTo).toEqual([]);
    });

    it('closes a viewer whose machine address is no address, and does not keep counting it', async () => {
        orbit.open.mockResolvedValueOnce(opened('watch', { upstream: 'not an address' }));
        const socket = await viewer();
        expect(await closed(socket)).toBe(1011);
        await until(() => gateway.open() === 0);
        expect(connectedTo).toEqual([]);
    });

    it('leaves every other upgrade alone', () => {
        const socket = { write: vi.fn(), destroy: vi.fn() };
        expect(gateway.handleUpgrade({ url: '/other' } as never, socket as never, Buffer.alloc(0))).toBe(false);
        expect(socket.destroy).not.toHaveBeenCalled();
    });

    it('survives the viewer’s connection erroring while Orbit is still being asked (the bot server must not go down for it)', async () => {
        const { EventEmitter } = await import('node:events');
        const socket = Object.assign(new EventEmitter(), { write: vi.fn(), destroy: vi.fn() });
        let answer: (value: { ok: false; reason: string }) => void = () => undefined;
        const slow: ScreenOrbit = { open: () => new Promise((resolve) => (answer = resolve as never)), check: async () => ({ ok: true, mode: 'watch' as ScreenMode }), switch: async () => ({ ok: false, reason: 'x' }), release: async () => undefined };
        const slowGateway = createScreenGateway({ orbit: slow });
        expect(slowGateway.handleUpgrade({ url: '/computer/screen?ticket=t' } as never, socket as never, Buffer.alloc(0))).toBe(true);
        expect(() => socket.emit('error', new Error('read ECONNRESET'))).not.toThrow();
        answer({ ok: false, reason: 'denied' });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(socket.destroy).toHaveBeenCalled();
        slowGateway.close();
    });

    it('does not take, and does not throw on, a request address that cannot be read', () => {
        const socket = { write: vi.fn(), destroy: vi.fn() };
        const throwing = createScreenGateway({ orbit: { open: async () => ({ ok: false, reason: 'x' }) as never, check: async () => ({ ok: true, mode: 'watch' as ScreenMode }), switch: async () => ({ ok: false, reason: 'x' }), release: async () => undefined } });
        for (const bad of ['//', '///', 'http://[', '//host:99999999/x']) expect(() => throwing.handleUpgrade({ url: bad } as never, socket as never, Buffer.alloc(0))).not.toThrow();
        throwing.close();
    });

    describe('keeping one screen open while the keyboard changes hands', () => {
        const textFrame = (value: Record<string, unknown>) => JSON.stringify(value);
        const typed = (socket: WebSocket, count: number) => {
            for (let i = 0; i < count; i++) socket.send(key);
        };
        const keysOnMachine = () => machineReceived.filter((part) => part.equals(key)).length;
        const handshaken = async (socket: WebSocket) => {
            for (const part of handshake) socket.send(part);
            await until(() => machineReceived.length >= 3);
        };
        const useGateway = (extra: Record<string, unknown> = {}) => {
            gateway.close();
            gateway = createScreenGateway({ orbit, connect: openMachine, inputCheckMs: 100, barrierMs: 400, log: { warn: () => undefined, error: () => undefined }, ...extra });
        };

        it('takes the keyboard on the open socket: no second connection to the machine, nothing typed is sent before Orbit says yes, and everything after it is', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            let yes: () => void = () => undefined;
            orbit.switch.mockImplementation(() => new Promise((resolve) => (yes = () => resolve({ ok: true }))));
            orbit.check.mockImplementation(async (ticket: string) => ({ ok: true, mode: ticket === 'in-1' ? 'input' : 'watch' }));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            // Orbit has not answered: what is typed now is kept, and nothing is sent
            typed(socket, 3);
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(keysOnMachine()).toBe(0);
            yes();
            // With Orbit's yes the kept keys go first, in order, and then what is typed after it
            await until(() => keysOnMachine() === 3);
            typed(socket, 2);
            await until(() => keysOnMachine() === 5);
            expect(machineSockets).toHaveLength(1);
            expect(connectedTo).toHaveLength(1);
            // Orbit was asked with the input ticket, for the watch ticket's own socket, under a name of its own
            const [given, from, name] = orbit.switch.mock.calls[0];
            expect([given, from]).toEqual(['in-1', 'watch-1']);
            expect(typeof name).toBe('string');
            // and the checks that follow carry that name
            await until(() => orbit.check.mock.calls.some((call) => call[0] === 'in-1' && call[1] === name));
        });

        it('closes the socket when Orbit refuses the keyboard, and never sends what was typed', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            orbit.switch.mockResolvedValue({ ok: false, reason: 'not_taken_over' });
            const socket = await viewer('watch-1');
            await handshaken(socket);
            const code = closed(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            typed(socket, 2);
            expect(await code).toBe(1008);
            expect(keysOnMachine()).toBe(0);
        });

        it('does not understand a text message it was not made for, and closes', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            for (const bad of ['not json', textFrame({ t: 'other' }), textFrame({ t: 'input' }), textFrame({ t: 'input', ticket: 5 })]) {
                const socket = await viewer();
                const code = closed(socket);
                socket.send(bad);
                expect(await code).toBe(1008);
            }
            expect(orbit.switch).not.toHaveBeenCalled();
        });

        it('goes back to watching the moment Orbit says the keyboard is not the person’s: input is cut first, Orbit is told closed only after the machine has read everything sent, and the picture stays', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            orbit.switch.mockResolvedValue({ ok: true });
            let handedBack = false;
            orbit.check.mockImplementation(async (ticket: string) => (ticket === 'in-1' ? (handedBack ? { ok: false, reason: 'not_taken_over' } : { ok: true, mode: 'input' }) : { ok: true, mode: 'watch' }));
            // What the machine had read when Orbit was told, and when it had last read a key
            let readWhenTold = -1;
            orbit.release.mockImplementation(async () => {
                readWhenTold = keysOnMachine();
            });
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            // The person types without stopping while the hand back happens
            let sent = 0;
            const flood = setInterval(() => {
                socket.send(key);
                sent++;
            }, 2);
            await until(() => keysOnMachine() > 20);
            handedBack = true;
            await until(() => orbit.release.mock.calls.length === 1);
            clearInterval(flood);
            // Everything the gateway let through had reached the machine when Orbit was told, and nothing reached it after
            const atRelease = readWhenTold;
            await new Promise((resolve) => setTimeout(resolve, 300));
            expect(keysOnMachine()).toBe(atRelease);
            expect(sent).toBeGreaterThan(atRelease);
            expect(orbit.release.mock.calls[0][0]).toBe('in-1');
            // The picture was never reconnected, and the socket still watches (keys are dropped now)
            expect(machineSockets).toHaveLength(1);
            expect(socket.readyState).toBe(WebSocket.OPEN);
            typed(socket, 3);
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(keysOnMachine()).toBe(atRelease);
        });

        it('a take over that comes while the last stretch is still being proved closed never gets its own stretch closed by it: only the first name is released, the second keeps typing', async () => {
            useGateway({ barrierMs: 400 });
            orbit.open.mockResolvedValue(opened('watch'));
            orbit.switch.mockResolvedValue({ ok: true });
            orbit.check.mockImplementation(async (ticket: string) => ({ ok: true, mode: ticket === 'in-1' || ticket === 'in-2' ? 'input' : 'watch' }));
            // The machine's server answers a ping late, so the proof for the first stretch is still out when the second take over arrives
            const socket = await viewer('watch-1');
            await handshaken(socket);
            const machine = () => machineSockets[0] as unknown as { pong: (data?: Buffer) => void };
            const realPong = machine().pong.bind(machine());
            machine().pong = (data?: Buffer) => void setTimeout(() => realPong(data), 150);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            socket.send(textFrame({ t: 'watch' }));
            socket.send(textFrame({ t: 'input', ticket: 'in-2' }));
            await until(() => orbit.switch.mock.calls.length === 2);
            await until(() => orbit.release.mock.calls.length >= 1);
            await new Promise((resolve) => setTimeout(resolve, 400));
            const first = orbit.switch.mock.calls[0][2];
            const second = orbit.switch.mock.calls[1][2];
            expect(first).not.toBe(second);
            // Only the first stretch is closed; the second is live and is not told closed
            expect(orbit.release.mock.calls.map((call) => call[1])).toEqual([first]);
            typed(socket, 2);
            await until(() => keysOnMachine() === 2);
        });

        it('a "watch" that comes while the keyboard is still being taken is done once the take over settles', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            let yes: () => void = () => undefined;
            orbit.switch.mockImplementation(() => new Promise((resolve) => (yes = () => resolve({ ok: true }))));
            orbit.check.mockImplementation(async (ticket: string) => ({ ok: true, mode: ticket === 'in-1' ? 'input' : 'watch' }));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            socket.send(textFrame({ t: 'watch' }));
            await new Promise((resolve) => setTimeout(resolve, 50));
            yes();
            await until(() => orbit.release.mock.calls.length === 1);
            typed(socket, 2);
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(keysOnMachine()).toBe(0);
        });

        it('what is typed while the last hand back is still being proved is kept and goes on with Orbit’s yes (the page already has input on)', async () => {
            useGateway({ barrierMs: 400 });
            orbit.open.mockResolvedValue(opened('watch'));
            orbit.switch.mockResolvedValue({ ok: true });
            orbit.check.mockImplementation(async (ticket: string) => ({ ok: true, mode: ticket.startsWith('in-') ? 'input' : 'watch' }));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            const machine = () => machineSockets[0] as unknown as { pong: (data?: Buffer) => void };
            const realPong = machine().pong.bind(machine());
            machine().pong = (data?: Buffer) => void setTimeout(() => realPong(data), 200);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            socket.send(textFrame({ t: 'watch' }));
            socket.send(textFrame({ t: 'input', ticket: 'in-2' }));
            // The first stretch's proof is still out (the pong is late): this is typed in that wait
            typed(socket, 3);
            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(keysOnMachine()).toBe(0);
            await until(() => orbit.switch.mock.calls.length === 2);
            await until(() => keysOnMachine() === 3);
        });

        it('keys typed after a later ask while the first switch is out wait for that ask’s own yes: they are not sent under the first one, and are dropped when the second is refused', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            let yes: () => void = () => undefined;
            orbit.switch.mockImplementationOnce(() => new Promise((resolve) => (yes = () => resolve({ ok: true }))));
            orbit.switch.mockResolvedValue({ ok: false, reason: 'not_taken_over' });
            orbit.check.mockImplementation(async (ticket: string) => ({ ok: true, mode: ticket.startsWith('in-') ? 'input' : 'watch' }));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            const code = closed(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            typed(socket, 2);
            socket.send(textFrame({ t: 'watch' }));
            socket.send(textFrame({ t: 'input', ticket: 'in-2' }));
            typed(socket, 3);
            await new Promise((resolve) => setTimeout(resolve, 50));
            yes();
            // Only what was typed for the first ask goes on with its yes
            await until(() => keysOnMachine() === 2);
            await until(() => orbit.switch.mock.calls.length === 2);
            expect(await code).toBe(1008);
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(keysOnMachine()).toBe(2);
        });

        it('input typed for an ask that a later ask replaced is dropped: only what was typed for the last ask goes on with its yes', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            let yes: () => void = () => undefined;
            orbit.switch.mockImplementationOnce(() => new Promise((resolve) => (yes = () => resolve({ ok: true }))));
            orbit.switch.mockResolvedValue({ ok: true });
            orbit.check.mockImplementation(async (ticket: string) => ({ ok: true, mode: ticket.startsWith('in-') ? 'input' : 'watch' }));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            typed(socket, 1);
            socket.send(textFrame({ t: 'watch' }));
            socket.send(textFrame({ t: 'input', ticket: 'in-2' }));
            typed(socket, 4);
            socket.send(textFrame({ t: 'watch' }));
            socket.send(textFrame({ t: 'input', ticket: 'in-3' }));
            typed(socket, 2);
            await new Promise((resolve) => setTimeout(resolve, 50));
            yes();
            // 1 for the first ask and 2 for the last: the 4 typed for the ask that was replaced are never sent
            await until(() => orbit.switch.mock.calls.length === 2);
            await until(() => keysOnMachine() === 3);
            await new Promise((resolve) => setTimeout(resolve, 150));
            expect(keysOnMachine()).toBe(3);
            expect(orbit.switch.mock.calls[1][0]).toBe('in-3');
        });

        it('keys typed after a later ask go on with that ask’s yes', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            let yes: () => void = () => undefined;
            orbit.switch.mockImplementationOnce(() => new Promise((resolve) => (yes = () => resolve({ ok: true }))));
            orbit.switch.mockResolvedValue({ ok: true });
            orbit.check.mockImplementation(async (ticket: string) => ({ ok: true, mode: ticket.startsWith('in-') ? 'input' : 'watch' }));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            typed(socket, 2);
            socket.send(textFrame({ t: 'watch' }));
            socket.send(textFrame({ t: 'input', ticket: 'in-2' }));
            typed(socket, 3);
            await new Promise((resolve) => setTimeout(resolve, 50));
            yes();
            await until(() => keysOnMachine() === 5);
        });

        it('a check of the watch ticket that was out when the keyboard started changing hands is not taken for the new state, even if Orbit saw the switch first', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            let answerCheck: () => void = () => undefined;
            orbit.check.mockImplementationOnce(() => new Promise((resolve) => (answerCheck = () => resolve({ ok: true, mode: 'input' }))));
            orbit.check.mockImplementation(async (ticket: string) => ({ ok: true, mode: ticket.startsWith('in-') ? 'input' : 'watch' }));
            let yes: () => void = () => undefined;
            orbit.switch.mockImplementation(() => new Promise((resolve) => (yes = () => resolve({ ok: true }))));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            await until(() => orbit.check.mock.calls.length === 1);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            // Orbit answered the older check after the switch: with the new mode
            answerCheck();
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(socket.readyState).toBe(WebSocket.OPEN);
            yes();
            typed(socket, 1);
            await until(() => keysOnMachine() === 1);
            expect(socket.readyState).toBe(WebSocket.OPEN);
        });

        it('a watch check asked while the keyboard is being taken, and answered with mode input, does not close the screen', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch', { checkEveryMs: 1000 }));
            // The check that is asked while the switch is out comes back with the new mode (Orbit saw the switch first)
            orbit.check.mockImplementation(async (ticket: string) => ({ ok: true, mode: ticket === 'in-1' || ticket === 'watch-1' ? 'input' : 'watch' }));
            let yes: () => void = () => undefined;
            orbit.switch.mockImplementation(() => new Promise((resolve) => (yes = () => resolve({ ok: true }))));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            // Wait for a check to be asked and answered during the switch
            const before = orbit.check.mock.calls.length;
            await until(() => orbit.check.mock.calls.length > before, 4000);
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(socket.readyState).toBe(WebSocket.OPEN);
            yes();
            typed(socket, 1);
            await until(() => keysOnMachine() === 1);
        });

        it('a hand back lets go of every key and button that was pressed, before the proof it was read: nothing stays down while the screen goes on watching', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            orbit.switch.mockResolvedValue({ ok: true });
            orbit.check.mockImplementation(async (ticket: string) => ({ ok: true, mode: ticket === 'in-1' ? 'input' : 'watch' }));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            const keyUp = Buffer.from([4, 0, 0, 0, 0, 0, 0, 65]);
            const other = Buffer.from([4, 1, 0, 0, 0, 0, 0, 66]);
            socket.send(key);
            socket.send(other);
            // the second key is let go by the person before the hand back
            socket.send(Buffer.from([4, 0, 0, 0, 0, 0, 0, 66]));
            socket.send(pointer);
            await until(() => machineReceived.some((part) => part.equals(pointer)));
            socket.send(textFrame({ t: 'watch' }));
            // The key still pressed (65) and the button are let go; the key already let go (66) is not let go twice
            await until(() => machineReceived.some((part) => part.equals(keyUp)));
            await until(() => machineReceived.some((part) => part.equals(Buffer.from([5, 0, 0, 10, 0, 20]))));
            expect(machineReceived.filter((part) => part.equals(Buffer.from([4, 0, 0, 0, 0, 0, 0, 66])))).toHaveLength(1);
            // What the person lets go after the hand back is not sent on
            socket.send(keyUp);
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(machineReceived.filter((part) => part.equals(keyUp))).toHaveLength(1);
        });

        it('a page that closes while a key and a button are held lets go of them on the machine first (Opus on #2209)', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            orbit.switch.mockResolvedValue({ ok: true });
            orbit.check.mockImplementation(async (ticket: string) => ({ ok: true, mode: ticket === 'in-1' ? 'input' : 'watch' }));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            const keyUp = Buffer.from([4, 0, 0, 0, 0, 0, 0, 65]);
            socket.send(key);
            socket.send(pointer);
            await until(() => machineReceived.some((part) => part.equals(pointer)));
            // The person's page goes away with the key and the button still down
            socket.close();
            await until(() => machineReceived.some((part) => part.equals(keyUp)));
            await until(() => machineReceived.some((part) => part.equals(Buffer.from([5, 0, 0, 10, 0, 20]))));
            // ...and each is let go once, behind what was pressed
            expect(machineReceived.filter((part) => part.equals(keyUp))).toHaveLength(1);
            expect(machineReceived.findIndex((part) => part.equals(keyUp))).toBeGreaterThan(machineReceived.findIndex((part) => part.equals(key)));
        });

        it('a yes that comes after the time an input stretch may wait is not used: nothing held is sent, the grant is told closed, and the screen closes', async () => {
            useGateway({ inputYesMs: 150 });
            orbit.open.mockResolvedValue(opened('watch'));
            let yes: () => void = () => undefined;
            orbit.switch.mockImplementation(() => new Promise((resolve) => (yes = () => resolve({ ok: true }))));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            const code = closed(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            typed(socket, 3);
            await new Promise((resolve) => setTimeout(resolve, 300));
            yes();
            expect(await code).toBe(1011);
            await until(() => orbit.release.mock.calls.length === 1);
            expect(orbit.release.mock.calls[0][1]).toBe(orbit.switch.mock.calls[0][2]);
            expect(keysOnMachine()).toBe(0);
        });

        it('a check of the last stretch that is still out does not hold up the first check of the next one', async () => {
            useGateway({ barrierMs: 300 });
            orbit.open.mockResolvedValue(opened('watch'));
            orbit.switch.mockResolvedValue({ ok: true });
            let hung = false;
            orbit.check.mockImplementation((ticket: string) => {
                // the first stretch's check never comes back
                if (ticket === 'in-1' && !hung) {
                    hung = true;
                    return new Promise(() => undefined);
                }
                return Promise.resolve({ ok: true, mode: ticket.startsWith('in-') ? 'input' : 'watch' });
            });
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.check.mock.calls.some((call) => call[0] === 'in-1'));
            socket.send(textFrame({ t: 'watch' }));
            await until(() => orbit.release.mock.calls.length >= 1, 4000);
            socket.send(textFrame({ t: 'input', ticket: 'in-2' }));
            await until(() => orbit.switch.mock.calls.length === 2);
            // the new stretch is asked about while the old one's check is still out
            await until(() => orbit.check.mock.calls.some((call) => call[0] === 'in-2'), 2000);
            expect(socket.readyState).toBe(WebSocket.OPEN);
        });

        it('a refusal of an ask that a newer ask replaced does not close the screen: the newer ask goes to Orbit, and only what was typed for it is kept and sent on its yes', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            let no: () => void = () => undefined;
            orbit.switch.mockImplementationOnce(() => new Promise((resolve) => (no = () => resolve({ ok: false, reason: 'not_taken_over' }))));
            orbit.switch.mockResolvedValue({ ok: true });
            orbit.check.mockImplementation(async (ticket: string) => ({ ok: true, mode: ticket.startsWith('in-') ? 'input' : 'watch' }));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            typed(socket, 2);
            socket.send(textFrame({ t: 'watch' }));
            socket.send(textFrame({ t: 'input', ticket: 'in-2' }));
            typed(socket, 3);
            await new Promise((resolve) => setTimeout(resolve, 50));
            no();
            await until(() => orbit.switch.mock.calls.length === 2);
            expect(orbit.switch.mock.calls[1][0]).toBe('in-2');
            // only the 3 typed for the newer ask are sent; the 2 for the refused one are not
            await until(() => keysOnMachine() === 3);
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(keysOnMachine()).toBe(3);
            expect(socket.readyState).toBe(WebSocket.OPEN);
        });

        it('a refusal of an ask that a "watch" replaced keeps the screen watching, and nothing typed is sent', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            let no: () => void = () => undefined;
            orbit.switch.mockImplementation(() => new Promise((resolve) => (no = () => resolve({ ok: false, reason: 'not_taken_over' }))));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            typed(socket, 2);
            socket.send(textFrame({ t: 'watch' }));
            await new Promise((resolve) => setTimeout(resolve, 50));
            no();
            await new Promise((resolve) => setTimeout(resolve, 150));
            typed(socket, 2);
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(socket.readyState).toBe(WebSocket.OPEN);
            expect(keysOnMachine()).toBe(0);
        });

        it('an older check finishing during a newer stretch does not move the newer stretch’s schedule', async () => {
            useGateway({ barrierMs: 300 });
            orbit.open.mockResolvedValue(opened('watch'));
            orbit.switch.mockResolvedValue({ ok: true });
            let finishOld: () => void = () => undefined;
            let first = true;
            const askedAt: number[] = [];
            orbit.check.mockImplementation((ticket: string) => {
                if (ticket === 'in-2') askedAt.push(Date.now());
                if (ticket === 'in-1' && first) {
                    first = false;
                    return new Promise((resolve) => (finishOld = () => resolve({ ok: true, mode: 'input' })));
                }
                return Promise.resolve({ ok: true, mode: ticket.startsWith('in-') ? 'input' : 'watch' });
            });
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.check.mock.calls.some((call) => call[0] === 'in-1'));
            socket.send(textFrame({ t: 'watch' }));
            await until(() => orbit.release.mock.calls.length >= 1, 4000);
            socket.send(textFrame({ t: 'input', ticket: 'in-2' }));
            await until(() => askedAt.length >= 1, 2000);
            // The newer stretch asks every 250 ms: the older check finishes just before its next ask, and that ask must still come on time (a moved schedule would make it ~450 ms)
            await new Promise((resolve) => setTimeout(resolve, 200 - (Date.now() - askedAt[0])));
            finishOld();
            await until(() => askedAt.length >= 2, 2000);
            expect(askedAt[1] - askedAt[0]).toBeLessThan(360);
            expect(socket.readyState).toBe(WebSocket.OPEN);
        });

        it('what was typed while Orbit was asked is dropped when Orbit says no: nothing reaches the machine', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            let no: () => void = () => undefined;
            orbit.switch.mockImplementation(() => new Promise((resolve) => (no = () => resolve({ ok: false, reason: 'not_taken_over' }))));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            const code = closed(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            typed(socket, 4);
            no();
            expect(await code).toBe(1008);
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(keysOnMachine()).toBe(0);
        });

        it('a watch and then a new input that come while the keyboard is being taken: the last ask wins, after the stretch just granted is handed back', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            let yes: () => void = () => undefined;
            orbit.switch.mockImplementationOnce(() => new Promise((resolve) => (yes = () => resolve({ ok: true }))));
            orbit.switch.mockResolvedValue({ ok: true });
            orbit.check.mockImplementation(async (ticket: string) => ({ ok: true, mode: ticket.startsWith('in-') ? 'input' : 'watch' }));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            socket.send(textFrame({ t: 'watch' }));
            socket.send(textFrame({ t: 'input', ticket: 'in-2' }));
            await new Promise((resolve) => setTimeout(resolve, 50));
            yes();
            // The first stretch is closed, the second is taken, and typing works under it
            await until(() => orbit.switch.mock.calls.length === 2);
            await until(() => orbit.release.mock.calls.length >= 1);
            expect(orbit.switch.mock.calls[1][0]).toBe('in-2');
            expect(orbit.release.mock.calls[0][1]).toBe(orbit.switch.mock.calls[0][2]);
            typed(socket, 2);
            await until(() => keysOnMachine() === 2);
            expect(socket.readyState).toBe(WebSocket.OPEN);
        });

        it('an answer to a check asked about an earlier stretch does not hand back, or close, the one that is live now', async () => {
            useGateway({ barrierMs: 100 });
            orbit.open.mockResolvedValue(opened('watch'));
            orbit.switch.mockResolvedValue({ ok: true });
            // The first stretch's check is slow and says no, after the second stretch was taken
            let lateNo: () => void = () => undefined;
            let slow = true;
            orbit.check.mockImplementation((ticket: string) => {
                if (ticket === 'in-1' && slow) {
                    slow = false;
                    return new Promise((resolve) => (lateNo = () => resolve({ ok: false, reason: 'not_taken_over' })));
                }
                return Promise.resolve({ ok: true, mode: ticket.startsWith('in-') ? 'input' : 'watch' });
            });
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.check.mock.calls.some((call) => call[0] === 'in-1'));
            socket.send(textFrame({ t: 'watch' }));
            await until(() => orbit.release.mock.calls.length >= 1);
            socket.send(textFrame({ t: 'input', ticket: 'in-2' }));
            await until(() => orbit.switch.mock.calls.length === 2);
            lateNo();
            await new Promise((resolve) => setTimeout(resolve, 100));
            typed(socket, 2);
            await until(() => keysOnMachine() === 2);
            expect(socket.readyState).toBe(WebSocket.OPEN);
        });

        it('the first check after a take over counts from when the switch was asked for, so a slow yes is still confirmed before the deadline (CodeRabbit on #2207)', async () => {
            useGateway({ inputYesMs: 1500, inputCheckMs: 10_000 });
            orbit.open.mockResolvedValue(opened('watch', { checkEveryMs: 60_000 }));
            // Orbit says yes after 1.2 s of the 1.5 s an input stretch may wait
            orbit.switch.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 1200)));
            orbit.check.mockImplementation(async (ticket: string) => ({ ok: true, mode: ticket === 'in-1' ? 'input' : 'watch' }));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            let gone = false;
            void closed(socket).then(() => (gone = true));
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            await new Promise((resolve) => setTimeout(resolve, 2600));
            // asked again in time (more than once), and still open
            expect(orbit.check.mock.calls.filter((call) => call[0] === 'in-1').length).toBeGreaterThanOrEqual(2);
            expect(gone).toBe(false);
        });

        it('a close the gateway began while a hand back waits for its last check still gets the stretch told closed (the machine read everything before the Close)', async () => {
            useGateway({ barrierMs: 600 });
            orbit.open.mockResolvedValue(opened('watch'));
            orbit.switch.mockResolvedValue({ ok: true });
            let slow = false;
            orbit.check.mockImplementation((ticket: string) => (slow && ticket === 'in-1' ? new Promise(() => undefined) : Promise.resolve({ ok: true, mode: ticket.startsWith('in-') ? 'input' : 'watch' })));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            slow = true;
            await until(() => orbit.check.mock.calls.some((call) => call[0] === 'in-1'));
            // The hand back begins and waits for the check that is out; the person's page closes meanwhile, and the gateway closes the machine's connection after its last input
            socket.send(textFrame({ t: 'watch' }));
            await new Promise((resolve) => setTimeout(resolve, 50));
            socket.close();
            await until(() => orbit.release.mock.calls.length === 1);
            expect(orbit.release.mock.calls[0][1]).toBe(orbit.switch.mock.calls[0][2]);
        });


        it('a close the machine began proves nothing: the stretch is not told closed (its Close can pass input still on the way), the lease runs out by itself', async () => {
            useGateway({ barrierMs: 600 });
            orbit.open.mockResolvedValue(opened('watch'));
            orbit.switch.mockResolvedValue({ ok: true });
            let slow = false;
            orbit.check.mockImplementation((ticket: string) => (slow && ticket === 'in-1' ? new Promise(() => undefined) : Promise.resolve({ ok: true, mode: ticket.startsWith('in-') ? 'input' : 'watch' })));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            slow = true;
            await until(() => orbit.check.mock.calls.some((call) => call[0] === 'in-1'));
            socket.send(textFrame({ t: 'watch' }));
            await new Promise((resolve) => setTimeout(resolve, 50));
            // The machine's web server sends its own Close, whatever it has read
            machineSockets[0].close(1000, 'bye');
            await closed(socket);
            await new Promise((resolve) => setTimeout(resolve, 900));
            expect(orbit.release).not.toHaveBeenCalled();
        });

        it('a close of the machine that answers our Close but never answered the ping before it is not proof either: a Close of its own that crossed ours looks the same (CodeRabbit on #2209)', async () => {
            useGateway({ inputCheckMs: 60_000 });
            orbit.open.mockResolvedValue(opened('input', { checkEveryMs: 60_000 }));
            const socket = await viewer('in-1');
            await handshaken(socket);
            // The machine's end does not answer pings (as when it had already sent its own Close), yet closes cleanly when the gateway's Close arrives
            (machineSockets[0] as unknown as { pong: () => void }).pong = () => undefined;
            socket.close();
            await closed(socket);
            await new Promise((resolve) => setTimeout(resolve, 400));
            expect(orbit.release).not.toHaveBeenCalled();
        });

        it('a machine that began the close first is not proof even when the gateway ends the connection before the machine\'s close is seen (a viewer that leaves in between)', async () => {
            useGateway({ inputCheckMs: 60_000 });
            orbit.open.mockResolvedValue(opened('input', { checkEveryMs: 60_000 }));
            const socket = await viewer('in-1');
            await handshaken(socket);
            holdMachineClose = true;
            // The machine's Close arrives first: the gateway's end of the connection is closing by the machine's doing
            machineSockets[0].close(1000, 'bye');
            await until(() => gatewaySockets[0].readyState === WebSocket.CLOSING || gatewaySockets[0].readyState === WebSocket.CLOSED);
            // ...and then the viewer leaves, so the gateway ends the connection before the machine's 'close' is seen
            socket.close();
            await closed(socket);
            heldCloses.splice(0).forEach((run) => run());
            await new Promise((resolve) => setTimeout(resolve, 300));
            expect(orbit.release).not.toHaveBeenCalled();
        });

        it('an input socket whose machine closes first is not told closed either, but one the person closes is', async () => {
            useGateway({ inputCheckMs: 60_000 });
            orbit.open.mockResolvedValue(opened('input', { checkEveryMs: 60_000 }));
            const byMachine = await viewer('in-1');
            await handshaken(byMachine);
            machineSockets[0].close(1000, 'bye');
            await closed(byMachine);
            await new Promise((resolve) => setTimeout(resolve, 300));
            expect(orbit.release).not.toHaveBeenCalled();
            const byPerson = await viewer('in-2');
            await handshaken(byPerson);
            // The shared `machineReceived` count is already met by the first connection: wait for this one's own upstream to be open before the page leaves
            await until(() => gatewaySockets[1]?.readyState === WebSocket.OPEN && machineSockets[1]?.readyState === WebSocket.OPEN);
            byPerson.close();
            await until(() => orbit.release.mock.calls.length === 1);
            expect(orbit.release.mock.calls[0][0]).toBe('in-2');
        });

        it('tells Orbit nothing when it cannot prove what was sent has arrived: the lease runs out by itself', async () => {
            useGateway({ barrierMs: 200 });
            orbit.open.mockResolvedValue(opened('watch'));
            orbit.switch.mockResolvedValue({ ok: true });
            let handedBack = false;
            orbit.check.mockImplementation(async (ticket: string) => (ticket === 'in-1' ? (handedBack ? { ok: false, reason: 'not_taken_over' } : { ok: true, mode: 'input' }) : { ok: true, mode: 'watch' }));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            // The machine's server never answers a ping
            (machineSockets[0] as unknown as { pong: () => void }).pong = () => undefined;
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            typed(socket, 3);
            await until(() => keysOnMachine() === 3);
            handedBack = true;
            await new Promise((resolve) => setTimeout(resolve, 900));
            expect(orbit.release).not.toHaveBeenCalled();
            // It still stopped sending on at once
            typed(socket, 2);
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(keysOnMachine()).toBe(3);
        });

        it('goes back to watching when the person’s page says so, without waiting for the next check', async () => {
            useGateway({ inputCheckMs: 60_000 });
            orbit.open.mockResolvedValue(opened('watch', { checkEveryMs: 60_000 }));
            orbit.switch.mockResolvedValue({ ok: true });
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            typed(socket, 2);
            await until(() => keysOnMachine() === 2);
            socket.send(textFrame({ t: 'watch' }));
            await until(() => orbit.release.mock.calls.length === 1);
            expect(orbit.release.mock.calls[0][0]).toBe('in-1');
            typed(socket, 2);
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(keysOnMachine()).toBe(2);
            expect(socket.readyState).toBe(WebSocket.OPEN);
        });

        it('an input socket opened as input has nothing to watch with: handing back ends it, after telling Orbit', async () => {
            useGateway({ inputCheckMs: 60_000 });
            orbit.open.mockResolvedValue(opened('input', { checkEveryMs: 60_000 }));
            const socket = await viewer('in-1');
            await handshaken(socket);
            const code = closed(socket);
            socket.send(textFrame({ t: 'watch' }));
            await until(() => orbit.release.mock.calls.length === 1);
            expect(await code).toBe(1000);
            expect(orbit.release.mock.calls[0][0]).toBe('in-1');
            // It was opened under the name it is released under
            expect(orbit.release.mock.calls[0][1]).toBe(orbit.open.mock.calls[0][1]);
        });

        it('tells Orbit an input socket is closed when it closes cleanly, but not when its connection to the machine is cut', async () => {
            useGateway({ inputCheckMs: 60_000 });
            orbit.open.mockResolvedValue(opened('input', { checkEveryMs: 60_000 }));
            const clean = await viewer('in-1');
            await handshaken(clean);
            clean.close();
            await until(() => orbit.release.mock.calls.length === 1);
            expect(orbit.release.mock.calls[0][0]).toBe('in-1');
            // A machine whose connection is cut proves nothing
            const cut = await viewer('in-2');
            await until(() => machineSockets.length === 2);
            machineSockets[1].terminate();
            await closed(cut);
            await new Promise((resolve) => setTimeout(resolve, 300));
            expect(orbit.release).toHaveBeenCalledTimes(1);
        });

        it('a socket the keyboard was taken on that ends while Orbit was being asked is told closed at once (nothing was sent on)', async () => {
            useGateway();
            orbit.open.mockResolvedValue(opened('watch'));
            let yes: () => void = () => undefined;
            orbit.switch.mockImplementation(() => new Promise((resolve) => (yes = () => resolve({ ok: true }))));
            const socket = await viewer('watch-1');
            await handshaken(socket);
            socket.send(textFrame({ t: 'input', ticket: 'in-1' }));
            await until(() => orbit.switch.mock.calls.length === 1);
            socket.close();
            await closed(socket);
            await new Promise((resolve) => setTimeout(resolve, 50));
            yes();
            await until(() => orbit.release.mock.calls.length === 1);
            expect(keysOnMachine()).toBe(0);
        });
    });
});
