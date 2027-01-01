/**
 * Small apps a Brick makes for its owner's linked device (apps contract, A2 to A10). Orbit keeps them and the gateway carries
 * them to the device. Here are the Brick's two tools: one writes or changes an app, one looks at them and moves them about.
 *
 * An app is tried before anything is kept (services/deviceapps), and mended at most three times in one reply. Only the owner of
 * the Brick is offered the tools, in their own chat or a turn spoken on their device; Orbit checks the same on every call.
 * Nothing an app says is read as words here: a device sends back a reason from a fixed list and a line number.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nothingMade } from './nothingMade';

export const MAKE_DEVICE_APP_TOOL = 'make_device_app';
export const DEVICE_APPS_TOOL = 'device_apps';
export const isDeviceAppTool = (name: string): boolean => name === MAKE_DEVICE_APP_TOOL || name === DEVICE_APPS_TOOL;

/** Orbit's numbers and list (Orbit lib/brick-device/app-values.ts). The device draws these symbols itself. */
export const APP_NAME_MAX = 24;
export const APP_SOURCE_MAX = 32 * 1024;
export const APP_SYMBOLS = ['die', 'breathe', 'ball', 'cup', 'balance', 'pencil', 'note', 'calc', 'clock', 'spinner', 'brick', 'bubbles', 'tuner', 'candles', 'plus-one', 'star', 'dot', 'square', 'arc'] as const;
const USES = ['mic'] as const;
/** The device builder's own apps (deviceAppExamples/), for the Brick to read. `mic`: the app listens. */
export const APP_EXAMPLES = [
    { name: 'dice', mic: false },
    { name: 'breathing', mic: false },
    { name: 'padel', mic: false },
    { name: 'tuner', mic: true },
    { name: 'candles', mic: true },
    { name: 'spin', mic: false },
] as const;
/** Mends after the first try, in one reply. */
export const MAX_MENDS = 3;

export interface DeviceRef {
    deviceId: string;
    name: string;
}

export interface DeviceAppList {
    apps: Array<{ id: string; name: string; symbol: string; revision: number; hasBefore: boolean; engine?: number; uses: string[]; on: DeviceRef[]; ended?: { reason: string; line: number } }>;
    devices: Array<DeviceRef & { engine: number | null; apps: Array<{ id: string; name: string }> }>;
}

export interface DeviceAppSource {
    revision: number;
    name: string;
    symbol: string;
    source: string;
    uses: string[];
    look: { colors: string[]; pieces: string[] };
}

export type DeviceAppSaved =
    | { appId: string; revision: number; placed: DeviceRef[]; full: Array<DeviceRef & { apps: Array<{ id: string; name: string }> }>; waiting: DeviceRef[] }
    | { reason: string };

/** Orbit's app routes for the bot server. Null when the Brick or the app is not this person's; throws when Orbit can't be asked. */
export interface DeviceAppStore {
    deviceAppList(botId: string, userUuid: string): Promise<DeviceAppList | null>;
    deviceAppCall<T>(op: 'save' | 'source' | 'back' | 'place' | 'clear', body: Record<string, unknown>): Promise<T | null>;
}

/** The sealed try of an app's text before it is kept (A10). */
export type AppTried =
    | { ok: true; engine: number; notes: string[]; picture?: Buffer }
    | { ok: false; error: string; line: number };

export interface DeviceAppContext {
    orbit: DeviceAppStore;
    botId: string;
    userId: string;
    /** The device turn that asked, when it was spoken on a device: a new app then goes on that one. */
    turnId?: string;
    tryApp(source: string, uses: string[]): Promise<AppTried>;
    /** How many tries of this reply have failed. Shared by all calls of one reply. */
    tries: { failed: number };
    /** The app that was kept: its picture goes to the chat. Never fails the call. */
    made(app: { id: string; name: string; uses: string[]; picture?: Buffer }): Promise<void> | void;
    /** A card in the chat that only a tap answers. False when it could not be shown. */
    ask(card: { kind: 'room'; device: DeviceRef; app: { id: string; name: string }; on: Array<{ id: string; name: string }> } | { kind: 'off' | 'clear'; device: DeviceRef; app: { id: string; name: string } }): Promise<boolean>;
}

type ToolDefinition = { type: 'function'; function: { name: string; description: string; parameters: object } };

