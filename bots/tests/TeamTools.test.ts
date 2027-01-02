/**
 * Sharing a Brick by asking: what goes on the card (only people the person could pick, only what their part lets them
 * change, every row shown), and that the tap says done only what Orbit says was done.
 */
import { describe, expect, it, vi } from 'vitest';
import { runTeamChange, runTeamTool, meant, TEAM_CHANGE_ASK_TOOL, TEAM_READ_TOOL, type TeamToolContext } from '../ai/TeamTools';
import { TEAM_CHANGE_TOOL, TEAM_SERVER, teamArgsOf, teamCardWords, type TeamChangeArgs, instructionsSeen } from '../mcp/TeamCard';
import { cardWords } from '../mcp/ApprovalCard';
import { teamRule } from '../ai/systemPrompt';

const SOCIAL = 'brick-social';
const member = (name: string, over: Record<string, unknown> = {}) => ({ uuid: `u-${name.toLowerCase().replace(/ /g, '-')}`, name, part: 'uses', holder: false, you: false, invited: false, askedToHold: false, ...over });
const person = (name: string, over: Record<string, unknown> = {}) => ({ uuid: `u-${name.toLowerCase().replace(/ /g, '-')}`, name, friend: true, universe: null, ...over });

/** Orbit, as far as these tools ask it. */
function orbit(you: 'holder' | 'runs' | 'uses', people: unknown[], addable: ReturnType<typeof person>[] = [], myKey: unknown = null) {
    return {
        readTeam: vi.fn(async (_bot: string, _user: string, ask: { brickId?: string | null; find?: string } = {}) => ({
            bricks: [{ id: SOCIAL, name: 'Social Brick', you }],
            ...(ask.brickId ? { brick: { id: SOCIAL, name: 'Social Brick', you, description: 'Plans posts', chatInstructions: 'Post at 4 PM.', characterTextureId: 'brick-orange', people, teams: [], ...(myKey ? { myKey: myKey as never } : {}) } } : {}),
            ...(ask.find !== undefined ? { found: { people: addable.filter((one) => one.name.toLowerCase().includes(ask.find!.toLowerCase())), universes: [{ universeId: 'uni', name: 'Sunset Studio' }] } } : {}),
        })),
    };
}

async function propose(you: 'holder' | 'runs' | 'uses', args: Record<string, unknown>, people: unknown[], addable: ReturnType<typeof person>[] = [], myKey: unknown = null) {
    let shown: TeamChangeArgs | undefined;
    const context: TeamToolContext = {
        admin: orbit(you, people, addable, myKey),
        botId: SOCIAL,
        userId: 'u-adam',
        propose: async (_tool, value) => {
            shown = value;
            return { waiting: true };
        },
    };
    const answer = await runTeamTool(TEAM_CHANGE_ASK_TOOL, args, context);
    return { answer, shown };
}

const team = [member('Adam', { holder: true, you: true, part: 'runs' }), member('Sara', { part: 'runs' }), member('Omar')];

describe('who a name means', () => {
    it('takes the exact name first, then a whole word of it, never a piece of one', () => {
        const among = [{ name: 'Sam' }, { name: 'Sam Lee' }, { name: 'Samira' }];
        expect(meant('sam', among)).toEqual([{ name: 'Sam' }]);
        expect(meant('Lee', among)).toEqual([{ name: 'Sam Lee' }]);
        expect(meant('ami', among)).toEqual([]);
    });
});

