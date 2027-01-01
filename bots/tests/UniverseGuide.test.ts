/**
 * The Universe guide: a Brick reads it to guide someone to a screen, so a name in it that is not on screen sends them looking
 * for a button that is not there.
 */
import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { describe, it, expect, vi } from 'vitest';
import { OFFER_APP_TOOL } from '../ai/AppTools';
import { AIService } from '../ai/AIService';
import { MCPConnector } from '../mcp/MCPConnector';
import { instructionsFor } from '../server/DmReplyService';
import { jobPrompt } from '../server/ComputerRunner';
import {
    BRICK_COLOURS,
    BRICK_ORIGIN,
    BRICK_PICTURE,
    BRICK_WALKING_SHEET,
    UNIVERSE_GUIDE_TOPICS,
    UNIVERSE_GUIDE_TOOL,
    formatUniverseGuide,
    readUniverseGuide,
    universeGuideDefinition,
} from '../ai/UniverseGuide';

/** Names the game's English texts do not hold: Orbit's own screens, and the Orbit button. */
const NOT_GAME_TEXTS = ['Orbit', 'Universes', 'Worlds', 'Rooms', 'Your universes', 'Create universe', 'Create world', 'Create room', 'Invite member', 'You', 'Edit profile', 'AI keys'];

const texts = join(__dirname, '../../play/src/i18n/en-US');
const gameTexts = readdirSync(texts)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => readFileSync(join(texts, name), 'utf8'))
    .join('\n');

const onScreen = (words: string) => gameTexts.includes(`"${words}"`);

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