/** The tools offered. Without a device that can run apps, only the one that looks: it says what is missing. */
export function deviceAppDefinitions(canRun = true): ToolDefinition[] {
    const all: ToolDefinition[] = [
        {
            type: 'function',
            function: {
                name: MAKE_DEVICE_APP_TOOL,
                description:
                    'Make a small app or game that runs on their own Brick device, or change one they have. Use it when they ask for something to play with or use on the device itself ("make me a dice app", "a tuner for my device"). ' +
                    `Before you write one in this chat, read how with ${DEVICE_APPS_TOOL} do "guide". ` +
                    'To change one, read its text with do "read" first and pass its id in app. The text is tried before it is kept; if the try fails, mend it and call again. ' +
                    'It is not a web page or a web app: for those use the artifact tools.',
                parameters: {
                    type: 'object',
                    properties: {
                        name: { type: 'string', description: `The app's name in their language, at most ${APP_NAME_MAX} characters, like "Dice".` },
                        symbol: { type: 'string', enum: [...APP_SYMBOLS], description: 'The symbol the device draws for it.' },
                        colors: { type: 'array', items: { type: 'string' }, description: 'Three background colours of its opening as "#rrggbb", the first one also behind its symbol.' },
                        pieces: { type: 'array', items: { type: 'string', enum: [...APP_SYMBOLS] }, description: 'Up to three small symbols that fly in its opening.' },
                        uses: { type: 'array', items: { type: 'string', enum: [...USES] }, description: '"mic" only when the app listens. Without it the microphone stays off.' },
                        source: { type: 'string', description: 'The whole app: one text of Lua with draw().' },
                        app: { type: 'string', description: 'Only to change an app they have: its id.' },
                    },
                    required: ['name', 'symbol', 'colors', 'source'],
                },
            },
        },
        {
            type: 'function',
            function: {
                name: DEVICE_APPS_TOOL,
                description:
                    'Their device apps that you made. do: "guide" (how to write one: read it before writing), "example" (the whole text of a good one, named in example: read the closest to what you are making), "list" (the apps, the devices, and what stopped), "read" (the text of one), ' +
                    '"old" (bring back the version before), "put" (an app on a device), "take_off" (off a device, which also erases what it saved there: if it may have saved anything, a card asks them first), ' +
                    '"make_room" (ask them which app to take off a full device, on a card), "clear" (ask them, on a card, to erase what an app has saved on a device). ' +
                    'What an app saved is only erased by their tap on a card.' +
                    (canRun ? '' : ' None of their devices can run apps yet: each needs its update first. If they ask for an app on their device, say so.'),
                parameters: {
                    type: 'object',
                    properties: {
                        do: { type: 'string', enum: ['guide', 'example', 'list', 'read', 'old', 'put', 'take_off', 'make_room', 'clear'] },
                        example: { type: 'string', enum: APP_EXAMPLES.map((one) => one.name), description: 'For example.' },
                        app: { type: 'string', description: 'The app\'s id, for read, old, put, take_off, make_room and clear.' },
                        device: { type: 'string', description: 'The device\'s id from list, for put, take_off, make_room and clear. Leave out when they have one.' },
                    },
                    required: ['do'],
                },
            },
        },
    ];
    return canRun ? all : all.filter((tool) => tool.function.name !== MAKE_DEVICE_APP_TOOL);
}

let guide: string | undefined;
/** The Brick's guide to writing an app: the function list of engine version 2, kept in one file so a correction is one change. */
export function deviceAppGuide(): string {
    guide ??= readFileSync(join(__dirname, 'deviceAppGuide.md'), 'utf8');
    return guide;
}

function deviceAppExample(wanted: unknown): Record<string, unknown> {
    const example = APP_EXAMPLES.find((one) => one.name === wanted);
    if (!example) return { error: `Name one of these in example: ${APP_EXAMPLES.map((one) => one.name).join(', ')}.` };
    return { example: example.name, ...(example.mic ? { uses: ['mic'] } : {}), source: readFileSync(join(__dirname, 'deviceAppExamples', `${example.name}.lua`), 'utf8') };
}

const COLOUR = /^#[0-9a-f]{6}$/;
const names = (refs: ReadonlyArray<{ name: string }>) => refs.map((ref) => `"${ref.name}"`).join(', ');
const NOT_NOW = { error: "The device's apps can't be reached just now. Say so in one plain sentence." };
const NOT_THEIRS = { error: 'No such app or device here.' };
const CARD_UNSHOWN = { error: 'The card could not be shown, so nothing was changed. Say so in one plain sentence.' };
const NEEDS_UPDATE = 'None of their devices can run apps yet: it needs its update first. Say so, and you may offer to make it in Universe instead.';

interface Written {
    name: string;
    symbol: string;
    source: string;
    uses: string[];
    look: { colors: string[]; pieces: string[] };
}

