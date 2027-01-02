/**
 * The card for a change to a shared Brick that was asked for in words ("let Omar run this with us"), and what its tap does.
 *
 * It is an ordinary approval card (`ToolApprovals`), like the cards of a file going to the computer: Orbit keeps the saved
 * action with exactly what was shown, one tap wins, and a person who writes something else closes it. The model only
 * proposes (see `ai/TeamTools.ts`); the people on the card were found by the bot server, and Orbit checks the person who
 * tapped on every step, as the People page does.
 */
import { createHash } from 'node:crypto';
import type { AskLine, CardWords } from './ApprovalCard';
import { plain, written, quoted, quotedAsWritten, BRIEF_MAX, CARD_LINE_MAX } from './ComputerFileCard';
import type { ToolServerEntry } from './MCPConnector';
import type { GateDecision } from './ToolGate';

/** The saved action of the card. */
export const TEAM_CHANGE_TOOL = 'change_shared_brick_now';
/** The server it is saved under. It is ours and no App can be it. */
export const TEAM_SERVER = 'universe-brick-team';
export const TEAM_FINGERPRINT = 'universe-brick-team-v1';
const TEAM_POLICY = 1;

/** The saved action of the card that sends words from a person's own chat to the team chat (ai/TeamChatTools.ts). */
export const TEAM_SHARE_TOOL = 'share_with_team_now';
/** The most words one card sends: all of them are shown. */
export const TEAM_SHARE_WORDS_MAX = 1500;

export const isBuiltInTeamAction = (toolName: string, serverId: string | null | undefined): boolean => serverId === TEAM_SERVER && (toolName === TEAM_CHANGE_TOOL || toolName === TEAM_SHARE_TOOL);

export type TeamPart = 'runs' | 'uses';

export const TEAM_LOOKS = ['orange', 'red', 'amber', 'lime', 'green', 'teal', 'sky', 'blue', 'violet', 'pink', 'white', 'charcoal'] as const;
export type TeamLook = (typeof TEAM_LOOKS)[number];

interface Named {
    uuid: string;
    name: string;
}

/** What the person is shown and what the tap does. */
export interface TeamChangeArgs {
    /** The Brick to change; null when `newBrick` is made first. */
    brickId: string | null;
    brick: string;
    newBrick?: { line: string; instructions: string };
    /** `as` says which person of that name this is: "friend", or "in <universe>". */
    add?: (Named & { part: TeamPart; as?: string })[];
    everyone?: { id: string; name: string };
    parts?: (Named & { part: TeamPart })[];
    remove?: Named[];
    stop?: { id: string; name: string };
    /** `handTo` runs it after a holder; `ask`: they only use it now, so they are asked and the holder stays until they say yes. */
    leave?: { holder: boolean; handTo?: Named; ask?: boolean };
    /** Their answer to the holder `from` asking them to take it over. */
    takeOver?: { take: boolean; from: string };
    /** The holder keeps it after asking `name` to take it over. */
    stay?: { name: string };
    /** The AI key of their own their chats with it use; `id` null (and no name) goes back to what they use as usual. */
    myKey?: { id: string | null; name: string };
    settings?: {
        name?: { to: string; was: string };
        line?: { to: string; was: string };
        /** `seen` stands for the old text exactly as it was read (the card's words are cleaned, so they cannot be compared). */
        instructions?: { to: string; was: string; seen: string };
        look?: { to: TeamLook; was: TeamLook | null };
    };
}

/** The longest list of people one card names: every one of them is shown, never cut. */
export const PEOPLE_MAX = 12;
const NAME_MAX = 100;
const LINE_MAX = 300;

type Raw = Record<string, unknown>;
const isRec = (value: unknown): value is Raw => !!value && typeof value === 'object' && !Array.isArray(value);
const only = (row: Raw, keys: string[]) => Object.keys(row).every((key) => keys.includes(key));
const oneLine = (value: unknown, max: number) => plain(value, max);
const isLook = (value: unknown): value is TeamLook => TEAM_LOOKS.includes(value as TeamLook);
const isPart = (value: unknown): value is TeamPart => value === 'runs' || value === 'uses';

const named = (value: unknown, keys: string[] = ['uuid', 'name']): Named | null => {
    if (!isRec(value) || !only(value, keys)) return null;
    const uuid = oneLine(value.uuid, NAME_MAX);
    const name = oneLine(value.name, NAME_MAX);
    return uuid && name ? { uuid, name } : null;
};