describe('asking to change a shared Brick', () => {
    it('puts several changes on one card, with what each was', async () => {
        const { shown } = await propose('holder', { change_part: [{ name: 'Omar', part: 'runs' }], instructions: 'Post at 6 PM.' }, team);
        const words = teamCardWords(TEAM_CHANGE_TOOL, { ...shown })!;
        expect(words.title).toBe('Make these two changes to Social Brick?');
        expect(words.buttons).toEqual({ approve: 'Yes, change it', decline: 'Not now' });
        expect(words.lines).toEqual([
            { label: 'Instructions now', text: '"Post at 4 PM."' },
            { label: 'New instructions', text: '"Post at 6 PM."' },
            { label: 'Omar', text: 'Runs it, used it before' },
            { label: 'Running it', text: 'Omar can then change the Brick, and add and remove people' },
        ]);
    });

    it('adds only someone the person could pick, and asks which when two have the name', async () => {
        const two = [person('Lina'), person('Lina', { uuid: 'u-lina-2', friend: false, universe: 'Sunset Studio' })];
        const both = await propose('holder', { add: [{ name: 'Lina', part: 'uses' }] }, team, two);
        expect(both.shown).toBeUndefined();
        expect(both.answer.error).toContain('Lina (friend), Lina (in Sunset Studio)');
        const one = await propose('holder', { add: [{ name: 'Lina', part: 'uses', which: 'Sunset Studio' }] }, team, two);
        expect(one.shown?.add).toEqual([{ uuid: 'u-lina-2', name: 'Lina', part: 'uses', as: 'in Sunset Studio' }]);
        expect(teamCardWords(TEAM_CHANGE_TOOL, { ...one.shown! })!.lines[0]).toEqual({ label: 'Lina', text: 'Invited to use it (in Sunset Studio)' });
        const nobody = await propose('holder', { add: [{ name: 'Zed', part: 'uses' }] }, team, two);
        expect(nobody.answer.error).toContain('Nobody called "Zed"');
    });

    it('takes "usual" as no key of theirs, whatever their keys are called', async () => {
        const myKey = { chosen: 'k1', options: [{ id: 'k1', name: 'My usual key' }] };
        const { shown } = await propose('uses', { my_key: 'usual' }, team, [], myKey);
        expect(shown?.myKey).toEqual({ id: null, name: '' });
    });

    it('makes a new Brick and invites people on one card', async () => {
        const { shown } = await propose('holder', { new_brick: { name: 'Insta Brick', line: 'Drafts posts', instructions: 'You draft posts.' }, add: [{ name: 'Sara', part: 'runs' }, { name: 'Lina', part: 'uses' }] }, team, [person('Sara'), person('Lina')]);
        const words = teamCardWords(TEAM_CHANGE_TOOL, { ...shown })!;
        expect(words.title).toBe('Make Insta Brick and invite them?');
        expect(words.lines.map((one) => `${one.label}: ${one.text}`)).toEqual([
            'Name: Insta Brick',
            'Job: Drafts posts',
            'Instructions: "You draft posts."',
            'Runs it: You, Sara (friend)',
            'Uses it: Lina (friend)',
            'Running it: Sara can then change the Brick, and add and remove people',
        ]);
    });

    it('gives someone who only uses it nothing but leaving', async () => {
        const mine = [member('Adam', { holder: true, part: 'runs' }), member('Omar', { you: true })];
        for (const args of [{ add: [{ name: 'Lina', part: 'uses' }] }, { remove: ['Adam'] }, { name: 'Mine now' }, { change_part: [{ name: 'Adam', part: 'uses' }] }]) {
            const tried = await propose('uses', args, mine, [person('Lina')]);
            expect(tried.shown).toBeUndefined();
            expect(tried.answer.error).toContain('only use');
        }
        const left = await propose('uses', { leave: true }, mine);
        expect(left.shown?.leave).toEqual({ holder: false });
    });

    it('never takes the holder out, and has a leaving holder say who runs it next', async () => {
        const alone = [member('Adam', { holder: true, you: true, part: 'runs' }), member('Omar')];
        expect((await propose('holder', { leave: true }, alone)).answer.error).toContain('who runs Social Brick after them: Omar');
        // Someone who only uses it is asked first; someone who runs it takes it at once, and is named even when nobody was
        const ask = (await propose('holder', { leave: true, hand_to: 'Omar' }, alone)).shown!;
        expect(ask.leave).toEqual({ holder: true, handTo: { uuid: 'u-omar', name: 'Omar' }, ask: true });
        expect(teamCardWords(TEAM_CHANGE_TOOL, { ...ask })!).toMatchObject({ title: 'Ask Omar to take over Social Brick?', lines: expect.arrayContaining([{ label: 'Omar', text: 'Is asked to take it over. You stay until they say yes' }]) });
        const now = (await propose('holder', { leave: true }, team)).shown!;
        expect(now.leave).toEqual({ holder: true, handTo: { uuid: 'u-sara', name: 'Sara' } });
        expect(teamCardWords(TEAM_CHANGE_TOOL, { ...now })!.lines.map((one) => one.label)).toEqual(['You', 'Sara', 'Your things', 'Also ends']);
        const asRunner = [member('Adam', { holder: true, part: 'runs' }), member('Sara', { you: true, part: 'runs' })];
        expect((await propose('runs', { remove: ['Adam'] }, asRunner)).answer.error).toContain('Only Adam');
    });

    it('says who is in it', async () => {
        const answer = await runTeamTool(TEAM_READ_TOOL, {}, { admin: orbit('holder', team), botId: SOCIAL, userId: 'u-adam', propose: vi.fn() });
        expect(answer).toMatchObject({ brick: 'Social Brick', they: 'run it', instructions: 'Post at 4 PM.', people: [{ name: 'Adam (them)', part: 'holds it' }, { name: 'Sara', part: 'runs it' }, { name: 'Omar', part: 'uses it' }] });
        const used = await runTeamTool(TEAM_READ_TOOL, {}, { admin: orbit('uses', team), botId: SOCIAL, userId: 'u-adam', propose: vi.fn() });
        expect(used).not.toHaveProperty('instructions');
    });

    it('adds the one said, though someone already in it has the very name', async () => {
        const inIt = [...team, member('Lina')];
        const friend = [person('Lina Ahmed')];
        for (const part of ['runs', 'uses'] as const) {
            const { shown } = await propose('holder', { add: [{ name: 'Lina', part, which: 'friend' }] }, inIt, friend);
            expect(shown?.add).toEqual([{ uuid: 'u-lina-ahmed', name: 'Lina Ahmed', part, as: 'friend' }]);
            expect(shown?.parts).toBeUndefined();
        }
        // Nothing said about which: it is the one already in it
        expect((await propose('holder', { add: [{ name: 'Lina', part: 'runs' }] }, inIt, friend)).shown?.parts).toEqual([{ uuid: 'u-lina', name: 'Lina', part: 'runs' }]);
        // Said, and nobody new fits it: still the one in it
        expect((await propose('holder', { add: [{ name: 'Lina', part: 'runs', which: 'friend' }] }, inIt, [])).shown?.parts).toEqual([{ uuid: 'u-lina', name: 'Lina', part: 'runs' }]);
    });

    it('asks which friend is meant rather than change someone already in it', async () => {
        const inIt = [...team, member('Lina')];
        const tried = await propose('holder', { add: [{ name: 'Lina', part: 'runs', which: 'friend' }] }, inIt, [person('Lina Ahmed'), person('Lina Ali')]);
        expect(tried.shown).toBeUndefined();
        expect(tried.answer.error).toContain('More than one person is called "Lina"');
    });

    it('asks for the full name when a universe name fits two', async () => {
        const two = [
            { universeId: 'uni', name: 'Sunset Studio' },
            { universeId: 'city', name: 'Sunset City' },
        ];
        const ask = async (args: Record<string, unknown>) => {
            const propose_ = vi.fn(async () => ({ waiting: true }));
            const admin = orbit('holder', team);
            const readTeam = admin.readTeam;
            admin.readTeam = vi.fn(async (...call: Parameters<typeof readTeam>) => {
                const answer = await readTeam(...call);
                return {
                    ...answer,
                    ...(answer.brick ? { brick: { ...answer.brick, teams: two } } : {}),
                    ...(answer.found ? { found: { ...answer.found, universes: two } } : {}),
                };
            }) as typeof readTeam;
            const answer = await runTeamTool(TEAM_CHANGE_ASK_TOOL, args, { admin, botId: SOCIAL, userId: 'u-adam', propose: propose_ });
            return { answer, proposed: propose_.mock.calls.length };
        };
        for (const args of [{ add_everyone_in: 'Sunset' }, { stop_everyone_in: 'Sunset' }]) {
            const unsure = await ask(args);
            expect(unsure.proposed).toBe(0);
            expect(unsure.answer.error).toContain('Sunset Studio, Sunset City');
        }
        expect((await ask({ stop_everyone_in: 'Sunset City' })).proposed).toBe(1);
        expect((await ask({ add_everyone_in: 'Studio' })).proposed).toBe(1);
    });

    it('asks which one when a full name and a first name both fit', async () => {
        const two = [person('Lina', { friend: false, universe: 'Sunset Studio' }), person('Lina Ahmed')];
        const unsure = await propose('holder', { add: [{ name: 'Lina', part: 'uses' }] }, team, two);
        expect(unsure.shown).toBeUndefined();
        expect(unsure.answer.error).toContain('Lina (in Sunset Studio), Lina Ahmed (friend)');
        expect((await propose('holder', { add: [{ name: 'Lina', part: 'uses', which: 'friend' }] }, team, two)).shown?.add?.[0].name).toBe('Lina Ahmed');
        expect((await propose('holder', { add: [{ name: 'Lina', part: 'uses', which: 'exact' }] }, team, two)).shown?.add?.[0].name).toBe('Lina');
        // Said which, and it is not that one: never the only match anyway
        expect((await propose('holder', { add: [{ name: 'Lina Ahmed', part: 'uses', which: 'Sunset Studio' }] }, team, two)).shown).toBeUndefined();
        const inIt = [...team, member('Lina'), member('Lina Ahmed')];
        expect((await propose('holder', { remove: ['Lina'] }, inIt)).answer.error).toContain('Lina, Lina Ahmed');
    });

    it('shows the instructions being replaced, keeps their lines, and refuses when they are too long to show', async () => {
        const { shown } = await propose('holder', { instructions: 'Post at 4 PM.\nNever on Fridays.' }, team);
        expect(shown?.settings?.instructions).toEqual({ to: 'Post at 4 PM.\nNever on Fridays.', was: 'Post at 4 PM.', seen: instructionsSeen('Post at 4 PM.') });
        const admin = { changeTeam: vi.fn(async () => ({ brickId: SOCIAL, done: [], failed: [{ step: 'settings', code: 'changed' }] })) };
        expect(await runTeamChange(admin, SOCIAL, 'u-adam', shown)).toMatchObject({ error: 'The change to it was not done: it changed since this card was made, so ask again.' });
        expect(admin.changeTeam).toHaveBeenCalledWith(SOCIAL, 'u-adam', { brickId: SOCIAL, settings: { chatInstructions: 'Post at 4 PM.\nNever on Fridays.', instructionsSeen: instructionsSeen('Post at 4 PM.') } });
        const long = orbit('holder', team);
        long.readTeam.mockImplementation(async (_bot, _user, ask = {}) => ({
            bricks: [{ id: SOCIAL, name: 'Social Brick', you: 'holder' }],
            ...(ask.brickId ? { brick: { id: SOCIAL, name: 'Social Brick', you: 'holder', description: '', chatInstructions: 'x'.repeat(1600), characterTextureId: null, people: team, teams: [] } } : {}),
        }));
        const answer = await runTeamTool(TEAM_CHANGE_ASK_TOOL, { instructions: 'Shorter' }, { admin: long, botId: SOCIAL, userId: 'u-adam', propose: vi.fn() });
        expect(answer.error).toContain('too long to show on a card');
    });

    it('answers a hand-over only when one was asked, and lets the holder take the question back', async () => {
        const asked = [member('Sara', { holder: true, part: 'runs' }), member('Adam', { you: true, askedToHold: true })];
        const yes = (await propose('uses', { take_over: true }, asked)).shown!;
        expect(teamCardWords(TEAM_CHANGE_TOOL, { ...yes })!).toMatchObject({ title: 'Take over Social Brick?', buttons: { approve: 'Yes, take it over' } });
        const admin = { changeTeam: vi.fn(async () => ({ brickId: SOCIAL, done: [{ step: 'takeOver' }], failed: [] })) };
        expect(await runTeamChange(admin, SOCIAL, 'u-adam', yes)).toBe('You run Social Brick now.');
        expect(admin.changeTeam).toHaveBeenCalledWith(SOCIAL, 'u-adam', { brickId: SOCIAL, takeOver: true });
        expect((await propose('holder', { take_over: true }, team)).answer.error).toContain('Nobody has asked');
        const waiting = [member('Adam', { holder: true, you: true, part: 'runs' }), member('Omar', { askedToHold: true })];
        expect((await propose('holder', { stay: true }, waiting)).shown?.stay).toEqual({ name: 'Omar' });
        expect((await propose('holder', { stay: true }, team)).answer.error).toContain('Nobody is being asked');
    });
});