function readWritten(args: Record<string, unknown>): Written | { error: string } {
    const name = typeof args.name === 'string' ? [...args.name.replace(/[\p{Cc}\s]+/gu, ' ').trim()].slice(0, APP_NAME_MAX).join('').trim() : '';
    const symbol = String(args.symbol ?? '');
    const source = typeof args.source === 'string' ? args.source : '';
    const list = (value: unknown) => (Array.isArray(value) ? value.map((one) => String(one)) : []);
    const colors = list(args.colors).map((colour) => colour.toLowerCase());
    const isSymbol = (value: string) => (APP_SYMBOLS as readonly string[]).includes(value);
    if (!name) return { error: 'Give the app a name.' };
    if (!isSymbol(symbol)) return { error: `Give a symbol from this list: ${APP_SYMBOLS.join(', ')}.` };
    if (colors.length !== 3 || !colors.every((colour) => COLOUR.test(colour))) return { error: 'Give three colours, each as "#rrggbb".' };
    if (!source.trim() || source.includes('\0')) return { error: 'Give the whole text of the app in source.' };
    if (Buffer.byteLength(source, 'utf8') > APP_SOURCE_MAX) return { error: 'The app is over 32 KB. Write it shorter.' };
    const uses = USES.filter((use) => list(args.uses).includes(use));
    return { name, symbol, source, uses, look: { colors, pieces: list(args.pieces).filter(isSymbol).slice(0, 3) } };
}

const canRun = (list: DeviceAppList) => list.devices.some((device) => !!device.engine);

async function make(args: Record<string, unknown>, context: DeviceAppContext): Promise<Record<string, unknown>> {
    const written = readWritten(args);
    if ('error' in written) return nothingMade(written);
    const appId = typeof args.app === 'string' && args.app ? args.app : undefined;
    const list = await context.orbit.deviceAppList(context.botId, context.userId);
    if (!list) return nothingMade(NOT_THEIRS);
    if (appId && !list.apps.some((app) => app.id === appId)) return nothingMade(NOT_THEIRS);
    if (!appId && !canRun(list)) {
        return nothingMade({ error: NEEDS_UPDATE });
    }
    if (context.tries.failed > MAX_MENDS) return nothingMade({ error: "It failed its try four times. Don't try again now. Say in one plain sentence that it didn't work out." });
    const tried = await context.tryApp(written.source, written.uses);
    if ('error' in tried) {
        context.tries.failed++;
        return nothingMade({ error: `The try failed${tried.line ? ` at line ${tried.line}` : ''}: ${tried.error}. Nothing was kept. Mend it and call again.` });
    }
    const saved = await context.orbit.deviceAppCall<DeviceAppSaved>('save', {
        botId: context.botId,
        userUuid: context.userId,
        ...(appId ? { appId } : {}),
        ...(context.turnId ? { turnId: context.turnId } : {}),
        ...written,
        engine: tried.engine,
    });
    if (!saved) return nothingMade(NOT_THEIRS);
    if ('reason' in saved) {
        const why: Record<string, string> = {
            'no-device': 'None of their linked devices has you on it, so nothing was kept. Say so.',
            'needs-update': 'Their device needs its update before it can run this. Say so; you may offer to make it in Universe instead.',
            'symbol-taken': 'An app on that device already has this symbol in much the same colour. Call again with another first colour or another symbol.',
        };
        return nothingMade({ error: why[saved.reason] ?? 'It was not kept. Say so in one plain sentence.' });
    }
    await context.made({ id: saved.appId, name: written.name, uses: written.uses, ...(tried.picture ? { picture: tried.picture } : {}) });
    const said = [
        saved.placed.length ? `${appId ? 'Changed' : 'Made'}: "${written.name}" is on ${names(saved.placed)}.` : `"${written.name}" is kept in their account, on no device now.`,
        ...saved.full.map((device) => `"${device.name}" has no room: ask them which app comes off with ${DEVICE_APPS_TOOL} do "make_room", app "${saved.appId}", device "${device.deviceId}".`),
        saved.waiting.length ? `${names(saved.waiting)} needs its update before it can run this.` : '',
        written.uses.includes('mic') ? 'Say that it uses the microphone.' : '',
        ...tried.notes.map((note) => `From the try: ${note}`),
        'Say what you made in one short line.',
    ];
    return { made: true, app: saved.appId, note: said.filter(Boolean).join(' ') };
}