const people = <T extends Named>(value: unknown, one: (row: unknown) => T | null): T[] | null | undefined => {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length === 0 || value.length > PEOPLE_MAX) return null;
    const read = value.map(one);
    return read.every((row): row is T => row !== null) ? read : null;
};

const withPart = (value: unknown): (Named & { part: TeamPart; as?: string }) | null => {
    const who = named(value, ['uuid', 'name', 'part', 'as']);
    const part = isRec(value) ? value.part : undefined;
    if (!who || !isPart(part)) return null;
    const as = isRec(value) && value.as !== undefined ? oneLine(value.as, NAME_MAX * 2) : undefined;
    return as === null ? null : { ...who, part, ...(as ? { as } : {}) };
};

const place = (value: unknown): { id: string; name: string } | null | undefined => {
    if (value === undefined) return undefined;
    if (!isRec(value) || !only(value, ['id', 'name'])) return null;
    const id = oneLine(value.id, NAME_MAX);
    const name = oneLine(value.name, NAME_MAX);
    return id && name ? { id, name } : null;
};

const change = (value: unknown, max: number): { to: string; was: string } | null => {
    if (!isRec(value) || !only(value, ['to', 'was'])) return null;
    const to = value.to === '' ? '' : oneLine(value.to, max);
    const was = value.was === '' ? '' : oneLine(value.was, max);
    return to === null || was === null ? null : { to, was };
};

/** A text the card shows whole and the tap saves with its lines: never longer than what the card holds. */
const whole = (value: unknown): string | null => written(typeof value === 'string' ? value.replace(/\r\n?/g, '\n') : value, BRIEF_MAX);

/** Orbit works out the same of what it holds at the tap: line ends and outer space aside, any other change is a change. */
export const instructionsSeen = (text: string): string => createHash('sha256').update(text.replace(/\r\n/g, '\n').trim()).digest('hex');

