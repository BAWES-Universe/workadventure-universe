// The worker, the bot server's relay and fake browsers talking through the real bridge. Fake speech only.
import { afterEach, describe, expect, it } from 'vitest';
import net from 'node:net';
import WebSocket from 'ws';
import { VoiceWorker } from '../src/server.ts';
import type { InputFrame } from '../src/transport.ts';
import { FakeHuman, type Rig, connectPeople, privateEvent, sleep, startRig, waitFor } from './harness.ts';

const rigs: Rig[] = [];
const humans: FakeHuman[] = [];
const restarted: VoiceWorker[] = [];

async function rig(options: Parameters<typeof startRig>[0] = {}): Promise<Rig> {
    const r = await startRig(options);
    rigs.push(r);
    return r;
}

const human = (id: string, withVideo = false, withMic = true): FakeHuman => {
    const h = new FakeHuman(id, withVideo, withMic);
    humans.push(h);
    return h;
};

/** What the game does when a person walks into a voice bot's bubble: a start, then the person's offer and candidates. */
async function connectBot(r: Rig, person: FakeHuman): Promise<void> {
    r.game.humans.set(person.id, person);
    r.calls.handlePrivateEvent(privateEvent(r.game, person.id, { $case: 'webRtcStartMessage', webRtcStartMessage: { userId: person.id, initiator: false } }));
    for (const signal of await person.offer()) {
        r.calls.handlePrivateEvent(privateEvent(r.game, person.id, { $case: 'webRtcSignal', webRtcSignal: { signal } }));
    }
}

const joined = (r: Rig, id: string) => r.fromWorker.some((m) => m.type === 'participant.join' && m.participantId === id);

afterEach(async () => {
    for (const h of humans.splice(0)) await h.close().catch(() => undefined);
    for (const w of restarted.splice(0)) await w.close().catch(() => undefined);
    for (const r of rigs.splice(0)) {
        r.calls.shutdown();
        await r.worker.close().catch(() => undefined);
    }
});

describe('listening in a group (round 8), peer-to-peer', () => {
    it('keeps taking a microphone when a friend joins (it listens for its name), stops on the person\'s own Stop, and takes it again once they ask and the worker confirms', async () => {
        const r = await rig();
        r.calls.groupGate = true;
        // The check that a line is for the bot is always set where the group rule is on (BotClient sets both)
        r.calls.hears = () => false;
        const granted: string[] = [];
        r.calls.onListenGranted = (_space, person) => granted.push(person);
        const alice = human('alice');
        r.calls.spaceUsers(r.game.spaceName, [{ spaceUserId: 'alice', uuid: 'uuid-alice', tags: [], name: 'alice' } as never]);
        await connectBot(r, alice);
        await waitFor('the audio connection', () => joined(r, 'alice'));
        alice.startMic();
        await waitFor('microphone audio', () => r.worker.counters.get('frames_heard') >= 10);

        // Bob joins the bubble: no tap is needed, alice's microphone is still taken and nobody is told it went off
        r.calls.spaceUserJoined(r.game.spaceName, { spaceUserId: 'bob', uuid: 'uuid-bob', tags: [], name: 'bob' } as never);
        await sleep(150);
        const heard = r.worker.counters.get('frames_heard');
        await waitFor('her microphone to keep arriving', () => r.worker.counters.get('frames_heard') > heard + 10);
        expect(r.game.listens.some(([to, l]) => to === 'alice' && l.state === 'off')).toBe(false);
        expect(r.game.listens.filter(([to]) => to === 'alice').pop()?.[1]).toMatchObject({ state: 'on' });
        expect(granted).toEqual([]);

        // She stops it herself: the worker confirms for her connection and her microphone is not taken any more
        const ask = (listen: string) =>
            r.calls.handlePrivateEvent(privateEvent(r.game, 'alice', { $case: 'voiceModeChoice', voiceModeChoice: { mode: 'talk', listen } }));
        ask('stop');
        await waitFor('the stop to be confirmed', () => r.game.listens.filter(([to]) => to === 'alice').pop()?.[1].state === 'off');
        await waitFor('the stop confirmation from the worker', () => r.fromWorker.some((m) => m.type === 'mode.ack' && m.participantId === 'alice'));
        const after = r.worker.counters.get('frames_heard');
        await sleep(300);
        expect(r.worker.counters.get('frames_heard')).toBe(after);
        expect(granted).toEqual([]);

        // She asks it to keep listening again: confirmed by the worker, her microphone is taken again
        const acks = r.fromWorker.filter((m) => m.type === 'mode.ack').length;
        ask('keep');
        await waitFor('the confirmation', () => r.fromWorker.filter((m) => m.type === 'mode.ack').length > acks);
        const ack = r.fromWorker.filter((m) => m.type === 'mode.ack').pop()!;
        expect(ack).toMatchObject({ participantId: 'alice', mode: 'talk', path: 'lane' });
        await waitFor('her microphone again', () => r.worker.counters.get('frames_heard') > after + 10);
        expect(r.game.listens.filter(([to]) => to === 'alice').pop()?.[1]).toEqual({ state: 'on', reason: '' });
        expect(granted).toEqual(['alice']);
        expect(r.violations).toEqual([]);
    });
});

