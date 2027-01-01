/**
 * Ask before making, for words said into a linked device (talking screens, 1 January 2027). In a device turn the tools that make
 * something new are not offered. This one small tool stands in their place: it only says what would be made. The question goes in
 * the owner's chat and on the device (mcp/MakeAsks), and nothing is made before their yes. The turn the yes starts is offered
 * the one tool for that kind, once, with the kind and the title the question named.
 */
import { MAKE_ARTIFACT_TOOL, CHANGE_ARTIFACT_TOOL } from './ArtifactTools';
import { MAKE_BRICK_TOOL, SUGGEST_BRICK_TOOL } from './BrickTools';
import { MAKE_FILE_TOOL } from './MakeFileTool';
import { APP_NAME_MAX, MAKE_DEVICE_APP_TOOL } from './DeviceAppTools';
import { sayable } from '../mcp/SpokenAsk';
import { hideSecrets } from '../server/hideSecretsInChat';
import { cutAtWord } from '../devices/spokenText';

export const ASK_TO_MAKE_TOOL = 'ask_to_make';

const NEW_KINDS = ['page', 'app', 'document', 'drawing', 'file', 'picture', 'music', 'video', 'brick', 'device_app'] as const;
export type NewKind = (typeof NEW_KINDS)[number];
/** `change`: something older of theirs, named by its id. */
export type MakeKind = NewKind | 'change';

/** The one thing a yes allows: fixed by the question, whatever the model asks for in the turn that makes it. */
export interface MakeGrant {
    kind: MakeKind;
    title: string;
    /** For `change`: the only thing that may be changed. */
    artifactId?: string;
    /** For `device_app`: the device turn that asked, so that the app goes on that device. */
    turnId?: string;
}

/** What a yes to an ask allows, and no more of the ask than that. */
export const grantOf = (ask: MakeGrant): MakeGrant => ({
    kind: ask.kind,
    title: ask.title,
    ...(ask.artifactId ? { artifactId: ask.artifactId } : {}),
    ...(ask.kind === 'device_app' && ask.turnId ? { turnId: ask.turnId } : {}),
});

/** The board shows at most this much of the thing's name. */
export const MAKE_TITLE_MAX = 32;

/** What the board calls what was made. An app for the device has none: the board says itself that it is ready. */
export type Made = 'page' | 'picture' | 'file' | 'brick';
export const madeOf = (kind: MakeKind): Made | undefined =>
    kind === 'device_app' ? undefined : kind === 'picture' ? 'picture' : kind === 'brick' ? 'brick' : kind === 'file' || kind === 'music' || kind === 'video' ? 'file' : 'page';

/** A tool of an App whose own name says it makes a picture, sound or video. */
export function mediaKindOf(toolName: string): 'picture' | 'music' | 'video' | null {
    const words = toolName.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
    const has = (...any: string[]) => any.some((word) => words.includes(word));
    const makes = has('GENERATE', 'CREATE', 'MAKE', 'DRAW', 'RENDER', 'COMPOSE', 'DESIGN') || /TEXT_?TO_?(IMAGE|VIDEO|SPEECH|MUSIC)|IMAGE_?TO_?VIDEO/i.test(toolName);
    if (!makes) return null;
    if (has('VIDEO')) return 'video';
    if (has('IMAGE', 'IMAGES', 'PICTURE', 'PHOTO', 'ILLUSTRATION', 'LOGO', 'AVATAR')) return 'picture';
    if (has('MUSIC', 'SONG', 'SPEECH', 'AUDIO', 'SOUND')) return 'music';
    return null;
}

const ARTIFACT_KINDS: Partial<Record<MakeKind, string>> = { page: 'page', app: 'app', document: 'markdown', drawing: 'svg', picture: 'svg' };

/** Whether this tool makes something new. `fromApp`: the name is an App's tool, not one of the Brick's own. */
export function makesSomething(toolName: string, fromApp: boolean): boolean {
    if (fromApp) return mediaKindOf(toolName) !== null;
    return toolName === MAKE_ARTIFACT_TOOL || toolName === MAKE_FILE_TOOL || toolName === MAKE_BRICK_TOOL || toolName === SUGGEST_BRICK_TOOL || toolName === MAKE_DEVICE_APP_TOOL;
}

