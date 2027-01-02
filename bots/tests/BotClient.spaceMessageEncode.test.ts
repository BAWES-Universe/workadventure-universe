import { describe, expect, it, vi } from 'vitest';
import { ClientToServerMessage } from '@workadventure/messages';

/**
 * What the bot says in nearby chat is encoded before it is sent: every message it builds must encode, or the bot
 * drops it without a word (a list field left out makes the encoder throw).
 */
describe('a nearby chat message the bot sends', () => {
    it('encodes, as text, as a file and as a gallery', async () => {
        const { BotClient } = await import('../client/BotClient');
        const client = Object.create(BotClient.prototype) as InstanceType<typeof BotClient>;
        const send = vi.fn();
        Object.assign(client, { behavior: {}, config: { botId: 'bot-1', name: 'Guide' }, spaces: new Map([['space-1', 7]]), send });

        client.sendChatMessage('space-1', 'hello');
        client.sendMediaMessage('space-1', 'https://cdn.example.com/a.mp3', 'audio', 'audio/mpeg');
        client.sendMediaGallery('space-1', ['https://cdn.example.com/1.png', 'https://cdn.example.com/2.png'], 'two');

        expect(send).toHaveBeenCalledTimes(3);
        for (const [message] of send.mock.calls) {
            expect(() => ClientToServerMessage.encode(message).finish()).not.toThrow();
        }
    });
});