describe('a voice bot and a person in a peer-to-peer bubble', () => {
    it('carries fake bot speech to the person and counts the permitted microphone audio', async () => {
        const frames: InputFrame[] = [];
        const r = await rig({ input: (f) => frames.push(f) });
        const alice = human('alice');
        await connectBot(r, alice);
        await waitFor('the audio connection', () => joined(r, 'alice'));

        alice.startMic(440);
        r.calls.say(r.game.spaceName, 'seg-1', 'hello there, this is the bot talking');
        await waitFor('bot audio at the person', () => alice.loudFrames >= 30);
        await waitFor('the microphone to be counted', () => r.worker.counters.get('frames_heard') >= 30);

        expect(alice.audioPackets).toBeGreaterThanOrEqual(30);
        expect(r.worker.counters.get('rtp_out')).toBeGreaterThanOrEqual(30);
        // The microphone arrives as 20 ms frames of 16 kHz audio, loud like the tone that was sent
        expect(frames[0].pcm16k.length).toBe(320);
        expect(frames[0].participantId).toBe('alice');
        expect(Math.max(...frames.slice(5).map((f) => Math.max(...f.pcm16k)))).toBeGreaterThan(3000);
        expect(r.worker.counters.get('heard_ms')).toBeGreaterThanOrEqual(r.worker.counters.get('frames_heard') * 19);
        // The tile of the bot shows an unmuted audio-only participant
        await waitFor('the constraint message', () => alice.dataMessages.length > 0);
        expect(alice.dataMessages[0]).toEqual({ type: 'constraint', message: { audio: true, video: false } });

        await waitFor('the segment to finish', () => r.fromWorker.some((m) => m.type === 'playback.progress' && m.finished));
        const done = r.fromWorker.find((m) => m.type === 'playback.progress' && m.finished);
        expect(done).toMatchObject({ segmentId: 'seg-1', interrupted: false, reason: 'completed' });
        expect(r.violations).toEqual([]);
    });

    it('takes no microphone audio unless the mode listens, and plays nothing when the mode is off', async () => {
        const r = await rig();
        const alice = human('alice');
        await connectBot(r, alice);
        await waitFor('the audio connection', () => joined(r, 'alice'));
        alice.startMic();
        await waitFor('microphone audio', () => r.worker.counters.get('frames_heard') >= 10);

        r.calls.setMode(r.game.spaceName, 'listen_only', 'alice');
        await sleep(100);
        const heard = r.worker.counters.get('frames_heard');
        await sleep(400);
        expect(r.worker.counters.get('frames_heard')).toBe(heard);
        expect(r.worker.counters.get('frames_gated')).toBeGreaterThan(10);

        // Still hears the bot
        const before = alice.audioPackets;
        r.calls.say(r.game.spaceName, 'seg-2', 'still here');
        await waitFor('bot audio', () => alice.audioPackets > before + 10);

        r.calls.setMode(r.game.spaceName, 'off', 'alice');
        await sleep(100);
        const quiet = alice.audioPackets;
        r.calls.say(r.game.spaceName, 'seg-3', 'nobody should hear this');
        await waitFor('the segment to be done', () => r.fromWorker.filter((m) => m.type === 'playback.progress' && m.finished).length >= 2);
        expect(alice.audioPackets - quiet).toBeLessThanOrEqual(2);
        expect(r.violations).toEqual([]);
    });

    it('follows what a person chooses: type and listen takes no microphone even when it is on, speak and read plays nothing, and back again', async () => {
        const r = await rig();
        const alice = human('alice');
        await connectBot(r, alice);
        await waitFor('the audio connection', () => joined(r, 'alice'));
        expect(r.game.statuses).toEqual([['alice', 'connecting'], ['alice', 'on']]);
        alice.startMic();
        await waitFor('microphone audio', () => r.worker.counters.get('frames_heard') >= 10);
        const choose = (mode: string) =>
            r.calls.handlePrivateEvent(privateEvent(r.game, 'alice', { $case: 'voiceModeChoice', voiceModeChoice: { mode } }));

        choose('type_and_listen');
        await sleep(100);
        const heard = r.worker.counters.get('frames_heard');
        await sleep(400);
        expect(r.worker.counters.get('frames_heard')).toBe(heard);
        // It still plays the bot to them
        const before = alice.audioPackets;
        r.calls.say(r.game.spaceName, 'seg-2', 'you type, you hear me');
        await waitFor('bot audio', () => alice.audioPackets > before + 10);

        choose('speak_and_read');
        await sleep(100);
        const quiet = alice.audioPackets;
        r.calls.say(r.game.spaceName, 'seg-3', 'nobody should hear this');
        await waitFor('the segment to be done', () => r.fromWorker.filter((m) => m.type === 'playback.progress' && m.finished).length >= 2);
        expect(alice.audioPackets - quiet).toBeLessThanOrEqual(2);
        // Their microphone is taken again
        const resumed = r.worker.counters.get('frames_heard');
        await waitFor('microphone audio again', () => r.worker.counters.get('frames_heard') > resumed + 10);
        expect(r.violations).toEqual([]);
    });

    it('lets a person with no microphone hear the bot: the offer has no audio line, so they are asked to add one', async () => {
        const frames: InputFrame[] = [];
        const r = await rig({ input: (f) => frames.push(f) });
        const dan = human('dan', false, false);
        dan.deliver = (signal) => r.calls.handlePrivateEvent(privateEvent(r.game, 'dan', { $case: 'webRtcSignal', webRtcSignal: { signal } }));
        await connectBot(r, dan);
        await waitFor('the audio connection', () => joined(r, 'dan'));
        // The bot answered the offer, then asked for the missing audio line; the person offered again
        await waitFor('the request for an audio line', () => dan.audioRequests === 1);
        expect(r.worker.counters.get('audio_requested')).toBe(1);

        r.calls.say(r.game.spaceName, 'seg-1', 'a person without a microphone can still hear the bot');
        await waitFor('bot audio at the person', () => dan.loudFrames >= 20);
        // Nothing comes in, and nobody is dropped
        expect(frames).toEqual([]);
        expect(r.worker.counters.get('frames_heard')).toBe(0);
        expect(r.worker.counters.get('signal_errors')).toBe(0);
        expect(r.fromWorker.some((m) => m.type === 'participant.leave')).toBe(false);
        expect(r.violations).toEqual([]);
    });

    it('refuses video: only the audio of an offer is answered', async () => {
        const r = await rig();
        const alice = human('alice', true);
        await connectBot(r, alice);
        await waitFor('the audio connection', () => joined(r, 'alice'));

        expect(alice.pc.remoteDescription!.sdp).toMatch(/m=video 0 /);
        expect(alice.pc.remoteDescription!.sdp).toMatch(/m=audio [1-9]/);
        expect(r.worker.counters.get('tracks_refused')).toBe(0);
        expect(alice.videoPackets).toBe(0);
        expect(r.violations).toEqual([]);
    });

    it('keeps one path when the person connects again: the old one is closed, and its messages are dropped', async () => {
        const r = await rig();
        const first = human('alice');
        await connectBot(r, first);
        await waitFor('the first connection', () => joined(r, 'alice'));
        const firstOpen = r.toWorker.find((m) => m.type === 'lane.open')!;
        first.startMic();

        const second = human('alice');
        await connectBot(r, second);
        await waitFor('the second connection', () => r.fromWorker.filter((m) => m.type === 'participant.join').length >= 2);
        expect(r.worker.laneCount()).toBe(1);
        expect(r.worker.counters.get('lanes_closed')).toBe(1);

        // Only the new path carries the bot's voice
        const oldBefore = first.audioPackets;
        const newBefore = second.audioPackets;
        r.calls.say(r.game.spaceName, 'seg-4', 'only the new connection hears me');
        await waitFor('audio on the new path', () => second.audioPackets > newBefore + 20);
        expect(first.audioPackets).toBe(oldBefore);

        // A late message addressed to the old epoch changes nothing
        const stale = r.worker.counters.get('stale_dropped');
        r.link().send({ type: 'lane.close', sessionId: (firstOpen as { sessionId: string }).sessionId, participantId: 'alice', epoch: (firstOpen as { epoch: number }).epoch });
        await waitFor('the stale message to be dropped', () => r.worker.counters.get('stale_dropped') > stale);
        expect(r.worker.laneCount()).toBe(1);
        expect(r.fromWorker.some((m) => m.type === 'error' && m.code === 'stale_epoch')).toBe(true);
        // ... and the old path is not announced as leaving: the bot server replaced it itself
        expect(r.fromWorker.filter((m) => m.type === 'participant.leave')).toEqual([]);
        expect(r.violations).toEqual([]);
    });

    it('leaves the people in the bubble talking to each other when the worker stops, and the bot goes text-only', async () => {
        const r = await rig();
        const alice = human('alice');
        const bob = human('bob');
        await connectPeople(alice, bob);
        await waitFor('the two people to connect', () => alice.state === 'connected' && bob.pc.connectionState === 'connected');
        await connectBot(r, alice);
        await waitFor('the audio connection', () => joined(r, 'alice'));
        alice.startMic();
        bob.startMic();
        await waitFor('both people to hear each other', () => alice.audioPackets > 20 && bob.audioPackets > 20);

        await r.worker.close();
        await waitFor('the bot to give up its call', () => r.game.disconnects.includes('alice'));
        expect(r.calls.hasCall(r.game.spaceName, 'alice')).toBe(false);

        // People's own audio goes on, unchanged
        const aliceBefore = alice.audioPackets;
        const bobBefore = bob.audioPackets;
        await sleep(700);
        expect(alice.audioPackets - aliceBefore).toBeGreaterThanOrEqual(25);
        expect(bob.audioPackets - bobBefore).toBeGreaterThanOrEqual(25);
        expect(alice.pc.connectionState).toBe('connected');

        // A new person arriving gets no audio connection with the bot, only a disconnect: the bot stays text-only
        const carol = human('carol');
        r.game.humans.set('carol', carol);
        r.calls.handlePrivateEvent(privateEvent(r.game, 'carol', { $case: 'webRtcStartMessage', webRtcStartMessage: { userId: 'carol', initiator: false } }));
        expect(r.game.disconnects).toContain('carol');
        expect(r.calls.stats.refusedStart).toBeGreaterThanOrEqual(1);
    });

    it('asks the people in the bubble for new offers when the worker comes back, and carries audio again', async () => {
        const r = await rig();
        const alice = human('alice');
        r.calls.spaceUsers(r.game.spaceName, [{ spaceUserId: 'alice', uuid: 'uuid-alice', tags: [], name: 'alice' } as never]);
        await connectBot(r, alice);
        await waitFor('the audio connection', () => joined(r, 'alice'));

        // The worker restarts on the same address; the bot server reconnects by itself
        await r.worker.close();
        await waitFor('the bot to give up its call', () => r.game.disconnects.includes('alice'));
        const back = new VoiceWorker({ port: r.workerPort, host: '127.0.0.1', maxLanes: 50, maxSessionsPerConnection: 8, ice: { iceServers: [] } });
        restarted.push(back);
        await back.listen();
        await waitFor('the person to be asked for a new offer', () => r.game.starts.includes('alice'), 15000);

        // The person answers the way the game's start makes them: a new offer on a new connection
        const again = human('alice');
        r.game.humans.set('alice', again);
        for (const signal of await again.offer()) {
            r.calls.handlePrivateEvent(privateEvent(r.game, 'alice', { $case: 'webRtcSignal', webRtcSignal: { signal } }));
        }
        await waitFor('the new audio connection', () => back.counters.get('lanes_connected') === 1);
        r.calls.say(r.game.spaceName, 'after-restart', 'the bot can talk again after the worker came back');
        await waitFor('bot audio again', () => again.loudFrames >= 20);
        expect(back.laneCount()).toBe(1);
    });
});