async function look(args: Record<string, unknown>, context: DeviceAppContext): Promise<Record<string, unknown>> {
    const what = String(args.do ?? '');
    const list = await context.orbit.deviceAppList(context.botId, context.userId);
    if (!list) return NOT_THEIRS;
    if (what === 'guide') {
        return { guide: deviceAppGuide(), examples: APP_EXAMPLES.map((one) => one.name), ...(canRun(list) ? {} : { note: NEEDS_UPDATE }) };
    }
    if (what === 'example') return deviceAppExample(args.example);
    if (what === 'list') return { apps: list.apps, devices: list.devices, ...(canRun(list) ? {} : { note: NEEDS_UPDATE }) };
    const app = list.apps.find((one) => one.id === args.app);
    if (!app) return NOT_THEIRS;
    const who = { botId: context.botId, userUuid: context.userId, appId: app.id };
    if (what === 'read') return (await context.orbit.deviceAppCall<DeviceAppSource & Record<string, unknown>>('source', who)) ?? NOT_THEIRS;
    if (what === 'old') {
        const back = await context.orbit.deviceAppCall<{ revision?: number; reason?: string }>('back', who);
        if (!back) return NOT_THEIRS;
        return back.reason ? { done: false, note: 'There is no version before this one.' } : { done: true, note: `"${app.name}" is back to the version before.` };
    }
    const asked = typeof args.device === 'string' && args.device ? args.device : list.devices.length === 1 ? list.devices[0].deviceId : '';
    const device = list.devices.find((one) => one.deviceId === asked);
    if (!device) return { error: list.devices.length ? `Say which device: ${list.devices.map((one) => `"${one.name}" (${one.deviceId})`).join(', ')}.` : 'None of their linked devices has you on it.' };
    const there = device.apps.some((one) => one.id === app.id);
    if (what === 'take_off') {
        if (!there) return { done: false, note: `"${app.name}" is not on "${device.name}".` };
        // Taking it off also erases what it saved there (A8). Only one that never saved comes off without their tap: a
        // changed app may have saved under an earlier text
        let saves = app.revision > 1;
        if (!saves) {
            const text = await context.orbit.deviceAppCall<DeviceAppSource & Record<string, unknown>>('source', who);
            if (!text) return NOT_THEIRS;
            saves = /\bsave\b/.test(text.source);
        }
        if (saves) {
            const shown = await context.ask({ kind: 'off', device, app });
            return shown ? { asked: true, note: 'The card asks them. Only their tap takes it off. Write one short line and nothing else.' } : CARD_UNSHOWN;
        }
    }
    if (what === 'put' || what === 'take_off') {
        const done = await context.orbit.deviceAppCall<{ reason?: string }>('place', { ...who, deviceId: device.deviceId, on: what === 'put' });
        if (!done) return NOT_THEIRS;
        const why: Record<string, string> = {
            full: `"${device.name}" has no room: use do "make_room".`,
            'needs-update': `"${device.name}" needs its update before it can run this app.`,
            'symbol-taken': 'An app there has this symbol in much the same colour. Change its colour or symbol first.',
        };
        return done.reason ? { done: false, note: why[done.reason] ?? 'It was not done.' } : { done: true, note: what === 'put' ? `"${app.name}" is on "${device.name}".` : `"${app.name}" is off "${device.name}" and stays in their account.` };
    }
    if (what === 'make_room') {
        if (there) return { done: false, note: `"${app.name}" is on "${device.name}" already.` };
        const shown = await context.ask({ kind: 'room', device, app, on: device.apps });
        return shown ? { asked: true, note: 'The card asks them which app comes off. Write one short line and nothing else.' } : CARD_UNSHOWN;
    }
    if (what === 'clear') {
        if (!there) return { done: false, note: `"${app.name}" is not on "${device.name}", so it has saved nothing there.` };
        const shown = await context.ask({ kind: 'clear', device, app });
        return shown ? { asked: true, note: 'The card asks them. Only their tap erases it. Write one short line and nothing else.' } : CARD_UNSHOWN;
    }
    return { error: 'Unknown action.' };
}

/** Runs one of the two tools. Never throws: the model is told in plain words what happened. */
export async function runDeviceAppTool(name: string, args: Record<string, unknown>, context: DeviceAppContext): Promise<Record<string, unknown>> {
    try {
        return name === MAKE_DEVICE_APP_TOOL ? await make(args, context) : await look(args, context);
    } catch (error) {
        // No words of theirs or of the app: only the kind of trouble
        console.warn(`[DeviceApps] ${name} failed (${error instanceof Error ? error.name : 'unknown'})`);
        return NOT_NOW;
    }
}
