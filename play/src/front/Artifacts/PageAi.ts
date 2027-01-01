import { writable } from "svelte/store";
import type { Readable } from "svelte/store";
import { aiOnArtifact } from "./ArtifactApi";
import type { ArtifactAi, ArtifactAiRequest, ArtifactChat } from "./ArtifactApi";

/**
 * The bridge between a page with an AI job (item 45) and Universe, inside the game's artifact window. The page runs in a locked frame:
 *
 *   page → window   { universe: "use-ai", request, session, inputs: { name: value } }   one use
 *   page → window   { universe: "use-ai", request, session, check: true }               asked on load: may it offer its button
 *   window → page   { universe: "ai-result", status, request, session, text? }
 *
 * Statuses: ok (with the text), ready, used_up, off, failed, busy. The page sends only the values: the job, what it runs on and every
 * limit are on the server, and the page holds no key. Only the frame of this window is listened to, and only the document that asked
 * hears the answer. Orbit's public page speaks exactly the same (its `page-ai-host`).
 */
const PLAIN_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Where the page's AI job stands for this person. `none` also covers a server with no AI for pages. */
export type PageAiView = Pick<ArtifactAi, "owner"> & {
    state: "none" | "waiting" | "on" | "stopped";
    usedUp: boolean;
    makerOut: boolean;
    makersServer: boolean;
};

export const NO_PAGE_AI: PageAiView = { state: "none", usedUp: false, makerOut: false, makersServer: false };

export type PageAiOwnerOutcome = "ok" | "changed" | "failed";

export interface PageAiOptions {
    artifactId: string;
    chat: () => ArtifactChat | undefined;
    /** The window of the artifact's frame, as it is now: a message from any other window is ignored. */
    frame: () => Window | null | undefined;
    ask?: typeof aiOnArtifact;
}

export interface PageAi {
    view: Readable<PageAiView>;
    onMessage: (event: MessageEvent) => void;
    /** Reads where the job stands (when the window opens a page, and again after a use). */
    load: () => Promise<PageAiView>;
    /** The owner's yes to the job they were shown (`hash`), with what it runs on and their numbers. */
    approve: (approval: NonNullable<ArtifactAiRequest["approve"]>) => Promise<PageAiOwnerOutcome>;
    stop: () => Promise<PageAiOwnerOutcome>;
    destroy: () => void;
}

const viewOf = (answer: ArtifactAi): PageAiView => ({
    state: answer.state === "waiting" || answer.state === "on" || answer.state === "stopped" ? answer.state : "none",
    usedUp: answer.usedUp === true,
    makerOut: answer.makerOut === true,
    makersServer: answer.makersServer === true,
    ...(answer.owner ? { owner: answer.owner } : {}),
});

/** Only plain named values of a sensible size are sent on; the server checks them against the job itself. */
function plainInputs(raw: unknown): Record<string, string | number> | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const entries = Object.entries(raw as Record<string, unknown>);
    if (entries.length === 0 || entries.length > 8) return undefined;
    for (const [name, value] of entries) {
        if (name.length > 40) return undefined;
        if (typeof value === "string" ? value.length > 4_000 : !Number.isFinite(value)) return undefined;
    }
    return Object.fromEntries(entries) as Record<string, string | number>;
}

export function pageAi(options: PageAiOptions): PageAi {
    // Looked up at the call, so a window that never meets a page with AI needs nothing of it
    const ask: typeof aiOnArtifact = options.ask ?? ((...args) => aiOnArtifact(...args));
    const view = writable<PageAiView>(NO_PAGE_AI);
    let current = NO_PAGE_AI;
    let destroyed = false;
    // The use on its way: one at a time
    let running: Promise<void> | undefined;
    // Only the answer to the newest look is kept
    let looks = 0;
    let looked: Promise<PageAiView> | undefined;

    const show = (next: PageAiView) => {
        current = next;
        view.set(next);
    };

    const load = async (): Promise<PageAiView> => {
        const mine = ++looks;
        try {
            const answer = await ask(options.artifactId, options.chat(), {});
            if (!destroyed && mine === looks) show(viewOf(answer));
        } catch (error) {
            // What was known stays; a use asks again and the server decides
            console.warn("Could not look at the AI of a page", error);
        }
        return current;
    };

    const useOnce = async (inputs: Record<string, string | number>, tell: (status: string, text?: string) => void) => {
        try {
            // The line they were shown goes with what they typed
            await (looked ?? (looked = load()));
            if (destroyed) return;
            if (current.state !== "on") return tell("off");
            if (current.usedUp) return tell("used_up");
            const used = await ask(options.artifactId, options.chat(), {
                inputs,
                toldMakersServer: current.makersServer,
            });
            if (used.status === "ok" && typeof used.text === "string") tell("ok", used.text);
            else tell(used.status === "used_up" || used.status === "off" ? used.status : "failed");
        } catch (error) {
            console.warn("Could not use the AI of a page", error);
            tell("failed");
        }
    };

    const answer = async (
        frame: Window,
        request: string,
        session: string,
        data: { check?: unknown; inputs?: unknown }
    ) => {
        // To the window that asked, while it is still this artifact's frame; the page ignores another document's session
        const tell = (status: string, text?: string) => {
            if (destroyed || options.frame() !== frame) return;
            frame.postMessage(
                { universe: "ai-result", status, request, session, ...(text === undefined ? {} : { text }) },
                "*"
            );
        };
        if (data.check === true) {
            const now = await load();
            tell(now.state !== "on" ? "off" : now.usedUp ? "used_up" : "ready");
            return;
        }
        if (running) return tell("busy");
        const inputs = plainInputs(data.inputs);
        if (!inputs) return tell("failed");
        running = useOnce(inputs, tell).finally(() => {
            running = undefined;
        });
        await running;
        // The line under the page says when that was the last one
        if (!destroyed) await load();
    };

    const onMessage = (event: MessageEvent) => {
        const frame = options.frame();
        if (destroyed || !frame || event.source !== frame) return;
        const data = event.data as
            | { universe?: unknown; request?: unknown; session?: unknown; check?: unknown; inputs?: unknown }
            | null
            | undefined;
        if (!data || typeof data !== "object" || data.universe !== "use-ai") return;
        const { request, session } = data;
        if (typeof request !== "string" || !PLAIN_ID.test(request)) return;
        if (typeof session !== "string" || !PLAIN_ID.test(session)) return;
        void answer(frame, request, session, data);
    };

    const change = async (request: ArtifactAiRequest): Promise<PageAiOwnerOutcome> => {
        const mine = ++looks;
        try {
            const next = await ask(options.artifactId, options.chat(), request);
            if (!destroyed && mine === looks) show(viewOf(next));
            return "ok";
        } catch (error) {
            console.warn("Could not change the AI of a page", error);
            if ((error as { code?: unknown }).code === "changed") {
                await load();
                return "changed";
            }
            return "failed";
        }
    };

    return {
        view: { subscribe: view.subscribe },
        onMessage,
        load: () => (looked = load()),
        approve: (approval) => change({ approve: approval }),
        stop: () => change({ stop: true }),
        destroy: () => {
            destroyed = true;
        },
    };
}