describe('which AI key their own chats use', () => {
    const shared = [member('Sara', { holder: true, part: 'runs' }), member('Adam', { you: true })];
    const keys = [{ id: 'k-work', name: 'Work key' }, { id: 'k-home', name: 'Home key' }];

    /** As `orbit`, with the Brick saying which keys they have and which one their chats use. */
    async function ask(args: Record<string, unknown>, myKey: unknown, you: 'holder' | 'uses' = 'uses') {
        let shown: TeamChangeArgs | undefined;
        const admin = orbit(you, shared);
        const readTeam = vi.fn(async (...call: Parameters<typeof admin.readTeam>) => {
            const answer = (await admin.readTeam(...call)) as { brick?: Record<string, unknown> };
            return answer.brick ? { ...answer, brick: { ...answer.brick, myKey } } : answer;
        });
        const context: TeamToolContext = { admin: { readTeam }, botId: SOCIAL, userId: 'u-adam', propose: async (_tool, value) => ((shown = value), { waiting: true }) };
        const answer = await runTeamTool(args.read ? TEAM_READ_TOOL : TEAM_CHANGE_ASK_TOOL, args, context);
        return { answer, shown };
    }

    it('lets someone who only uses it pick a key of theirs, and go back to as usual', async () => {
        const picked = (await ask({ my_key: 'work key' }, { chosen: null, gone: false, options: keys })).shown!;
        expect(picked.myKey).toEqual({ id: 'k-work', name: 'Work key' });
        expect(teamCardWords(TEAM_CHANGE_TOOL, { ...picked })).toMatchObject({
            title: 'Use your key Work key with Social Brick?',
            buttons: { approve: 'Yes, use it' },
            lines: [{ label: 'Your replies use', text: "Your key Work key. Only your chats with Social Brick. If the key stops working, its own setting decides what happens" }],
        });
        const back = (await ask({ my_key: 'usual' }, { chosen: 'k-work', gone: false, options: keys })).shown!;
        expect(back.myKey).toEqual({ id: null, name: '' });
        expect(teamCardWords(TEAM_CHANGE_TOOL, { ...back })!.title).toBe('Stop using your own key with Social Brick?');
    });

    it('asks for nothing that is already so or not theirs, and says why', async () => {
        const none = { chosen: null, gone: false, options: keys };
        expect((await ask({ my_key: 'usual' }, none)).answer.error).toContain('as usual already');
        expect((await ask({ my_key: 'Work key' }, { ...none, chosen: 'k-work' })).answer.error).toContain('use that key already');
        expect((await ask({ my_key: "Sara's key" }, none)).answer.error).toContain('Theirs: Work key, Home key');
        expect((await ask({ my_key: 'Work key' }, { ...none, options: [] })).answer.error).toContain('no AI key of their own yet');
        expect((await ask({ my_key: 'Work key' }, null, 'holder')).answer.error).toContain('its AI key is set on its own page');
        expect((await ask({ my_key: 'Work key', leave: true }, none)).answer.error).toContain('cannot both be done');
        expect((await ask({ my_key: 'Work key', take_over: true }, none)).answer.error).toContain('makes it theirs');
        // A Brick set to a provider of its own takes nobody's key
        expect((await ask({ my_key: 'Work key' }, null)).answer.error).toContain('set to a provider of its own');
        expect((await ask({ my_key: 'Work key', new_brick: { name: 'Insta Brick', line: 'Drafts posts', instructions: 'You draft posts.' } }, none)).shown).toBeUndefined();
    });

    it('says which key their replies use', async () => {
        const read = (await ask({ read: true }, { chosen: 'k-home', gone: false, options: keys })).answer;
        expect(read).toMatchObject({ their_replies_use: 'Home key', their_ai_keys: ['Work key', 'Home key'] });
        expect((await ask({ read: true }, { chosen: 'k-old', gone: true, options: keys })).answer.their_replies_use).toBe('a key of theirs that was removed');
    });

    it('reads it strictly, and sends the tap as the id shown', async () => {
        const args = { brickId: SOCIAL, brick: 'Social Brick', myKey: { id: 'k-work', name: 'Work key' } };
        expect(teamArgsOf(args)).toEqual(args);
        for (const bad of [{ id: 'k-work', name: '' }, { id: '', name: 'Work key' }, { id: 'k-work' }, { id: 'k-work', name: 'Work key', extra: 1 }]) expect(teamArgsOf({ ...args, myKey: bad })).toBeNull();
        expect(teamArgsOf({ ...args, leave: { holder: false } })).toBeNull();
        expect(teamArgsOf({ ...args, takeOver: { take: true, from: 'Sara' } })).toBeNull();
        const admin = { changeTeam: vi.fn(async (_bot: string, _user: string, _body: unknown) => ({ brickId: SOCIAL, done: [{ step: 'myKey' }], failed: [] })) };
        await expect(runTeamChange(admin, SOCIAL, 'u-adam', args)).resolves.toBe('Your chats with Social Brick use your key Work key now.');
        expect(admin.changeTeam.mock.calls[0][2]).toEqual({ brickId: SOCIAL, myKey: { keyId: 'k-work' } });
        admin.changeTeam.mockResolvedValueOnce({ brickId: SOCIAL, done: [], failed: [{ step: 'myKey', code: 'unknown_key' }] as never[] });
        await expect(runTeamChange(admin, SOCIAL, 'u-adam', args)).resolves.toMatchObject({ error: 'Choosing your key was not done: that AI key is not one of yours any more.' });
    });
});