/** The arguments of a saved action, or null when they are not exactly what this card is made of. Strict: nothing else is read. */
export function teamArgsOf(value: unknown): TeamChangeArgs | null {
    if (!isRec(value) || !only(value, ['brickId', 'brick', 'newBrick', 'add', 'everyone', 'parts', 'remove', 'stop', 'leave', 'takeOver', 'stay', 'settings', 'myKey'])) return null;
    const brick = oneLine(value.brick, NAME_MAX);
    const brickId = value.brickId === null ? null : oneLine(value.brickId, NAME_MAX);
    if (!brick || (value.brickId !== null && !brickId)) return null;
    const args: TeamChangeArgs = { brickId, brick };

    if (value.newBrick !== undefined) {
        const made = value.newBrick;
        if (!isRec(made) || !only(made, ['line', 'instructions'])) return null;
        const line = oneLine(made.line, LINE_MAX);
        const instructions = whole(made.instructions);
        if (!line || !instructions) return null;
        args.newBrick = { line, instructions };
    }
    // One or the other: a change to a Brick there is, or the making of one
    if (!!args.newBrick === !!args.brickId) return null;

    const add = people(value.add, withPart);
    const parts = people(value.parts, withPart);
    const remove = people(value.remove, (row) => named(row));
    const everyone = place(value.everyone);
    const stop = place(value.stop);
    if (add === null || parts === null || remove === null || everyone === null || stop === null) return null;
    Object.assign(args, add ? { add } : {}, parts ? { parts } : {}, remove ? { remove } : {}, everyone ? { everyone } : {}, stop ? { stop } : {});

    if (value.leave !== undefined) {
        const leave = value.leave;
        if (!isRec(leave) || !only(leave, ['holder', 'handTo', 'ask']) || typeof leave.holder !== 'boolean') return null;
        const handTo = leave.handTo === undefined ? undefined : named(leave.handTo);
        if (handTo === null || (leave.ask !== undefined && (leave.ask !== true || !handTo))) return null;
        // A holder's card always says who it goes to
        if (leave.holder && !handTo) return null;
        // Who it goes to is not also given another part or taken out on the same card: what happens would depend on the order
        if (handTo && [...(args.parts ?? []), ...(args.remove ?? [])].some((one) => one.uuid === handTo.uuid)) return null;
        // Nor is sharing with a universe stopped beside leaving: that runs first and can take out the successor, or the leaver
        if (args.stop) return null;
        args.leave = { holder: leave.holder, ...(handTo ? { handTo } : {}), ...(leave.ask ? { ask: true } : {}) };
    }

    if (value.takeOver !== undefined) {
        const row = value.takeOver;
        const from = isRec(row) ? oneLine(row.from, NAME_MAX) : null;
        if (!isRec(row) || !only(row, ['take', 'from']) || typeof row.take !== 'boolean' || !from) return null;
        args.takeOver = { take: row.take, from };
    }
    if (value.stay !== undefined) {
        const row = value.stay;
        const name = isRec(row) ? oneLine(row.name, NAME_MAX) : null;
        if (!isRec(row) || !only(row, ['name']) || !name) return null;
        args.stay = { name };
    }

    if (value.myKey !== undefined) {
        const row = value.myKey;
        if (!isRec(row) || !only(row, ['id', 'name'])) return null;
        const id = row.id === null ? null : oneLine(row.id, NAME_MAX);
        const name = row.id === null && row.name === '' ? '' : oneLine(row.name, NAME_MAX);
        // Which key is theirs to choose on a Brick there is that they stay a teammate in: never beside making, leaving or taking it over
        if (name === null || (row.id !== null && !id) || args.newBrick || args.leave || args.takeOver?.take) return null;
        args.myKey = { id, name };
    }

    if (value.settings !== undefined) {
        const row = value.settings;
        if (!isRec(row) || !only(row, ['name', 'line', 'instructions', 'look'])) return null;
        const settings: NonNullable<TeamChangeArgs['settings']> = {};
        if (row.name !== undefined) {
            const read = change(row.name, NAME_MAX);
            if (!read || !read.to) return null;
            settings.name = read;
        }
        if (row.line !== undefined) {
            const read = change(row.line, LINE_MAX);
            if (!read) return null;
            settings.line = read;
        }
        if (row.instructions !== undefined) {
            const text = row.instructions;
            if (!isRec(text) || !only(text, ['to', 'was', 'seen'])) return null;
            const to = whole(text.to);
            const was = typeof text.was === 'string' && !text.was.trim() ? '' : whole(text.was);
            const seen = typeof text.seen === 'string' && /^[0-9a-f]{64}$/.test(text.seen) ? text.seen : null;
            if (!to || was === null || !seen) return null;
            settings.instructions = { to, was, seen };
        }
        if (row.look !== undefined) {
            const look = row.look;
            if (!isRec(look) || !only(look, ['to', 'was']) || !isLook(look.to) || (look.was !== null && !isLook(look.was))) return null;
            settings.look = { to: look.to, was: look.was as TeamLook | null };
        }
        if (Object.keys(settings).length === 0) return null;
        args.settings = settings;
    }
    if (!args.newBrick && !args.add && !args.parts && !args.remove && !args.everyone && !args.stop && !args.leave && !args.takeOver && !args.stay && !args.settings && !args.myKey) return null;
    // The card holds the words with their quotes marked: a longer text than that would be saved and not all shown
    const shown = [args.newBrick?.instructions, args.settings?.instructions?.to, args.settings?.instructions?.was].filter((text): text is string => !!text);
    if (shown.some((text) => quotedAsWritten(text).length > ROW_MAX)) return null;
    const rows = lines(args);
    // A row the game would cut hides someone or something the tap still does: asked about in parts instead
    if (rows.length > ROWS_MAX || rows.some((row) => row.text.length > ROW_MAX)) return null;
    return args;
}

const line = (label: string, text: string): AskLine => ({ label, text });
/** A row headed by a name: one longer than the game draws as a heading goes into the row's words, whole. */
const headed = (label: string, text: string): AskLine => (label.length > LABEL_MAX ? line('', `${label}: ${text}`) : line(label, text));
const names = (list: Named[]) => list.map((one) => one.name).join(', ');
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const COUNT = ['', 'one', 'two', 'three', 'four', 'five', 'six'];

