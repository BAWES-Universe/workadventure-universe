/**
 * A visiting Brick by talking (game #2406): sent home, asked to come along, or asked from its owner's chat to take them
 * somewhere; and what it answers when someone else asks it for the way. It guides only its owner.
 */
import type { BotClient } from '../client/BotClient';
import type { GuideTarget } from '../behaviors/GuideTrip';
import type { MapDataService } from '../server/MapDataService';
import { backWhen } from '../server/BrickLeftWords';
import type { BrickPort } from '../server/BrickGuides';
import type { ConversationMemory } from '../memory/ConversationMemory';
import type { PositionInterface } from '../../play/src/front/Connection/ConnexionModels';

export const GO_HOME_TOOL = 'go_home';
export const COME_ALONG_TOOL = 'come_along';
export const TAKE_ME_TO_TOOL = 'take_me_to';
export const VISIT_TOOLS = [GO_HOME_TOOL, COME_ALONG_TOOL, TAKE_ME_TO_TOOL];

export const isVisitTool = (name: string): boolean => VISIT_TOOLS.includes(name);

type Memory = ReturnType<ConversationMemory['getMemory']>;

const isArabic = (text: string | undefined): boolean => /(?=\p{L})\p{Script=Arabic}/u.test(text ?? '');

const TARGET_PARAMETERS = {
    type: 'object',
    properties: {
        targetType: { type: 'string', enum: ['person', 'area'], description: 'Whether the place is a person or an area' },
        targetName: { type: 'string', description: 'The name of the person or area' },
    },
    required: ['targetType', 'targetName'],
};

const define = (name: string, description: string, parameters: object = { type: 'object', properties: {} }) => ({ type: 'function', function: { name, description, parameters } });

/**
 * The visit tools this reply may use: only where they can work. `dm` is the owner's own chat with their Brick; nearby,
 * only a visiting Brick can be sent home.
 */
export function visitTools(where: { botId: string; botClient?: BotClient; ownerDm: boolean; ownerUuid: string | undefined; port: BrickPort }) {
    const goHome = define(
        GO_HOME_TOOL,
        'Leave this room and go home. Call it only when the person asks you to leave, go home or end your visit. Whether they may ask is checked for you.'
    );
    if (where.botClient) return where.botClient.getBehavior()?.visitingOwner() ? [goHome] : [];
    if (!where.ownerDm) return [];
    const visit = where.port.visitOf(where.botId);
    const takeMe = define(TAKE_ME_TO_TOOL, 'Walk the person to a place or to someone in the room you are visiting with them. Call it when they ask you to take them somewhere.', TARGET_PARAMETERS);
    if (!visit) return [define(COME_ALONG_TOOL, 'Come to the room the person is in now and walk with them. Call it when they ask you to come.'), takeMe];
    return visit.ownerUuid === where.ownerUuid ? [goHome, takeMe] : [takeMe];
}

export const visitToolsNote = (names: string[]): string =>
    names.length === 0 ? '' : `You can do these by talking, with your tools: ${names.join(', ')}. Call the tool before you say it is done, and say only what its result says.`;

/** The place or person a trip is to, as this bot sees the room now. */
export async function resolveGuideTarget(
    client: BotClient,
    mapData: MapDataService | undefined,
    isBot: (userId: number) => boolean,
    targetType: string,
    targetName: string
): Promise<GuideTarget | { error: string }> {
    const wanted = targetName.toLowerCase();
    if (targetType === 'person') {
        const person = client.getAllPeople().find((p) => !isBot(p.userId) && p.name?.toLowerCase().includes(wanted));
        if (!person) return { error: `Could not find person named "${targetName}"` };
        return { type: 'person', name: person.name, position: { x: person.position.x, y: person.position.y }, userId: person.userId };
    }
    if (targetType !== 'area') return { error: `Invalid targetType: ${targetType}. Must be 'person' or 'area'` };
    if (!mapData) return { error: 'Map data service not available' };
    const area = (await mapData.getAreas(client.getRoomUrl())).find((a) => a.name?.toLowerCase().includes(wanted));
    if (!area) return { error: `Could not find area named "${targetName}"` };
    // An area's x and y are its top-left corner: the trip goes to its middle
    return { type: 'area', name: area.name, position: { x: area.x + area.width / 2, y: area.y + area.height / 2 } };
}

/** Which way a place is, in words (y grows downwards on a map). */
export function whereFrom(from: PositionInterface, to: PositionInterface): string {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const vertical = Math.abs(dy) * 2 > Math.abs(dx) ? (dy < 0 ? 'up' : 'down') : '';
    const sideways = Math.abs(dx) * 2 > Math.abs(dy) ? (dx < 0 ? 'to the left' : 'to the right') : '';
    return [vertical, sideways].filter(Boolean).join(' and ') || 'right here';
}

/**
 * Someone who is not its owner asks a visiting Brick for the way: it stays, and offers the room's own Brick if one can
 * take them. Undefined: this Brick may walk them itself.
 */
