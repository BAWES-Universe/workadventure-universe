import { NAME_MAX } from "../../external-modules/bots/roomBricksModel";
import { firstChatWelcome } from "../../../i18n/brickFirstChat";
import type { BotAsk } from "../Bots/BotAsk";
import type { AppOffer, BrickCard } from "./Brick";
import type { BrickComputerView } from "./Computer/BrickComputer";
import { STARTER_APPS } from "./BrickHello";

/** Only a signed-in owner's empty direct room with their first (default) Brick, never a pending room, a guest, another Brick, or a Brick that has its own hello. */
export function firstChatBrick(
    brick: BrickCard | undefined,
    empty: boolean,
    direct: boolean,
    peers: number,
    ready: boolean
): BrickCard | undefined {
    return brick?.enabled && brick.isDefault && !brick.hello?.trim() && empty && direct && peers === 1 && ready
        ? brick
        : undefined;
}

export const asksForName = (brick: BrickCard) => brick.isDefault && brick.name === "Brick";
export function cleanFirstName(name: string): string | undefined {
    const trimmed = name.trim();
    return trimmed && trimmed.length <= NAME_MAX ? trimmed : undefined;
}

/** The Apps starter is replaced by the inline rows. Keep the existing action identifiers and their handlers. */
export function firstChatStarters(card: BotAsk, locale: string): BotAsk {
    const ar = firstChatWelcome(locale);
    const choices = (card.question?.choices ?? [])
        .filter((choice) => choice.id !== STARTER_APPS)
        .map((choice) => {
            const id = choice.id;
            return ar && (id === "ideas" || id === "goal" || id === "make") ? { id, ...ar[id] } : choice;
        });
    return { ...card, title: ar?.title ?? card.title, question: { multiple: false, choices } };
}

// The owner computer read is independent of the AI key. Merely being able to give a computer is insufficient.
export const hasComputer = (computer?: Pick<BrickComputerView, "on" | "available">) =>
    computer?.available === true && computer.on === true;

export interface FirstApp {
    offer: AppOffer;
    kind: "email" | "calendar" | "other";
}

function kindOf(key: string, name: string): FirstApp["kind"] {
    const words = (key + " " + name).toLowerCase();
    if (/calendar|تقويم/.test(words)) return "calendar";
    if (/\b(?:e-?mail|gmail|outlook|inbox)\b|البريد/.test(words)) return "email";
    return "other";
}

/** Orbit supplies the same owner-filtered offers as offer_app. No installed, disabled or imaginary Apps are added here. */
export function firstApps(answer: unknown): { rows: FirstApp[]; hasApps: boolean } {
    const apps = (answer as { apps?: unknown } | null)?.apps;
    const offered = new Map<string, FirstApp>();
    if (Array.isArray(apps)) {
        for (const app of apps) {
            if (
                !app ||
                app.usable !== false ||
                typeof app.connected !== "boolean" ||
                (app.kind !== "listed" && app.kind !== "readyMade") ||
                typeof app.name !== "string" ||
                !app.name.trim() ||
                typeof app.key !== "string" ||
                !app.key.trim() ||
                offered.has(app.key) ||
                (app.connected && (typeof app.connectionId !== "string" || !app.connectionId.trim()))
            )
                continue;
            const offer: AppOffer = {
                app: app.key,
                name: app.name.trim(),
                connectKind: app.kind,
                state: app.connected ? "connected" : "new",
                connectionId: app.connected ? app.connectionId : null,
                topic: "",
                ask: "",
                asked: true,
                other: null,
            };
            offered.set(app.key, { offer, kind: kindOf(offer.app, offer.name) });
        }
    }
    const all = [...offered.values()];
    const email = all.find((row) => row.kind === "email");
    const calendar = all.find((row) => row.kind === "calendar");
    const rows = [email, calendar, ...all.filter((row) => row !== email && row !== calendar)]
        .filter((row): row is FirstApp => !!row)
        .slice(0, 2);
    return { rows, hasApps: rows.length > 0 || (answer as { hasApps?: unknown } | null)?.hasApps === true };
}