describe('the newest path wins, whichever kind it is', () => {
    it('refuses a room older than a connection it would replace, and a connection older than the room', async () => {
        const r = await rig();
        const link = r.link();
        const sessionId = 'epochs';
        const errors = () => r.fromWorker.filter((m) => m.type === 'error' && m.code === 'stale_epoch').length;
        link.send({ type: 'session.open', sessionId, bubbleId: 'b', botId: 'bot1' });
        link.send({ type: 'lane.open', sessionId, participantId: 'alice', epoch: 5 });
        await waitFor('the lane', () => r.worker.laneCount() === 1);

        // A room numbered before the lane is stale: the lane stays
        link.send({ type: 'room.join', sessionId, epoch: 3, serverUrl: 'ws://127.0.0.1:1', token: 'jwt' });
        await waitFor('the stale room to be refused', () => errors() === 1);
        expect(r.worker.laneCount()).toBe(1);

        // A newer room replaces the lane at once, even before it has connected (here it never will: nothing listens there)
        link.send({ type: 'room.join', sessionId, epoch: 6, serverUrl: 'ws://127.0.0.1:1', token: 'jwt' });
        await waitFor('the lane to be replaced', () => r.fromWorker.some((m) => m.type === 'participant.leave' && m.reason === 'superseded'));
        await waitFor('the room to fail', () => r.fromWorker.some((m) => m.type === 'room.state' && m.epoch === 6 && m.state === 'failed'), 20000);

        // A connection numbered before the room is stale, a newer one is taken
        link.send({ type: 'lane.open', sessionId, participantId: 'alice', epoch: 6 });
        await waitFor('the old connection to be refused', () => errors() === 2);
        expect(r.worker.laneCount()).toBe(0);
        link.send({ type: 'lane.open', sessionId, participantId: 'alice', epoch: 7 });
        await waitFor('the newer connection', () => r.worker.laneCount() === 1);
        expect(r.violations).toEqual([]);
    }, 30000);
});