/** The card's question, and its yes. */
function question(args: TeamChangeArgs): { title: string; approve: string } {
    const { brick } = args;
    if (args.newBrick) {
        const invites = !!args.add || !!args.everyone;
        return { title: invites ? `Make ${brick} and invite them?` : `Make ${brick}?`, approve: 'Yes, make it' };
    }
    const settings = Object.keys(args.settings ?? {}).length;
    const count = (args.add?.length ?? 0) + (args.parts?.length ?? 0) + (args.remove?.length ?? 0) + settings + (args.everyone ? 1 : 0) + (args.stop ? 1 : 0) + (args.leave ? 1 : 0) + (args.takeOver ? 1 : 0) + (args.stay ? 1 : 0) + (args.myKey ? 1 : 0);
    if (count === 1) {
        if (args.myKey) return args.myKey.id ? { title: `Use your key ${args.myKey.name} with ${brick}?`, approve: 'Yes, use it' } : { title: `Stop using your own key with ${brick}?`, approve: 'Yes, stop' };
        if (args.add) return { title: `Invite ${args.add[0].name} to ${brick}?`, approve: 'Yes, invite' };
        if (args.everyone) return { title: `Share ${brick} with everyone in ${args.everyone.name}?`, approve: 'Yes, share it' };
        if (args.parts) return { title: `Change what ${args.parts[0].name} can do with ${brick}?`, approve: 'Yes, change it' };
        if (args.remove) return { title: `Remove ${args.remove[0].name} from ${brick}?`, approve: 'Yes, remove' };
        if (args.stop) return { title: `Stop sharing ${brick} with everyone in ${args.stop.name}?`, approve: 'Yes, stop' };
        if (args.leave?.ask) return { title: `Ask ${args.leave.handTo!.name} to take over ${brick}?`, approve: 'Yes, ask' };
        if (args.leave) return { title: `Leave ${brick}?`, approve: 'Yes, leave' };
        if (args.takeOver) return args.takeOver.take ? { title: `Take over ${brick}?`, approve: 'Yes, take it over' } : { title: `Turn down taking over ${brick}?`, approve: 'Yes, turn it down' };
        if (args.stay) return { title: `Keep ${brick} yourself?`, approve: 'Yes, keep it' };
        return { title: `Change ${brick}?`, approve: 'Yes, change it' };
    }
    if (args.add && count === args.add.length) return { title: `Invite them to ${brick}?`, approve: 'Yes, invite' };
    if (args.remove && count === args.remove.length) return { title: `Remove them from ${brick}?`, approve: 'Yes, remove' };
    return { title: `Make these ${COUNT[count] ?? count} changes to ${brick}?`, approve: 'Yes, change it' };
}

function lines(args: TeamChangeArgs): AskLine[] {
    const out: AskLine[] = [];
    const gains = [...(args.add ?? []), ...(args.parts ?? [])].filter((one) => one.part === 'runs');
    if (args.newBrick) {
        const who = (one: { name: string; as?: string }) => (one.as ? `${one.name} (${one.as})` : one.name);
        const runs = (args.add ?? []).filter((one) => one.part === 'runs');
        const uses = (args.add ?? []).filter((one) => one.part === 'uses');
        out.push(line('Name', args.brick), line('Job', args.newBrick.line), line('Instructions', quotedAsWritten(args.newBrick.instructions)));
        out.push(line('Runs it', ['You', ...runs.map(who)].join(', ')));
        const also = args.everyone ? [`Everyone in ${args.everyone.name}`] : [];
        if (uses.length > 0 || also.length > 0) out.push(line('Uses it', [...uses.map(who), ...also].join(', ')));
    } else {
        const s = args.settings;
        if (s?.name) out.push(line('Name', `${s.name.to}, was ${s.name.was}`));
        if (s?.line) out.push(line('One line', s.line.to ? `${quoted(s.line.to)}${s.line.was ? `, was ${quoted(s.line.was)}` : ''}` : 'Removed'));
        if (s?.instructions?.was) out.push(line('Instructions now', quotedAsWritten(s.instructions.was)));
        if (s?.instructions) out.push(line('New instructions', quotedAsWritten(s.instructions.to)));
        if (s?.look) out.push(line('Look', `${capital(s.look.to)}${s.look.was ? `, was ${s.look.was}` : ''}`));
        for (const one of args.add ?? []) out.push(headed(one.name, `${one.part === 'runs' ? 'Invited to run it' : 'Invited to use it'}${one.as ? ` (${one.as})` : ''}`));
        for (const one of args.parts ?? []) out.push(headed(one.name, one.part === 'runs' ? 'Runs it, used it before' : 'Uses it, ran it before'));
        if (args.everyone) out.push(headed(`Everyone in ${args.everyone.name}`, 'Can join and use it'));
        for (const one of args.remove ?? []) out.push(headed(one.name, 'Removed now. Their own chat stays theirs to read'));
        if (args.stop) out.push(headed(`Everyone in ${args.stop.name}`, 'No longer shared. Those who came in this way lose it now'));
        if (args.leave) {
            const next = args.leave.handTo;
            if (!args.leave.holder) out.push(line('You', 'Leave it. Your own chat stays yours to read'));
            else {
                if (args.leave.ask) out.push(headed(next!.name, 'Is asked to take it over. You stay until they say yes'), line('You then', 'Leave it'));
                else out.push(line('You', 'Leave it'), headed(next!.name, 'Runs it after you'));
                out.push(
                    line('Your things', 'Your Apps, sign-ins and key come off it, and it moves to Universe AI'),
                    line('Also ends', "Your reminders and goals on it are deleted. It leaves any map it's on and comes off Discover")
                );
            }
        }
        if (args.takeOver) out.push(line('You', args.takeOver.take ? `Run it from now. ${args.takeOver.from} leaves it, and it moves to Universe AI` : `${args.takeOver.from} keeps it`));
        if (args.stay) out.push(headed(args.stay.name, 'Is no longer asked to take it over'));
        if (args.myKey) {
            out.push(line('Your replies use', args.myKey.id ? `Your key ${args.myKey.name}. Only your chats with ${args.brick}. If the key stops working, its own setting decides what happens` : 'As usual, not your own key'));
        }
    }
    if (gains.length > 0) out.push(line('Running it', `${names(gains)} can then change the Brick, and add and remove people`));
    return out;
}

