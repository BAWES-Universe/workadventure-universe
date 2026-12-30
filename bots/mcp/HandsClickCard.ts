/**
 * The card a Brick shows before it presses a button on its own computer that pays, sends or submits (one seamless Brick).
 *
 * It is an ordinary approval card (`ToolApprovals`): one tap wins, it closes when nobody answers or the person writes something else,
 * and every press asks again. Nothing is run by a tool server: the tap answers the loop that is waiting here, which presses the button
 * only if the page still shows what was asked about. A server that restarted holds no question, so a late tap presses nothing.
 */
import type { CardWords } from './ApprovalCard';
import type { ToolServerEntry } from './MCPConnector';
import type { GateDecision } from './ToolGate';
import type { Asker, ProposeInput } from './ToolApprovals';
import type { HeldClick } from '../ai/hands/types';

export const HANDS_CLICK_TOOL = 'press_on_my_computer';
/** Ours, so that no App's tool of the same name is read as this card. */
export const HANDS_CLICK_SERVER = 'universe-hands';
export const HANDS_CLICK_FINGERPRINT = 'universe-hands-click-v1';

export const isHandsClick = (toolName: string, serverId: string | null | undefined): boolean =>
    serverId === HANDS_CLICK_SERVER && toolName === HANDS_CLICK_TOOL;

export const handsClickEntry = (botId: string): ToolServerEntry => ({
    botId,
    serverId: HANDS_CLICK_SERVER,
    serverUrl: '',
    authType: 'none',
    title: 'Press a button on my computer',
    fingerprint: HANDS_CLICK_FINGERPRINT,
});

export const handsClickVerdict = (): Extract<GateDecision, { kind: 'ask' }> => ({
    kind: 'ask',
    heading: 'deletesOrSends',
    notReviewed: false,
    policyRevision: 1,
    fingerprint: HANDS_CLICK_FINGERPRINT,
});

const TITLES: Record<HeldClick['kind'], string> = { pay: 'Pay with this button?', send: 'Send with this button?', submit: 'Submit with this button?' };
const LINE_MOST = 300;
const LINES_MOST = 12;

/** The page's words on a card: one line each, nothing hidden or turned around, and no longer than a line holds. */
const line = (value: unknown): string => {
    const text = String(value ?? '')
        .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return text.length > LINE_MOST ? `${text.slice(0, LINE_MOST - 1)}…` : text;
};

export function handsClickWords(args: Record<string, unknown>): CardWords {
    const kind = args.kind === 'pay' || args.kind === 'send' ? args.kind : 'submit';
    const total = Array.isArray(args.total) ? args.total.map(line).filter(Boolean) : [];
    const filled = Array.isArray(args.filled) ? (args.filled as unknown[]).filter((pair): pair is [unknown, unknown] => Array.isArray(pair)) : [];
    const lines = [
        { label: 'Button', text: `“${line(args.what)}”` },
        { label: 'Page', text: line(args.where) },
        ...(total.length ? [{ label: 'Amounts', text: line(total.join(', ')) }] : []),
        ...filled.map(([name, value]) => ({ label: line(name) || 'Filled in', text: line(value) })),
    ];
    const more = lines.length - LINES_MOST;
    return {
        title: TITLES[kind],
        lines: more > 0 ? [...lines.slice(0, LINES_MOST), { label: 'Also', text: `${more} more filled in on the page` }] : lines,
        buttons: { approve: 'Yes, press it', decline: "Don't" },
    };
}

/** The part of the approvals this needs: put the card up, and take it down when the question is over. Null: no card could be shown. */
export interface ClickCards {
    ask(input: ProposeInput): Promise<(() => Promise<void>) | null>;
}

export interface ClickPlace {
    botId: string;
    roomId: string;
    person: Asker;
}

/** The questions waiting for a tap on this server. */
export class HandsClicks {
    private readonly waiting = new Map<string, (yes: boolean) => void>();
    private count = 0;

    constructor(private readonly cards: () => ClickCards) {}

    /** The person's yes or no; null when no card could be shown. `signal`: the question is over, and the card is closed. */
    async approve(place: ClickPlace, click: HeldClick, signal: AbortSignal): Promise<boolean | null> {
        const id = `click-${Date.now().toString(36)}-${++this.count}`;
        const answer = new Promise<boolean>((resolve) => {
            this.waiting.set(id, resolve);
            signal.addEventListener('abort', () => resolve(false), { once: true });
        });
        let close: (() => Promise<void>) | null = null;
        try {
            const args = { ask: id, kind: click.kind, what: click.what, where: click.where, total: click.total ?? [], filled: click.filled ?? [] };
            close = await this.cards().ask({
                ...place,
                toolName: HANDS_CLICK_TOOL,
                entry: handsClickEntry(place.botId),
                args,
                decision: handsClickVerdict(),
            });
            if (!close) return null;
            return await answer;
        } finally {
            this.waiting.delete(id);
            // An answered card is already closed; one still waiting is taken down
            if (close && signal.aborted) await close().catch(() => undefined);
        }
    }

    /** A tap. False: that question is not waiting here (any more). */
    answer(args: Record<string, unknown>, yes: boolean): boolean {
        const waiting = this.waiting.get(String(args.ask));
        if (!waiting) return false;
        this.waiting.delete(String(args.ask));
        waiting(yes);
        return true;
    }
}
