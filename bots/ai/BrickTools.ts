/**
 * More Bricks (game #1996): the two tools a person's own Brick has in its owner's direct messages.
 *
 * `make_brick` makes another Brick for the person, right away, when they ask for one ("make me a bot that keeps my mum's
 * recipes"). `suggest_brick` is the gentle offer: when the same kind of job keeps coming back, the Brick may suggest a
 * Brick just for it. Orbit decides whether the suggestion may be shown (once per person and topic, on every device), and
 * the card goes out after the answer is finished, never in the middle of it. Orbit only acts for the owner of the Brick
 * that asks, so neither tool can reach anyone else's Bricks.
 */
import type { AdminApiService } from '../server/AdminApiService';
import { BrickLimitReached } from './BrickLimit';
import { FIRST_MAX, HELLO_MAX, INSTRUCTIONS_MAX, KNOWN_MAX, LINE_MAX, SHOW_MAX, brickBrief, brickHelloFor, type BrickJob } from './NewBrickBrief';
import type { AnswersNote } from './AnswerTools';

export const MAKE_BRICK_TOOL = 'make_brick';
export const SUGGEST_BRICK_TOOL = 'suggest_brick';
export const BRICK_TOOL_NAMES: readonly string[] = [MAKE_BRICK_TOOL, SUGGEST_BRICK_TOOL];

export function isBrickTool(name: string): boolean {
    return BRICK_TOOL_NAMES.includes(name);
}

/** A Brick this turn made: the game shows one line for it, and its chat is one tap away. */
export interface MadeBrickNote {
    kind: 'made';
    id: string;
    name: string;
    line: string | null;
    look: string | null;
    /** False when the person already had it and nothing new was made. */
    made: boolean;
}

/**
 * A suggestion the Brick made this turn. Orbit is asked whether it may be shown only once the answer is ready to go
 * (DmReplyService), so a turn that fails or comes back empty never uses up the topic.
 */
export interface BrickOfferNote {
    kind: 'offer';
    topic: string;
    /** The one sentence on the card ("You cook a lot. Want a Brick just for recipes?"). */
    ask: string;
    name: string;
    /** What the Brick that suggests it wrote about the job; composed with who made it, and when, only when the person taps Make it. */
    job: BrickJob;
    /** Its first words in its empty chat, as the suggesting Brick wrote them (may be empty: the fixed hello is used then). */
    hello: string;
}

/**
 * An App the Brick offered to connect this turn (game #2001, "Connect your calendar?"): the card goes out after the answer,
 * like a Brick's suggestion. See AppTools.ts.
 */
export interface AppOfferNote {
    kind: 'app';
    /** What Orbit keeps "Not now" under, for this person and this App ("app google calendar"). */
    topic: string;
    /** The App on Orbit's list: its key and the name people see. */
    app: string;
    name: string;
    /** Which call connects it: "listed" (Orbit's list, and GitHub) or "readyMade". (`kind` above says this is an App offer.) */
    connectKind: 'listed' | 'readyMade';
    /** "new": nothing is connected yet. "connected": they already connected it, and this Brick may not use it yet. */
    state: 'new' | 'connected';
    /** Their connection when they have one, so the card lets this Brick use it instead of signing in again. */
    connectionId: string | null;
    /** The card's question ("Connect your calendar?"); empty for one they asked for by name ("Connect Notion?"). */
    ask: string;
    /** They asked for it by name: shown whatever they said to an earlier offer, and "Not now" is not remembered. */
    asked: boolean;
    /** The second choice, when the kind of App has others ("Another calendar" / "Outlook, iCloud and more"). */
    other: { label: string; line: string; search: string } | null;
}

/**
 * A note this turn sent to the Universe team (mock "Brick reports inbox"): the game shows "Sent to the Universe team" under the answer,
 * with what was sent and Take it back. See ReportTools.ts.
 */
