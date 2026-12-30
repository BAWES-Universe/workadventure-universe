import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { VoiceWorker } from '../src/server.ts';
import { ConnectorRegistry } from '../src/connectors.ts';
import { type Expression, SAY_EXPRESSION, type WorkerToBot } from '../src/protocol.ts';
import { checkMessage } from '../src/validate.ts';
import { TTS_FRAME_SAMPLES } from '../src/audioFormat.ts';

const say = { type: 'bot.say', sessionId: 'call', segmentId: 's1', text: 'The river is quiet.', committed: true };

describe('one expression per spoken answer', () => {
    it('only admits known optional expressions', () => {
        for (const expression of [undefined, 'expressive', 'restrained', 'natural']) {
            expect(checkMessage('fromBot', { ...say, expression })).toBeNull();
        }
        for (const expression of ['angry', 'imitate', 'sad', '', true, null]) {
            expect(checkMessage('fromBot', { ...say, expression })).not.toBeNull();
        }
    });

    it('negotiates on the real bridge, freezes the first choice and restores the session for the next reply', async () => {
        const heard: (Expression | undefined)[] = [];
        const connectors = new ConnectorRegistry().registerSpeech('standin', {
            async *speak(request) {
                heard.push(request.expression);
                yield new Int16Array(TTS_FRAME_SAMPLES);
            },
        });
        const worker = new VoiceWorker({ host: '127.0.0.1', port: 0, ice: {}, maxLanes: 1, maxSessionsPerConnection: 1, connectors });
        const port = await worker.listen();
        const socket = new WebSocket(`ws://127.0.0.1:${port}/bridge?botId=quartz`);
        try {
            await once(socket, 'open');
            const received: WorkerToBot[] = [];
            socket.on('message', data => received.push(JSON.parse(data.toString())));
            socket.send(JSON.stringify({
                type: 'session.open', sessionId: 'call', bubbleId: 'shore', botId: 'quartz', expression: 'natural',
                speech: { adapter: 'standin', model: 'echo', voiceId: 'quartz' },
            }));
            await expect.poll(() => received.find(m => m.type === 'session.start')?.features).toContain(SAY_EXPRESSION);
            for (const [segmentId, expression] of [
                ['s1:0:2', 'restrained'], ['s1:1:2', 'expressive'],
                ['s2', 'expressive'], ['s3', undefined],
                ['s4:0:2', undefined], ['s4:1:2', 'restrained'],
            ]) socket.send(JSON.stringify({ ...say, segmentId, expression }));
            await expect.poll(() => heard).toEqual(['restrained', 'restrained', 'expressive', 'natural', 'natural', 'natural']);
        } finally {
            socket.terminate();
            await worker.close();
        }
    });
});
