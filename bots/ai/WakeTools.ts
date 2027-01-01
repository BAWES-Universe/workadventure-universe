/**
 * "An App can wake your Brick", asked for in chat (approved 25 Dec 2026): a person says what to watch for, and the Brick
 * puts a card under its answer with what it will do. Nothing is watched until they tap "Start watching" on it.
 */
import type { AdminApiService } from '../server/AdminApiService';
import { hideSecrets } from '../server/hideSecretsInChat';
import { OFFER_APP_TOOL } from './AppTools';
import { MAKE_BRICK_TOOL, SUGGEST_BRICK_TOOL } from './BrickTools';
import { SET_REMINDER_TOOL } from './BrickTasks';
import { FORGET_MEMORY_TOOL, WHAT_I_REMEMBER_TOOL } from './MemoryTools';
import { isWakePace, wakeLine, type WakeOffer, type WakePick } from '../../libs/shared-utils/src/WakeOffer';

export const WATCH_APP_TOOL = 'watch_app';
export const isWakeTool = (name: string): boolean => name === WATCH_APP_TOOL;

/** The tools whose answers hold only the person's own words or Universe's: after these a watch may still be offered in the same reply. */
const OWN_WORDS_TOOLS: ReadonlySet<string> = new Set([WATCH_APP_TOOL, OFFER_APP_TOOL, MAKE_BRICK_TOOL, SUGGEST_BRICK_TOOL, SET_REMINDER_TOOL, WHAT_I_REMEMBER_TOOL, FORGET_MEMORY_TOOL]);

/** Whether a call to this tool brings words from outside into the reply. A tool server's tool always does, whatever its name. */
export const readsOutside = (name: string, fromToolServer: boolean): boolean => fromToolServer || !OWN_WORDS_TOOLS.has(name);

/** The card this reply made: the game draws it under the answer. */
export interface WakeOfferNote {
    kind: 'wake';
    offer: WakeOffer;
}

/** One thing an App can do to wake this Brick, as Orbit lists it. */
export interface WakeChoice {
    serverId: string;
    name: string;
    delivery: 'direct' | 'scheduled' | 'unavailable';
    event: string | null;
    eventName: string | null;
    logo: string | null;
}

/** What Orbit says a watch would do, before anything is set up (POST /api/bots/:id/wake/preview). */
export interface WakePreview extends WakePick {
    searchable: boolean;
}

export function wakePreviewOf(value: unknown): WakePreview {
    const answer = (value ?? {}) as Record<string, unknown>;
    const paces = Array.isArray(answer.paces) ? (answer.paces as WakePick['paces']) : [];
    if (!isWakePace(answer.pace) || !paces.length) throw new Error('Orbit answered without a pace');
    return {
        pace: answer.pace,
        paces,
        lastWeek: typeof answer.lastWeek === 'number' ? answer.lastWeek : null,
        more: answer.more === true,
        searchable: answer.searchable === true,
    };
}

export function wakeChoicesOf(value: unknown): WakeChoice[] {
    const apps = (value as { apps?: unknown } | null)?.apps;
    if (!Array.isArray(apps)) throw new Error('Orbit answered without a list of Apps');
    return apps.flatMap((one): WakeChoice[] => {
        const app = (one ?? {}) as Record<string, unknown>;
        const { serverId, name, delivery, event, eventName, logo } = app;
        if (typeof serverId !== 'string' || typeof name !== 'string' || (delivery !== 'direct' && delivery !== 'scheduled' && delivery !== 'unavailable')) return [];
        return [{ serverId, name, delivery, event: typeof event === 'string' ? event : null, eventName: typeof eventName === 'string' ? eventName : null, logo: typeof logo === 'string' ? logo : null }];
    });
}

export function wakeToolDefinition(): { type: 'function'; function: { name: string; description: string; parameters: object } } {
    return {
        type: 'function',
        function: {
            name: WATCH_APP_TOOL,
            description:
                'Set up being woken when something new arrives in one of their Apps ("when a customer emails about a refund, get a reply ready"). ' +
                'Use it instead of a timed watch whenever what starts the job is something arriving in an App. It only shows a card under your answer with what you will do; nothing is watched until they tap "Start watching" on it, so never say you are watching yet. ' +
                'You pick how often it looks, from how much arrives and the room they have; the card says so, and they can change it there or by telling you. Never ask them for a number or a time. ' +
                'After it, say in one short sentence which App you can watch and ask them to check the card is right. If they want something changed, call it again.',
            parameters: {
                type: 'object',
                properties: {
                    app: { type: 'string', description: 'The App\'s name as they know it ("Gmail").' },
                    event: { type: 'string', description: 'Only when a previous call listed several things that App reports: the one that fits, exactly as listed.' },
                    job: { type: 'string', description: 'The whole job in their own words and language: what to watch for and what to do with it.' },
                    title: { type: 'string', description: 'Two to five words naming what arrives, in their language: "Emails about a refund".' },
                    search: { type: 'string', description: 'Only when their job is about part of what arrives, for Gmail: a Gmail search that finds it, wide rather than narrow ("refund OR return OR \\"money back\\""). Leave it out when everything new counts.' },
                    looks_for: { type: 'string', description: 'With search: the same in a short plain sentence in their language, as the card shows it: "Mentions refund, return or money back".' },
                    does: { type: 'string', description: 'A few words for what you then do, in their language: "Writes a reply".' },
                    when_line: { type: 'string', description: 'The card\'s first step, in their language: "A refund email lands in your Gmail".' },
                    then_line: { type: 'string', description: 'What you do soon after each one arrives, in your own voice and their language: "I’ll have a reply ready soon after each".' },
                },
                required: ['app', 'job', 'title', 'does', 'when_line', 'then_line'],
            },
        },
    };
}