describe('the bridge', () => {
    it('refuses a bot server without the secret, and accepts it with the secret', async () => {
        const r = await rig({ secret: 's3cret' });
        const without = new WebSocket(`ws://127.0.0.1:${r.workerPort}/bridge?botId=intruder`);
        const refused = await new Promise<boolean>((resolve) => {
            without.on('open', () => resolve(false));
            without.on('error', () => resolve(true));
        });
        expect(refused).toBe(true);
        expect(r.worker.counters.get('bridge_unauthorized')).toBe(1);
        expect(r.link().isUp()).toBe(true);
    });

    it('survives request paths that are not valid URLs, on plain requests and on upgrades', async () => {
        const r = await rig();
        const raw = (request: string) =>
            new Promise<string>((resolve) => {
                const socket = net.connect(r.workerPort, '127.0.0.1', () => socket.write(request));
                let data = '';
                socket.on('data', (d) => (data += d));
                socket.on('close', () => resolve(data));
                socket.on('error', () => resolve(data));
                setTimeout(() => socket.destroy(), 1500);
            });
        for (const path of ['//', '//%', '//bridge?botId=x', '/%zz']) {
            const plain = await raw(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
            expect(plain).toMatch(/^HTTP\/1\.1 (400|404)/);
            const upgrade = await raw(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
            expect(upgrade).toMatch(/^HTTP\/1\.1 400/);
        }
        // Still serving, and the bot's own connection is untouched
        const health = await fetch(`http://127.0.0.1:${r.workerPort}/health`);
        expect(health.status).toBe(200);
        expect(r.link().isUp()).toBe(true);
        expect(r.worker.counters.get('http_bad_url')).toBeGreaterThanOrEqual(1);
    });

    it('answers a message that is not in the contract with an error and does nothing else', async () => {
        const r = await rig();
        r.calls.say(r.game.spaceName, 'x', 'no bubble yet');
        const sessionId = 'bot1.9';
        r.link().send({ type: 'lane.open', sessionId, participantId: 'alice', epoch: 1 });
        r.link().send({ type: 'lane.open', sessionId, participantId: 'alice', epoch: 0 } as never);
        r.link().send({ type: 'lane.signal', sessionId, participantId: 'alice', epoch: 1, signal: { type: 'offer', sdp: '' } } as never);
        await waitFor('the worker to answer', () => r.fromWorker.filter((m) => m.type === 'error').length >= 3);
        const codes = r.fromWorker.filter((m) => m.type === 'error').map((m) => (m as { code: string }).code);
        expect(codes).toContain('no_session');
        expect(codes).toContain('invalid_message');
        expect(r.worker.laneCount()).toBe(0);
    });

    it('turns away a connection over the limit, and the person is told to disconnect', async () => {
        const r = await rig({ maxLanes: 1 });
        const alice = human('alice');
        const bob = human('bob');
        await connectBot(r, alice);
        await waitFor('the first connection', () => joined(r, 'alice'));
        await connectBot(r, bob);
        await waitFor('the second one to be refused', () => r.game.disconnects.includes('bob'));
        expect(r.worker.laneCount()).toBe(1);
        expect(r.worker.counters.get('lanes_refused')).toBe(1);
        expect(r.violations).toEqual([]);
        // What the load watch reads (#1751): live and peak connections against the cap, and how hard the worker works
        const stats = r.worker.stats();
        expect(stats).toMatchObject({ connections: 1, sessions: 1, lanes: 1, maxLanes: 1, peakLanes: 1, counters: expect.objectContaining({ lanes_refused: 1 }) });
        expect(typeof stats.cpuPercent).toBe('number');
        expect(stats.cpuPercent as number).toBeGreaterThanOrEqual(0);
        expect(stats.memoryMb as number).toBeGreaterThan(0);
        // The peak stays after the connection is gone
        r.calls.handlePrivateEvent(privateEvent(r.game, 'alice', { $case: 'webRtcDisconnectMessage', webRtcDisconnectMessage: { userId: 'alice' } }));
        await waitFor('the connection to close', () => r.worker.laneCount() === 0);
        expect(r.worker.stats()).toMatchObject({ lanes: 0, peakLanes: 1 });
    });

    it('gives the same CPU figure to every reader, measured on its own clock (#1751)', async () => {
        const r = await rig();
        // Busy for a moment, then one sample closes
        const until = performance.now() + 50;
        while (performance.now() < until) Math.sqrt(Math.random());
        r.worker.sampleCpu();
        const first = r.worker.stats().cpuPercent as number;
        const second = r.worker.stats().cpuPercent as number;
        expect(first).toBeGreaterThan(0);
        expect(second).toBe(first);
        expect(r.worker.cpuPercent()).toBe(first);
    });
});