export interface ReportSentNote {
    kind: 'report';
    /** Orbit's id of the note, and the key anyone in the chat takes it back with (24 hours). */
    id: string;
    key: string;
    /** The bot server's reference for the note (the chat's message and what it is about): the same note in this reply is never sent twice. */
    ref: string;
    /** The note as Orbit kept it: product-only. `noteKind` is Problem, Can't do, Friction or Idea (`kind` above says this is a report). */
    noteKind: 'problem' | 'cant_do' | 'friction' | 'idea';
    area: string;
    /** Built by Orbit from fixed words ("Signed out: Gmail App"), never from the chat. */
    title: string;
    failure: string;
    retried: boolean;
    /** The person's own words, exactly as Orbit cleaned them, waiting for them to press Send; not kept by Orbit until they do. */
    wordsDraft?: string;
    /** When it was sent (ms), so the chat stops offering Take it back after 24 hours. */
    sentAt: number;
}

/**
 * A note to the Universe team that may not have gone: Orbit's answer was lost twice. The game says so under the answer, and never
 * "sent" (mock 2, "If it may not have gone"). No number and no key: nothing is known to be kept.
 */
export interface ReportUnconfirmedNote {
    kind: 'report_unconfirmed';
}

export type BrickNote = MadeBrickNote | BrickOfferNote | AppOfferNote | ReportSentNote | ReportUnconfirmedNote | AnswersNote;

const NAME_MAX = 40;
const ASK_MAX = 160;

type ToolDefinition = { type: 'function'; function: { name: string; description: string; parameters: object } };

const NEW_BRICK_FIELDS = {
    name: { type: 'string', description: 'Its name: two or three plain words that end in "Brick", like "Recipe Brick".' },
    line: { type: 'string', description: 'One short line on what it does for them, starting with a verb: "Keeps your mum\'s recipes".' },
    instructions: {
        type: 'string',
        description:
            'How the new Brick should go about its one job. Written to the new Brick as "you". It starts with no memory of this chat, so what this person already told you goes in "known", not here.',
    },
    hello: {
        type: 'string',
        description:
            `Its first words in its empty chat, as itself, to the person by name: that you made it (say your own name), what it already knows from this chat, the first thing it will do, and then "Tap Start and I'll begin" in their language. Never say it is already working. At most ${HELLO_MAX} characters.`,
    },
    known: {
        type: 'string',
        description: 'Everything this person already told you, or decided, that the new Brick needs, so it never asks for it again. Written to the new Brick as "you". If they told you nothing yet, say "nothing yet".',
    },
    first: { type: 'string', description: 'The first thing it will do when they tap Start, one short line, starting with a verb.' },
    show: { type: 'string', description: 'What it will show them first, and where ("a short list of the recipes it found, in its chat").' },
};

export function brickToolDefinitions(): ToolDefinition[] {
    return [
        {
            type: 'function',
            function: {
                name: MAKE_BRICK_TOOL,
                description:
                    'Make another Brick for this person, right now. Use it when they ask you to make, create or set up a bot, a Brick, a helper or an assistant for something ' +
                    '("make me a bot that keeps my mum\'s recipes"). "Bot" and "Brick" mean the same. Do not ask them to confirm and do not ask for details first: make it from what they said, ' +
                    'they can change it later. Only when they have not said what it is for at all ("make me another Brick"), first ask in one short question what job it should do, then make it from their answer. ' +
                    'If they already have one of that name you get that one back; make a second only when they clearly want a second. ' +
                    'After it, tell them in one or two short sentences that it is ready and that its chat is in Chats.',
                parameters: {
                    type: 'object',
                    properties: {
                        ...NEW_BRICK_FIELDS,
                        second: { type: 'boolean', description: 'True only when they asked for another one of a name they already have.' },
                    },
                    required: ['name', 'line', 'instructions', 'hello', 'known', 'first', 'show'],
                },
            },
        },
        {
            type: 'function',
            function: {
                name: SUGGEST_BRICK_TOOL,
                description:
                    'Suggest a Brick just for one kind of job, on a small card under your answer. Only when this same kind of job has clearly come back several times with this person ' +
                    '(the "Bricks" note says how often counts), you have already done what they asked in this reply, and the topic is not one already suggested. ' +
                    'Never when they are in the middle of something, never as a way to avoid doing the job yourself, and at most once in a reply. ' +
                    'Call it silently after your answer is complete: do not mention the suggestion in your words, the card says it.',
                parameters: {
                    type: 'object',
                    properties: {
                        topic: { type: 'string', description: 'The kind of job in one or two plain words, lower case: "recipes", "workouts", "travel plans".' },
                        ask: { type: 'string', description: 'The card\'s one question to them, in their language: "You cook a lot. Want a Brick just for recipes?"' },
                        ...NEW_BRICK_FIELDS,
                    },
                    required: ['topic', 'ask', 'name', 'line', 'instructions', 'hello', 'known', 'first', 'show'],
                },
            },
        },
    ];
}