const fold = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

export async function runWakeTool(
    args: Record<string, unknown>,
    context: { admin: Pick<AdminApiService, 'brickWakeChoices' | 'brickWakePreview'>; botId: string; userId: string; notes: { kind: string }[]; readOutside?: boolean }
): Promise<Record<string, unknown>> {
    // The job on the card runs as the person's own words from then on: words read from a page, a file or an App in this reply must not be able to write it.
    // Only this reply is held: the next one answers a new message of the person's, and a card starts nothing until they press it, with the whole job on it
    if (context.readOutside) {
        return { error: 'Not set up: this reply read something from outside this chat. Say that in one plain sentence and ask them to ask for the watch again on its own.' };
    }
    const clean = (value: unknown, max: number) => wakeLine(typeof value === 'string' ? hideSecrets(value) : '', max);
    const [app, words, title, does, when, then] = [clean(args.app, 255), clean(args.job, 2000), clean(args.title, 80), clean(args.does, 160), clean(args.when_line, 200), clean(args.then_line, 200)];
    if (!app || !words || !title || !does || !when || !then) return { error: 'app, job, title, does, when_line and then_line are all needed.' };
    let choices: WakeChoice[];
    try {
        choices = await context.admin.brickWakeChoices(context.botId, context.userId);
    } catch (error) {
        console.warn('[WakeTools] Could not read what can wake a Brick:', error instanceof Error ? error.message : error);
        return { error: 'What can be watched could not be read just now. Say so in one plain sentence.' };
    }
    const usable = choices.filter((one) => one.delivery !== 'unavailable');
    const named = usable.filter((one) => fold(one.name) === fold(app));
    const found = named.length ? named : usable.filter((one) => fold(one.name).includes(fold(app)) || fold(app).includes(fold(one.name)));
    if (found.length === 0) {
        const names = [...new Set(usable.map((one) => one.name))];
        return {
            error: names.length
                ? `That App can't be watched for this Brick. The ones that can: ${names.join(', ')}. If they need ${app}, it has to be connected and given to you first (offer_app).`
                : `None of their Apps can be watched for this Brick yet. If they need ${app}, it has to be connected and given to you first (offer_app).`,
        };
    }
    const wanted = typeof args.event === 'string' ? fold(args.event) : '';
    const exact = found.filter((one) => wanted && (fold(one.event ?? '') === wanted || fold(one.eventName ?? '') === wanted));
    const matches = exact.length ? exact : found;
    // Two of their Apps under one name, with the same thing to report: watching either would be a guess
    const twins = matches.find((one) => matches.some((other) => other.serverId !== one.serverId && fold(other.name) === fold(one.name) && other.event === one.event));
    if (twins) return { error: `This Brick has two Apps called ${twins.name}, so which one is meant can't be told. Say so plainly: they can take one of them off this Brick in Apps, then ask again.` };
    if (matches.length > 1) {
        return {
            pick: 'Call this again with "app" and "event" set to the pair that fits their words. If none fits, say what can be watched.',
            events: matches.map((one) => ({ app: one.name, event: one.eventName ?? one.name })),
        };
    }
    const choice = matches[0];
    const [search, looksFor] = [clean(args.search, 500), clean(args.looks_for, 300)];
    if (search && !looksFor) return { error: 'With search, say in looks_for what it finds, in their words.' };
    let preview: WakePreview;
    try {
        preview = await context.admin.brickWakePreview(context.botId, context.userId, { serverId: choice.serverId, event: choice.event, ...(search ? { search } : {}) });
    } catch (error) {
        console.warn('[WakeTools] Could not read what a watch would do:', error instanceof Error ? error.message : error);
        return { error: 'What can be watched could not be read just now. Say so in one plain sentence.' };
    }
    const pick: WakePick = {
        pace: preview.pace,
        paces: preview.paces,
        lastWeek: preview.lastWeek,
        more: preview.more,
        ...(search && preview.searchable ? { search, looksFor } : {}),
    };
    // One card a reply: a second call in the same reply replaces the first
    for (let at = context.notes.length - 1; at >= 0; at--) if (context.notes[at].kind === 'wake') context.notes.splice(at, 1);
    context.notes.push({
        kind: 'wake',
        offer: { v: 1, serverId: choice.serverId, event: choice.event, app: choice.name, logo: choice.logo, words, title, does, when, then, state: 'offered', pick },
    } as WakeOfferNote);
    return {
        ok: true,
        note:
            'The card is under your answer. Say in one short sentence which App you can watch for that and ask them to check it is right. Do not say you are watching: it starts only when they tap it.' +
            (search && !preview.searchable ? ' This App can’t be searched, so the watch is on everything new: say so.' : ''),
    };
}