/** The most rows the game draws: a change with more than this is asked about in parts, so no row is ever left out. */
export const ROWS_MAX = 20;
/** The longest heading and row the game draws (`play/src/front/Chat/Bots/BotAsk.ts`). */
const LABEL_MAX = 80;
const ROW_MAX = 2000;

/** The words of the card (null for any other tool). */
export function teamCardWords(toolName: string, args: Record<string, unknown>): CardWords | null {
    if (toolName === TEAM_SHARE_TOOL) {
        const words = teamShareWords(args);
        const buttons = { approve: 'Send to team', decline: 'Keep it here' };
        if (!words) return { title: 'Send to the team?', lines: [line('', 'It could not be read, so nothing will be sent.')], buttons, unfolded: true };
        return { title: 'Send this to the team?', lines: [line('Only these words are shared', quotedAsWritten(words))], buttons, unfolded: true };
    }
    if (toolName !== TEAM_CHANGE_TOOL) return null;
    const shown = teamArgsOf(args);
    // A call that is not exactly what the card is made of shows nothing of it: the tap would do nothing either
    if (!shown) return { title: 'Change a Brick', lines: [line('', 'It could not be read, so nothing will be done.')], buttons: { approve: 'Yes, change it', decline: 'Not now' }, unfolded: true };
    const { title, approve } = question(shown);
    return { title, lines: lines(shown), buttons: { approve, decline: 'Not now' }, unfolded: true };
}

/** The gate's answer: always ask, under the heading that is never remembered. */
export function teamVerdict(): Extract<GateDecision, { kind: 'ask' }> {
    return { kind: 'ask', heading: 'deletesOrSends', notReviewed: false, policyRevision: TEAM_POLICY, fingerprint: TEAM_FINGERPRINT };
}

/** The words a share card holds, exactly as they are sent; null when they are not what a card is made of. */
export function teamShareWords(args: unknown): string | null {
    const words = typeof args === 'object' && args ? written((args as { words?: unknown }).words, TEAM_SHARE_WORDS_MAX) : null;
    return words && quotedAsWritten(words).length <= CARD_LINE_MAX ? words : null;
}

export function teamEntry(botId: string, toolName?: string): ToolServerEntry {
    return { botId, serverId: TEAM_SERVER, serverUrl: '', authType: 'none', title: toolName === TEAM_SHARE_TOOL ? 'Send to the team chat' : 'Change a shared Brick', fingerprint: TEAM_FINGERPRINT };
}