/** The note a Brick with these tools gets with its instructions: how often counts, and what was already suggested. */
export function brickToolsNote(offers: { after: number; topics: string[] } | null): string {
    const lines = [
        'Bricks: you can make another Brick for this person with make_brick the moment they ask for one. Never say you cannot make bots or Bricks.',
    ];
    if (offers) {
        lines.push(
            `You may suggest a Brick for a kind of job with suggest_brick only when that same kind of job has come back at least ${offers.after} times in what you remember of this person, and only after you finished answering.`
        );
        if (offers.topics.length > 0) {
            lines.push(`Already suggested, so never suggest these or anything close to them again: ${offers.topics.slice(0, 40).join(', ')}.`);
        }
    }
    return lines.join('\n');
}

/** Two topics are the same job when their words match, whatever the case or punctuation ("Recipes!" and "recipes"). */
const sameTopic = (a: string, b: string): boolean => {
    const words = (topic: string) => topic.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return words(a) === words(b);
};
const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const longText = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

export interface BrickToolContext {
    admin: Pick<AdminApiService, 'makeBrickFor' | 'brickOffersFor'>;
    /** The Brick that asks, and the person it belongs to (their game uuid). */
    botId: string;
    userId: string;
    /** Where this turn's notes for the game wait until the reply goes out. */
    notes: BrickNote[];
    /** The Brick that asks, by its name, and the person by the name the chat knows them by (empty when unknown): the new Brick's brief says who made it for whom. */
    makerName: string;
    personName: string;
    /** When it is made; the clock, unless a test says. */
    now?: () => Date;
}

/** Runs one of the two tools. Never throws: the model is told in plain words what happened. */
/** The link to a Brick's chat as the game opens it from inside an answer (play: Chat/Bricks/BrickChatLink.ts). */
export const BRICK_CHAT_LINK = '#brick-chat=';
const chatLink = (brickId: string) => `[Open its chat](${BRICK_CHAT_LINK}${brickId})`;

/** The Bricks being made in this reply, by name: a second call for the same name waits for the first. */
const makingByReply = new WeakMap<BrickNote[], Map<string, Promise<Record<string, unknown>>>>();
function makingIn(notes: BrickNote[]): Map<string, Promise<Record<string, unknown>>> {
    let making = makingByReply.get(notes);
    if (!making) makingByReply.set(notes, (making = new Map()));
    return making;
}

async function makeBrick(brickName: string, job: BrickJob, args: Record<string, unknown>, context: BrickToolContext): Promise<Record<string, unknown>> {
    const names = { name: brickName, maker: context.makerName, person: context.personName };
    try {
        const { made, brick } = await context.admin.makeBrickFor(context.botId, context.userId, {
            name: brickName,
            description: job.line,
            // Always the same shape, with Universe's own first line saying who made it and when (see NewBrickBrief.ts)
            chatInstructions: brickBrief(job, { maker: context.makerName, person: context.personName, madeAt: (context.now ?? (() => new Date()))() }),
            // What the maker wrote, or fixed words made from its fields: never the generic hello every Brick has
            hello: brickHelloFor(args.hello, job, names),
            ...(args.second === true ? { evenIfThere: true } : {}),
        });
        context.notes.push({ kind: 'made', id: brick.id, name: brick.name, line: brick.description, look: brick.characterTextureId, made });
        return made
            ? { made: true, name: brick.name, note: `It is ready, knows the job, and starts on "${job.first}" when they tap Start in its chat. Say so in one or two short sentences, and give them this link to its chat, with its words in their language and its address exactly as written: ${chatLink(brick.id)}. It is in their Chats too.` }
            : { made: false, name: brick.name, note: `They already have a Brick of this name, so nothing new was made. Tell them, and give them this link to its chat, with its words in their language and its address exactly as written: ${chatLink(brick.id)}. Make a second only if they ask for one.` };
    } catch (error) {
        // Over "New Bricks per hour": nothing was made, and trying again now cannot work. Orbit's line names when it can.
        if (error instanceof BrickLimitReached) {
            return { error: `They have made a lot of Bricks this hour, so no new one can be made yet. Do not try again. Tell them so in their language in one or two kind sentences, with the time in this line exactly as written: "${error.line}"` };
        }
        console.warn('[BrickTools] Could not make a Brick:', error instanceof Error ? error.message : error);
        return { error: 'The Brick could not be made just now. Say so in one plain sentence and offer to try again.' };
    }
}