/** Whether this tool is one the grant allows. A change is checked by its id as well, where it runs. */
export function grantAllows(grant: MakeGrant, toolName: string, fromApp: boolean): boolean {
    if (fromApp) return mediaKindOf(toolName) === grant.kind;
    if (toolName === CHANGE_ARTIFACT_TOOL) return grant.kind === 'change';
    if (toolName === MAKE_ARTIFACT_TOOL) return ARTIFACT_KINDS[grant.kind] !== undefined;
    if (toolName === MAKE_FILE_TOOL) return grant.kind === 'file';
    if (toolName === MAKE_BRICK_TOOL) return grant.kind === 'brick';
    if (toolName === MAKE_DEVICE_APP_TOOL) return grant.kind === 'device_app';
    return false;
}

/** The kinds this turn's tools could make, before they are taken out. */
export function makeableWith(tools: ReadonlyArray<{ name: string; fromApp: boolean }>): NewKind[] {
    return NEW_KINDS.filter((kind) => tools.some((tool) => grantAllows({ kind, title: '' }, tool.name, tool.fromApp)));
}

/** The call's arguments with the kind and the title the question named. */
export function grantedArgs(grant: MakeGrant, toolName: string, args: Record<string, unknown>): Record<string, unknown> {
    if (toolName === MAKE_ARTIFACT_TOOL) return { ...args, title: grant.title, kind: ARTIFACT_KINDS[grant.kind] };
    if (toolName === MAKE_FILE_TOOL) return { ...args, name: grant.title };
    if (toolName === MAKE_DEVICE_APP_TOOL) return { ...args, name: [...grant.title].slice(0, APP_NAME_MAX).join('').trim() };
    return args;
}

export function askToMakeDefinition(kinds: readonly NewKind[]): { type: 'function'; function: { name: string; description: string; parameters: object } } {
    return {
        type: 'function',
        function: {
            name: ASK_TO_MAKE_TOOL,
            description:
                'Ask them before making something new. Use it whenever what they say asks you to make, build, write up, draw or create something new of these kinds. ' +
                'It makes nothing: their chat and their device ask them, and it is made only after they say yes. Call it once, silently, and write nothing else.',
            parameters: {
                type: 'object',
                properties: {
                    kind: {
                        type: 'string',
                        enum: [...kinds],
                        description: `What would be made.${kinds.includes('device_app') ? ' "device_app" is a small app or game that runs on their device itself; "app" is a web app they open in Universe.' : ''}`,
                    },
                    title: {
                        type: 'string',
                        description: `The thing in a few plain words, in the language they spoke, at most ${MAKE_TITLE_MAX} characters, like "A page about camels".${kinds.includes('device_app') ? ' For "device_app" give only the app\'s name, like "Dice".' : ''}`,
                    },
                },
                required: ['kind', 'title'],
            },
        },
    };
}

/** A title as the card, the board and the voice can all say it, or null when there is none to be had. */
export function makeTitle(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const line = value.replace(/[\p{Cc}\p{Cs}\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/gu, ' ').replace(/["“”«»*_`~#<>\[\]]/g, '').replace(/\s+/g, ' ').trim().replace(/[.!?؟:،,]+$/, '');
    if (!line || hideSecrets(line) !== line) return null;
    const cut = cutAtWord(line, MAKE_TITLE_MAX).replace(/…$/, '').trim();
    return cut && sayable(cut) ? cut : null;
}

/** The title of a change to something of theirs. */
export function changeTitle(name: string, arabic: boolean): string | null {
    return makeTitle(arabic ? `تعديل ${name}` : `Change ${name}`);
}

/** The question, as the chat card shows it and the device says it: one short sentence that names the thing. */
export function makeQuestion(grant: Pick<MakeGrant, 'kind' | 'title'>, arabic: boolean): string {
    if (grant.kind === 'change') return arabic ? `${grant.title}. أسوي التغيير؟` : `${grant.title}. Shall I make the change?`;
    return arabic ? `${grant.title}. أسويه؟` : `${grant.title}. Shall I make it?`;
}

/** Said to the model with a turn spoken on a device. */
export const ASK_BEFORE_MAKING =
    `\n\nNothing new is made from their device before they say yes. When they ask you to make something new, call ${ASK_TO_MAKE_TOOL} and write nothing else: ` +
    'the question is asked for you. Never say it was made.';

/** Said to the model with the turn their yes started. */
export const madeInstruction = (grant: MakeGrant): string =>
    `\n\nThey were asked and said yes: ${
        grant.kind === 'change'
            ? `change the artifact ${grant.artifactId} as their message asks`
            : grant.kind === 'device_app'
              ? `make one app for their device named "${grant.title}" from their message (read the guide with device_apps first)`
              : `make one ${grant.kind} titled "${grant.title}" from their message`
    }. ` +
    'Do that now with its tool, once, and nothing else. Then say in one short line what you made.';