describe('the card and its tap', () => {
    const args: TeamChangeArgs = { brickId: SOCIAL, brick: 'Social Brick', add: [{ uuid: 'u-lina', name: 'Lina', part: 'uses' }], remove: [{ uuid: 'u-omar', name: 'Omar' }] };

    it('reads strictly: anything it was not made of is not shown and not done', async () => {
        expect(teamArgsOf(args)).toEqual(args);
        expect(teamArgsOf({ ...args, extra: 1 })).toBeNull();
        expect(teamArgsOf({ brickId: SOCIAL, brick: 'Social Brick' })).toBeNull();
        // More rows than the game draws: never a card with a row left out
        const many = (from: number, part: 'runs' | 'uses') => Array.from({ length: 12 }, (_, i) => ({ uuid: `u${from + i}`, name: `P${from + i}`, part }));
        expect(teamArgsOf({ brickId: SOCIAL, brick: 'S', add: many(0, 'uses'), parts: many(20, 'uses') })).toBeNull();
        const admin = { changeTeam: vi.fn() };
        expect(await runTeamChange(admin, SOCIAL, 'u-adam', { ...args, extra: 1 })).toMatchObject({ outcome: 'not_sent' });
        expect(admin.changeTeam).not.toHaveBeenCalled();
    });

    it('is worded as its own only when the saved action is ours', () => {
        expect(cardWords(TEAM_CHANGE_TOOL, undefined, { ...args }, undefined, undefined, TEAM_SERVER).title).toBe('Make these two changes to Social Brick?');
        expect(cardWords(TEAM_CHANGE_TOOL, undefined, { ...args }, undefined, undefined, 'someone-elses-server').title).not.toBe('Make these two changes to Social Brick?');
    });

    it('sends exactly what was shown, and says done only what Orbit did', async () => {
        const admin = { changeTeam: vi.fn(async () => ({ brickId: SOCIAL, done: [{ step: 'invite' }], failed: [{ step: 'remove', uuid: 'u-omar', code: 'not_allowed' }] })) };
        const said = await runTeamChange(admin, SOCIAL, 'u-adam', args);
        expect(admin.changeTeam).toHaveBeenCalledWith(SOCIAL, 'u-adam', { brickId: SOCIAL, invite: { people: [{ uuid: 'u-lina', part: 'uses' }] }, remove: ['u-omar'] });
        expect(said).toBe('Invited Lina. They answer on their Bricks page. Removing Omar was not done: only someone who runs it can do that.');
    });

    it('is not sent when Orbit refuses the whole call, and is left unknown when it did not answer', async () => {
        const refused = { changeTeam: vi.fn(async () => Promise.reject(Object.assign(new Error('no'), { response: { status: 404 } }))) };
        expect(await runTeamChange(refused, SOCIAL, 'u-adam', args)).toMatchObject({ outcome: 'not_sent' });
        const silent = { changeTeam: vi.fn(async () => Promise.reject(new Error('timeout'))) };
        await expect(runTeamChange(silent, SOCIAL, 'u-adam', args)).rejects.toThrow('timeout');
    });
});

