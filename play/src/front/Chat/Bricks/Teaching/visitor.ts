import { readable } from "svelte/store";
import { botApiService } from "../../../external-modules/bots/services/BotApiService";

const phrases = {
    app: ["Made an app for ", "صنع تطبيقًا لـ"],
    page: ["Made a page for ", "أنشأ صفحة لـ"],
    markdown: ["Wrote a document for ", "كتب مستندًا لـ"],
    svg: ["Drew a picture for ", "رسم صورة لـ"],
};

export interface Offer {
    id: string;
    artifactId: string;
    kind: keyof typeof phrases;
    brick: string;
    owner: string;
    person: string;
    thanked: boolean;
}
type Tap = "thank" | "undo" | "dismiss";
export type VisitorReceipt = Offer & { tap(action: Tap): Promise<boolean> };

export function visitorLine(offer: Offer, arabic: boolean) {
    return phrases[offer.kind][arabic ? 1 : 0] + offer.person;
}

function receipt(value: unknown): value is Offer {
    if (!value || typeof value !== "object") return false;
    const item = value as Partial<Offer>;
    return (
        [item.id, item.artifactId, item.brick, item.owner, item.person].every(
            (v) => typeof v === "string" && !!v.trim()
        ) &&
        typeof item.kind === "string" &&
        Object.prototype.hasOwnProperty.call(phrases, item.kind) &&
        typeof item.thanked === "boolean"
    );
}

type Message = { id: string; isMyMessage?: boolean; artifact?: { id: string } };

// A single request per timeline. A forwarded, forged or repeated Matrix card gives nobody
// access to a receipt. Only the signed-in person's inbox supplies an id or a line.
export function visitorInbox(botId: string | undefined, messages: readonly Message[]) {
    const places = new Map<string, string>();
    if (botId) for (const m of messages) if (m.artifact && !m.isMyMessage) places.set(m.artifact.id, m.id);
    return readable(new Map<string, VisitorReceipt>(), (publish) => {
        if (!botId || !places.size) return;
        let active = true;
        let awaitingDelivery = true;
        let busy = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let current = new Map<string, VisitorReceipt>();

        function draw(next: Map<string, VisitorReceipt>) {
            current = next;
            publish(next);
        }
        function stop() {
            active = false;
            clearTimeout(timer);
            draw(new Map());
        }
        const off = botApiService.onIdentityChange(stop);
        const schedule = () => {
            if (!active) return;
            clearTimeout(timer);
            // A completed request can race its delivery receipt. Follow the GitHub Events API
            // polling example, then wake immediately on a new artifact or a return to the tab.
            // https://docs.github.com/en/rest/activity/events#list-public-events
            // The first follow-up for a just-delivered card uses the standard pending
            // approval interval. https://www.rfc-editor.org/rfc/rfc8628#section-3.5
            timer = setTimeout(() => void read(), awaitingDelivery ? 5_000 : 60_000);
            awaitingDelivery = false;
        };
        async function read() {
            if (!active || busy || document.hidden || !botId) return;
            busy = true;
            try {
                const result = (await botApiService.visitorThanks(botId)) as { offers?: unknown };
                if (!active) return;
                const next = new Map<string, VisitorReceipt>();
                if (Array.isArray(result?.offers))
                    for (const candidate of result.offers as unknown[]) {
                        if (!receipt(candidate)) continue;
                        const id = places.get(candidate.artifactId);
                        if (!id) continue;
                        const line: VisitorReceipt = {
                            ...candidate,
                            tap: async (action) => {
                                if (!active || current.get(id) !== line || busy || !botId) return false;
                                busy = true;
                                const { brick, owner, person } = candidate;
                                try {
                                    const response = (await botApiService.visitorThanks(botId, {
                                        id: candidate.id,
                                        action,
                                        ...(action === "thank" ? { preview: { brick, owner, person } } : {}),
                                    })) as { ok?: unknown };
                                    return active && response?.ok === true;
                                } catch {
                                    return false;
                                } finally {
                                    busy = false;
                                    void read();
                                }
                            },
                        };
                        next.set(id, line);
                    }
                draw(next);
            } catch {
                // An older Orbit has no route. Drop stale answers, including all names.
                if (active) draw(new Map());
            } finally {
                busy = false;
                schedule();
            }
        }
        const visible = () => {
            if (!document.hidden) void read();
        };
        document.addEventListener("visibilitychange", visible);
        void read();
        return () => {
            off();
            document.removeEventListener("visibilitychange", visible);
            stop();
        };
    });
}