/** No part of a key, token or login code is said on the map either (mock "tell once" 6 Dec, frame 1). */
describe('what the bot says on the map', () => {
    const made = async () => {
        const { BotClient } = await import('../client/BotClient');
        const client = Object.create(BotClient.prototype) as InstanceType<typeof BotClient>;
        const send = vi.fn();
        Object.assign(client, { behavior: {}, config: { botId: 'bot-1', name: 'Guide' }, spaces: new Map([['space-1', 7]]), send, readerOf: () => undefined, readers: { complete: vi.fn() } });
        const said = () => send.mock.calls.map(([message]) => message.message.publicEvent.spaceEvent.event.spaceStreamMessage as { token: string; finalContent?: string; isFinal: boolean });
        return { client, send, said };
    };

    it('a chat message is cleaned', async () => {
        const { client, send } = await made();
        client.sendChatMessage('space-1', 'Your key re_XWcA8Yvo1234 is off');
        const text = JSON.stringify(send.mock.calls[0][0]);
        expect(text).toContain('[hidden]');
        expect(text).not.toContain('XWcA8Yvo');
    });

    it('a key that arrives in two pieces is never shown in the first, and the final text is cleaned', async () => {
        const { client, said } = await made();
        for (const piece of ['The key re_XW', 'cA8Yvo1234 was ', 'revoked. Login code is ', '482913 now']) client.sendStreamMessage('space-1', 'r1', piece, false);
        client.sendStreamMessage('space-1', 'r1', '', true, 'The key re_XWcA8Yvo1234 was revoked. Login code is 482913 now');
        const all = said();
        expect(JSON.stringify(all)).not.toMatch(/XWcA8Yvo|482913|re_XW/);
        // What could still be a secret waits (after "key" and "code" for a stretch), so only the plain start was streamed; the final text, which replaces it, is whole
        const streamed = all.filter((one) => !one.isFinal).map((one) => one.token).join('');
        expect(streamed).toBe('The ');
        expect(all.at(-1)!.finalContent).toBe('The key [hidden] was revoked. Login code is [hidden] now');
    });

    it('a stopped reply keeps only the words already shown, never what was still held back', async () => {
        const { client, said } = await made();
        // Stopped before the quote that ends the password: read whole, the half of it does not look like one yet
        for (const piece of ['Here you go. ', 'The password is "Tiger-lily ', 'ninety ']) client.sendStreamMessage('space-1', 'r1', piece, false);
        const shown = said().map((one) => one.token).join('');
        expect(shown).not.toMatch(/Tiger|ninety/);
        const kept = client.sendStreamMessage('space-1', 'r1', '', true, undefined, false, undefined, false, undefined, undefined, true);
        expect(said().at(-1)!.finalContent).toBe(shown);
        expect(kept).toBe(shown);
        expect(JSON.stringify(said())).not.toMatch(/Tiger|ninety/);
    });

    it('a reply for one person is cleaned, and a card is left as it is', async () => {
        const { client } = await made();
        const sendPrivateEvent = vi.fn(() => true);
        Object.assign(client, { spaceUserIdOf: () => 'user-7', sendPrivateEvent });
        client.sendAskEvent('space-1', 7, { kind: 'reply', id: 'p1', revision: 0, body: 'Your key re_XWcA8Yvo1234 is off' });
        client.sendAskEvent('space-1', 7, { kind: 'card', id: 'c1', revision: 0, body: '{"card":"re_XWcA8Yvo1234"}' });
        const bodies = sendPrivateEvent.mock.calls.map((call: any[]) => call[2].botAsk.body);
        expect(bodies).toEqual(['Your key [hidden] is off', '{"card":"re_XWcA8Yvo1234"}']);
    });

    it('a reply still being written keeps its filter when others pile up; one let go of says no more until it ends', async () => {
        const { client, said } = await made();
        // The first reply is long-running and keeps writing between the others, so it is never the one used longest ago
        client.sendStreamMessage('space-1', 'live', 'token: ', false);
        for (let i = 0; i < 200; i++) {
            client.sendStreamMessage('space-1', `cut-off-${i}`, 'some words ', false);
            if (i % 10 === 0) client.sendStreamMessage('space-1', 'live', 'plain ', false);
        }
        expect((client as any).streamHiders.has('space-1:live')).toBe(true);
        client.sendStreamMessage('space-1', 'live', 'abcdef123456 ', false);
        expect(JSON.stringify(said())).not.toContain('abcdef123456');
        // A reply whose filter was let go of (the first cut-off one) says nothing more, instead of being read afresh with nothing before it
        const before = said().length;
        client.sendStreamMessage('space-1', 'cut-off-0', 'token: ', false);
        client.sendStreamMessage('space-1', 'cut-off-0', 'abcdef123456 ', false);
        expect(said().length).toBe(before);
        // At its end it is closed, and its final text is cleaned whole
        client.sendStreamMessage('space-1', 'cut-off-0', '', true, 'token: abcdef123456 ok');
        const last = said().at(-1)!;
        expect(last.isFinal).toBe(true);
        expect(last.finalContent).toBe('token: [hidden] ok');
    });

    it('a question card sent for one person has its title and choices cleaned, and an approval card is left as it is', async () => {
        const { client } = await made();
        const sendPrivateEvent = vi.fn(() => true);
        Object.assign(client, { spaceUserIdOf: () => 'user-7', sendPrivateEvent });
        const question = { v: 1, kind: 'question', id: 'q1', revision: 0, title: 'Use key re_XWcA8Yvo1234?', choices: [{ id: 'c1', label: 'Key re_XWcA8Yvo1234', line: 'login code is 482913' }] };
        const approval = { v: 1, kind: 'approval', id: 'a1', revision: 0, title: 'Send re_XWcA8Yvo1234' };
        client.sendAskEvent('space-1', 7, { kind: 'card', id: 'q1', revision: 0, body: JSON.stringify(question) });
        client.sendAskEvent('space-1', 7, { kind: 'card', id: 'a1', revision: 0, body: JSON.stringify(approval) });
        const bodies = sendPrivateEvent.mock.calls.map((call: any[]) => call[2].botAsk.body as string);
        expect(bodies[0]).not.toMatch(/XWcA8Yvo|482913/);
        expect(JSON.parse(bodies[0]).choices[0].label).toBe('Key [hidden]');
        expect(bodies[1]).toBe(JSON.stringify(approval));
    });

    it('replies that never end do not pile up', async () => {
        const { client } = await made();
        for (let i = 0; i < 300; i++) client.sendStreamMessage('space-1', `cut-off-${i}`, 'some words ', false);
        expect((client as any).streamHiders.size).toBeLessThanOrEqual(64);
        // The newest is still being read
        client.sendStreamMessage('space-1', 'cut-off-299', 'and a key re_XWcA8Yvo1234 ', false);
        client.sendStreamMessage('space-1', 'cut-off-299', '', true);
        expect((client as any).streamHiders.has('space-1:cut-off-299')).toBe(false);
    });
});
