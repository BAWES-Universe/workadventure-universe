/**
 * The Universe guide: a bot reads it to guide someone to a screen, so a name in it that is not on screen sends them looking
 * for a button that is not there.
 */
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';
import { OFFER_APP_TOOL } from '../ai/AppTools';
import {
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
});