describe('what a shared Brick is told', () => {
    it('says whose team it is and what this person may do', () => {
        expect(teamRule('Adam', false)).toContain('Adam shared you with them');
        expect(teamRule('Adam', false)).toContain('only someone who runs you');
        expect(teamRule('Adam', true)).toContain('They run you too');
    });

    it('keeps what ordinary writing carries in instructions, and stands for the old ones exactly', async () => {
        // A family emoji (joiners) and a right-to-left mark, as Arabic text pasted from a page has it
        const old = 'Post \u{1F468}\u200d\u{1F469}\u200d\u{1F467} at 4 PM\u200f.\u200b';
        const admin = orbit('holder', team);
        admin.readTeam.mockImplementation(async (_bot, _user, ask = {}) => ({
            bricks: [{ id: SOCIAL, name: 'Social Brick', you: 'holder' as const }],
            ...(ask.brickId ? { brick: { id: SOCIAL, name: 'Social Brick', you: 'holder' as const, description: '', chatInstructions: old, characterTextureId: 'brick-orange', people: team, teams: [] } } : {}),
        }));
        let shown: TeamChangeArgs | undefined;
        await runTeamTool(TEAM_CHANGE_ASK_TOOL, { instructions: `${old}\nNever on Fridays\u202e.` }, { admin, botId: SOCIAL, userId: 'u-adam', propose: async (_tool, value) => ({ waiting: !!(shown = value) }) });
        // The override comes out, the joiners and the mark stay
        expect(shown?.settings?.instructions?.to).toBe('Post \u{1F468}\u200d\u{1F469}\u200d\u{1F467} at 4 PM\u200f. \nNever on Fridays .');
        const changeTeam = vi.fn(async () => ({ brickId: SOCIAL, done: [{ step: 'settings' }], failed: [] }));
        await runTeamChange({ changeTeam }, SOCIAL, 'u-adam', shown);
        expect(changeTeam).toHaveBeenCalledWith(SOCIAL, 'u-adam', expect.objectContaining({ settings: expect.objectContaining({ instructionsSeen: instructionsSeen(old) }) }));
    });

    it('holds a hand-over to what the card said, and never changes that person on the same card', async () => {
        const now = (await propose('holder', { leave: true }, team)).shown!;
        const changeTeam = vi.fn(async () => ({ brickId: SOCIAL, done: [{ step: 'leave' }], failed: [] }));
        await runTeamChange({ changeTeam }, SOCIAL, 'u-adam', now);
        expect(changeTeam).toHaveBeenCalledWith(SOCIAL, 'u-adam', { brickId: SOCIAL, leave: { holder: true, handTo: 'u-sara', ask: false } });
        const both = await propose('holder', { leave: true, hand_to: 'Sara', change_part: [{ name: 'Sara', part: 'uses' }] }, team);
        expect(both.shown).toBeUndefined();
        expect(both.answer.error).toContain('two cards');
        expect((await propose('holder', { leave: true, hand_to: 'Sara', remove: ['Sara'] }, team)).answer.error).toContain('two cards');
        expect((await propose('holder', { leave: true, stop_everyone_in: 'Sunset Studio' }, team)).answer.error).toContain('two cards');
    });
});
