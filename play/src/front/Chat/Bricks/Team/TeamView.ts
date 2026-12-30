import { readable, writable, type Readable } from "svelte/store";
import { z } from "zod";

export const teamAccess = z.object({
    botId: z.string().min(1),
    part: z.enum(["runs", "uses"]),
    holder: z.boolean(),
});

export type TeamPanel = "notes" | "apps";
export const teamPanel = writable<{ id: string; page: TeamPanel; appId?: string } | undefined>();

type View<T> = { data?: T; busy?: boolean; failed?: boolean; removed?: boolean };
export type TeamView<T, A> = Readable<View<T>> & {
    refresh: () => void;
    submit: (action: A) => Promise<T | undefined>;
};

/**
 * Only keep the team's data while the surface is open. A late read cannot put back the last role,
 * an earlier revision or an old account's data. Every write is authorized again by Orbit.
 */
export function teamView<T extends z.infer<typeof teamAccess>, A>(
    id: string,
    read: (action?: A) => Promise<unknown>,
    parse: (answer: unknown) => T
): TeamView<T, A> {
    let show: ((state: View<T>) => void) | undefined;
    let current: T | undefined;
    let version = 0;
    let writing = false;
    let removed = false;
    const clear = () => {
        current = undefined;
        show?.({});
        version++;
    };

    const refresh = () => {
        if (!show || removed || writing || document.hidden) return;
        void request();
    };

    async function request(action?: A): Promise<T | undefined> {
        if (!show || removed || writing || document.hidden) return;
        const ticket = ++version;
        if (action) {
            writing = true;
            show({ data: current, busy: true });
        }
        return read(action)
            .then(parse)
            .then((value) => {
                if (ticket !== version) return undefined;
                if (value.botId !== id) throw new Error("Unexpected Brick");
                current = value;
                show?.({ data: value });
                return value;
            })
            .catch((error: unknown) => {
                if (ticket !== version) return undefined;
                const status = (error as { status?: unknown } | null)?.status;
                current = undefined;
                removed = status === 401 || status === 403 || status === 404;
                show?.({ removed, failed: !removed });
                if (status === 409 && action) version++;
                return undefined;
            })
            .finally(() => {
                if (action) {
                    writing = false;
                    if (ticket !== version) refresh();
                }
            });
    }

    const view = readable<View<T>>({}, (set) => {
        show = set;
        removed = false;
        const visible = () => (document.hidden ? clear() : refresh());
        window.addEventListener("focus", refresh);
        document.addEventListener("visibilitychange", visible);
        const poll = window.setInterval(refresh, 8000);
        refresh();
        return () => {
            clear();
            show = undefined;
            window.clearInterval(poll);
            window.removeEventListener("focus", refresh);
            document.removeEventListener("visibilitychange", visible);
        };
    });
    return { subscribe: view.subscribe, submit: request, refresh };
}