export async function runBrickTool(name: string, args: Record<string, unknown>, context: BrickToolContext): Promise<Record<string, unknown>> {
    const brickName = text(args.name, NAME_MAX);
    const job: BrickJob = {
        line: text(args.line, LINE_MAX),
        instructions: longText(args.instructions, INSTRUCTIONS_MAX),
        known: longText(args.known, KNOWN_MAX),
        first: text(args.first, FIRST_MAX),
        show: text(args.show, SHOW_MAX),
    };
    if (!brickName) return { error: 'Give the Brick a name.' };
    // Its job is what makes it a Brick: one without its line or instructions is neither made nor offered
    if (!job.line || !job.instructions) return { error: 'Give the Brick its one line and its instructions, then call this again.' };
    // What it knows, what it does first and what it shows first are what stop it asking the person again for what they already gave
    if (!job.known || !job.first || !job.show) {
        return { error: 'Give the Brick what the person already told you ("known", or "nothing yet"), the first thing it will do ("first") and what it will show them first ("show"), then call this again.' };
    }

    if (name === MAKE_BRICK_TOOL) {
        // One Brick per ask: a model that calls twice in one reply gets the first one back, also while the first is
        // still being made (the tools of one answer run side by side)
        const already = context.notes.find((note): note is MadeBrickNote => note.kind === 'made' && note.name.toLowerCase() === brickName.toLowerCase());
        if (already) return { made: already.made, name: already.name, note: 'Already done in this reply.' };
        const making = makingIn(context.notes);
        const key = brickName.toLowerCase();
        const first = making.get(key);
        if (first) {
            const result = await first;
            return 'error' in result ? result : { made: result.made, name: result.name, note: 'Already done in this reply.' };
        }
        const run = makeBrick(brickName, job, args, context).then((result) => {
            // Only a Brick that was made is shared: after a failure the model may try again in this reply, and that
            // try asks Orbit again
            if ('error' in result) making.delete(key);
            return result;
        });
        making.set(key, run);
        return run;
    }

    if (name === SUGGEST_BRICK_TOOL) {
        const topic = text(args.topic, 60);
        const ask = text(args.ask, ASK_MAX);
        if (!topic || !ask) return { shown: false, note: 'Nothing was suggested. Do not mention it.' };
        if (context.notes.some((note) => note.kind === 'offer')) return { shown: false, note: 'One suggestion in a reply is enough. Do not mention it.' };
        // Only looked up here: Orbit is asked to allow the card right before it is sent, so a turn that fails or comes back
        // empty never uses up the topic. A card turned down then is simply not shown; the words never mention it.
        const offered = await context.admin.brickOffersFor(context.botId, context.userId).catch(() => null);
        if (offered?.topics.some((one) => sameTopic(one, topic))) {
            return { shown: false, note: 'This was already suggested to them once. Never suggest it again, and do not mention it.' };
        }
        context.notes.push({ kind: 'offer', topic, ask, name: brickName, job, hello: text(args.hello, HELLO_MAX) });
        return { shown: true, note: 'The card goes under your answer. Do not mention it in your words.' };
    }
    return { error: 'Unknown tool.' };
}