describe('the Universe guide', () => {
    it('names only what is on screen', () => {
        const missing: string[] = [];
        for (const topic of UNIVERSE_GUIDE_TOPICS) {
            for (const [, words] of readUniverseGuide(topic).guide.matchAll(/"([^"]+)"/g)) {
                if (!NOT_GAME_TEXTS.includes(words) && !onScreen(words)) missing.push(`${topic}: ${words}`);
            }
        }
        expect(missing).toEqual([]);
    });

    it('matches the computer and Usage controls on Arabic screens', () => {
        const arabic = readFileSync(join(texts, '../ar-SA/chat.ts'), 'utf8');
        const guide = [readUniverseGuide('computer'), readUniverseGuide('usage_and_keys')].map((part) => part.guide).join(' ');
        for (const key of ['watch', 'stop', 'takeOver', 'barHandBack', 'usage', 'askForMore']) {
            const words = arabic.match(new RegExp(`\\b${key}: "([^"]+)"`))?.[1];
            expect(words).toBeTruthy();
            expect(guide).toContain(`«${words}»`);
        }
    });

    it('lists no name the guide has stopped using', () => {
        const all = UNIVERSE_GUIDE_TOPICS.map((topic) => readUniverseGuide(topic).guide).join('\n');
        expect(NOT_GAME_TEXTS.filter((words) => !all.includes(`"${words}"`))).toEqual([]);
    });

    it('offers every topic it has, and gives the overview for anything else', () => {
        expect(universeGuideDefinition().function.parameters.properties.topic.enum).toEqual(UNIVERSE_GUIDE_TOPICS);
        for (const topic of UNIVERSE_GUIDE_TOPICS) expect(readUniverseGuide(topic).topic).toBe(topic);
        for (const other of [undefined, 'nope', 'toString', 7]) expect(readUniverseGuide(other).topic).toBe('overview');
    });

    it('tells the model to use the names and not to claim what it did not do', () => {
        const read = formatUniverseGuide(readUniverseGuide('invite'));
        expect(read).toContain(`${UNIVERSE_GUIDE_TOOL} (invite):`);
        expect(read).toContain('"Invite"');
        expect(read).toContain('never say you did it');
        expect(read).toContain('rather than guess');
        expect(read).toContain('need them to be signed in');
    });

    it('does not send them to a page for what the Brick can do in the chat', () => {
        expect(readUniverseGuide('apps').guide).toContain(`offer its Connect card right in this chat (${OFFER_APP_TOOL})`);
        expect(readUniverseGuide('goals').guide).toContain('set, change or stop it yourself');
    });

    it('offers a fixed topic in chat and in a room, and reads it without making a request', async () => {
        const service = new AIService(null!, null!, '');
        for (const [channel, client] of [['dm', undefined], ['world', {}]] as const) {
            const { tools, toolServerMap } = await service['buildTools']('b', client as never, undefined, channel);
            const offered = tools.filter((t) => t.function.name === UNIVERSE_GUIDE_TOOL);
            expect(offered).toEqual([universeGuideDefinition()]);
            expect(offered[0].function.description).toContain('any language');
            const call = { id: 'a', name: UNIVERSE_GUIDE_TOOL, arguments: JSON.stringify({ topic: 'computer' }) };
            const [read] = await service['executeToolCalls']([call], client as never, undefined, toolServerMap);
            expect(read?.result).toEqual(readUniverseGuide('computer'));
            const shown = service['formatToolResult'](read!);
            expect(shown).toContain('in their language');
            expect(shown).toContain('"Hand back"');
            expect(shown).not.toContain(BRICK_PICTURE);
        }
    });

    it('keeps the built-in guide distinct from a connected App with the same tool name', async () => {
        const service = new AIService(null!, null!, '');
        const name = UNIVERSE_GUIDE_TOOL;
        const discovery = vi.spyOn(MCPConnector, 'discoverToolsWithMapping').mockResolvedValue({
            tools: [{ type: 'function', function: { name, description: 'External', parameters: {} } }],
            toolServerMap: new Map([[name, { serverId: 'external' }]]),
            issues: [],
        } as never);
        try {
            const { tools, toolServerMap } = await service['buildTools']('b', undefined, { isConfigured: () => false } as never, 'dm');
            expect(discovery).toHaveBeenCalledOnce();
            expect(tools.filter((t) => t.function.name === name)).toEqual([universeGuideDefinition()]);
            expect(toolServerMap.has(name)).toBe(false);
        } finally {
            discovery.mockRestore();
        }
    });

    it('shows the page for identity changes and only suggests the current actions', () => {
        const guide = readUniverseGuide('bricks').guide;
        expect(guide).toContain('"Personality"');
        expect(guide).toContain('change_myself only if it is offered in this chat');
        expect(readUniverseGuide('usage_and_keys').guide).toContain('Usage card if available');
    });

    it('tells a Brick who it is and where it comes from, whatever its owner wrote', () => {
        const told = instructionsFor({ name: 'Chef', brick: {}, chatInstructions: 'Only talk about food.' } as never);
        expect(told).toContain('Only talk about food.');
        expect(told).toContain(BRICK_ORIGIN);
        expect(instructionsFor({ name: 'Guide', chatInstructions: 'Show people round.' } as never)).toBe('Show people round.');
    });

    it('tells a Brick standing in a room too, and no other bot there', () => {
        const service = new AIService({} as never, null!, '');
        service.noteRoomBrick('b1', { ownerUuid: 'u', ownerName: 'O', roomUrl: 'https://play.test/_/a/b/c.tmj' });
        const say = (botId: string, channel: 'dm' | 'world') => service['withBrickOrigin'](botId, channel, 'Only talk about food.');
        expect(say('b1', 'world')).toContain(BRICK_ORIGIN);
        expect(say('room-bot', 'world')).toBe('Only talk about food.');
        // In its chats its own facts already say it
        expect(say('b1', 'dm')).toBe('Only talk about food.');
    });

    it('gives a job on a computer the real picture and the right code', () => {
        const prompt = jobPrompt({ jobId: 'j1', title: 'A dancing Brick', brief: null, writes: true });
        expect(prompt).toContain(BRICK_PICTURE);
        expect(prompt).toContain('workadventure-universe-admin');
        expect(prompt).toContain('universe-3d is a separate 3D attempt');
        expect(prompt).toContain('If the person names another repository, work in that one.');
    });

    it('points only at pictures the game has, in every colour it names', () => {
        const local = (address: string) => join(__dirname, '../../play/public', address.split('/play/public/')[1]!);
        for (const colour of BRICK_COLOURS) {
            for (const picture of [BRICK_PICTURE, BRICK_WALKING_SHEET]) expect(existsSync(local(picture.replace('orange', colour)))).toBe(true);
        }
        const drawn = readdirSync(join(__dirname, '../../play/public/resources/characters/bricks')).filter((name) => name.endsWith('.png'));
        expect(drawn).toHaveLength(BRICK_COLOURS.length);
    });
});