export async function staysWithOwner(ask: {
    client: BotClient;
    port: BrickPort | undefined;
    playerId: number;
    position: PositionInterface;
    spaceName: string | undefined;
    target: GuideTarget;
    message: string | undefined;
}): Promise<{ success: false; stays: true; message: string } | undefined> {
    const owner = ask.client.getBehavior()?.visitingOwner();
    const uuid = ask.client.personUuid(ask.playerId);
    if (!owner || uuid === owner.uuid) return undefined;
    const name = owner.name || 'your owner';
    const stays = (rest: string) => ({ success: false as const, stays: true as const, message: `You stay with ${name}, so you cannot walk this person anywhere. ${rest} Answer in one or two short sentences, in their language.` });
    // Who Orbit is asked about for the other Brick: the same as for a message they say to it
    const person = ask.client.getBehavior()!.getPersonForAccess(ask.playerId);
    const seeker = { userId: ask.playerId, uuid, position: ask.position, person };
    const guide = await ask.port?.findRoomGuide(ask.client, seeker, ask.target);
    if (!ask.port || !guide) {
        return stays(`Nobody here can take them right now. Say you cannot walk them, and that ${ask.target.name} is ${whereFrom(ask.position, ask.target.position)} from here. Offer no one else.`);
    }
    if (guide.kind === 'busy') return stays(`${guide.name} looks after this room and can take them once free. Say that, and do not say when.`);
    if (ask.spaceName) {
        const offerId = ask.port.offerGuide(ask.client, seeker, guide, ask.target, isArabic(ask.message));
        ask.client.queueGuideOffer(ask.spaceName, ask.playerId, { offerId, guideUserId: guide.userId, guideName: guide.name });
    }
    return stays(`${guide.name} looks after this room and can take them now. Say that; a button under your words lets them go with ${guide.name}. Nobody has set off yet.`);
}

export interface VisitToolContext {
    botId: string;
    playerId: number;
    /** Set in nearby chat; absent in a direct message. */
    client?: BotClient;
    port: BrickPort;
    memory: Memory | undefined;
    /** The Brick's home room, for a direct message with no visit on the map. */
    homeRoomUrl?: string;
    mapData: MapDataService | undefined;
    isBot: (userId: number) => boolean;
    message: string | undefined;
}

export interface VisitToolResult {
    success: boolean;
    message: string;
}

const no = (message: string): VisitToolResult => ({ success: false, message });
const yes = (message: string): VisitToolResult => ({ success: true, message });

export async function runVisitTool(name: string, args: Record<string, unknown>, context: VisitToolContext): Promise<VisitToolResult> {
    const { botId, playerId, client, port, memory } = context;
    const visit = port.visitOf(botId);
    if (name === GO_HOME_TOOL) {
        const askerUuid = client ? client.personUuid(playerId) : memory?.userUuid;
        const roomUrl = client?.getRoomUrl() ?? visit?.roomUrl;
        if (!askerUuid || !roomUrl) return no('You are not visiting anywhere right now. Say so.');
        const answer = await port.leave(botId, askerUuid, roomUrl, client ? playerId : undefined);
        if (!answer.left) {
            return no(
                'reason' in answer && answer.reason === 'not_allowed'
                    ? 'Only your owner or a host of this room can ask you to leave. Say so in one short sentence, and stay.'
                    : 'You are not visiting anywhere right now. Say so.'
            );
        }
        if (!client && memory) memory.pendingVisit = { did: 'left', brickId: botId, place: answer.place };
        // In hours, not a clock time: the host asking may be on another clock than its owner
        const wait = answer.backAt ? ` You cannot come back to this place ${backWhen('en', answer.backAt, null)}. Say that too.` : '';
        return yes(
            answer.by === 'owner'
                ? 'You are going home now. Reply with these words, in their language: "Heading home. Say my name in any room and I\'ll come back."'
                : `You are leaving this room now. Reply with one short line like "Heading home.", in their language.${wait}`
        );
    }
    // The two below are only for the owner, in their own chat with the Brick
    if (client || !memory?.userUuid) return no('That only works in your own chat with them.');
    if (name === COME_ALONG_TOOL) {
        if (visit) return no(visit.ownerUuid === memory.userUuid ? 'You are already visiting with them. Say so.' : 'You cannot come right now. Say so.');
        memory.pendingVisit = { did: 'come', brickId: botId };
        const wait = port.waitOf(botId);
        // Where they are is not known here: if that is the place, the line under the reply says why it did not come
        const held = wait
            ? ` A host asked you to leave ${wait.place}: you cannot go back there until ${backWhen('en', wait.backAt, wait.timeZone)} (their clock). If that is where they are, say when you can come instead.`
            : '';
        return yes(`You are being brought to them now. Say in one short line that you are on your way. You have not arrived: do not say you are there.${held}`);
    }
    const owner = visit?.ownerUuid === memory.userUuid ? visit.client.getAllPeople().find((p) => visit.client.personUuid(p.userId) === memory.userUuid) : undefined;
    if (!visit || !owner) return no('You are not with them in a room right now, so you cannot walk them anywhere. Say so, and offer to come.');
    const { targetType, targetName } = args;
    if (typeof targetType !== 'string' || typeof targetName !== 'string' || !targetName) return no('Ask them where they want to go.');
    const target = await resolveGuideTarget(visit.client, context.mapData, context.isBot, targetType, targetName);
    if ('error' in target) return no(`${target.error}. Say so simply.`);
    try {
        await visit.client.leadPersonToTarget({ userId: owner.userId, arabic: isArabic(context.message), at: owner.position }, target);
    } catch (error) {
        console.warn('[VisitTools] Could not set off:', error instanceof Error ? error.message : error);
        return no('You could not set off. Say so simply.');
    }
    return yes(`You set off to ${target.name} with them, on the map. You have not arrived: say in one short line that they should follow you.`);
}
