import type {
    MeetGuestView,
    MeetHostView,
    MeetKnockAnswer,
    MeetLinkView,
} from "@workadventure/shared-utils/src/Meet/meet";
import { MEET_API_PREFIX } from "@workadventure/shared-utils/src/Meet/meet";

export class MeetApiError extends Error {
    constructor(public readonly status: number, public readonly reason: string | undefined) {
        super(`Meet request failed (${status}${reason ? `, ${reason}` : ""})`);
        this.name = "MeetApiError";
    }
}

/** The pusher's routes for calls joined from a link. `token` is the host's sign-in token; a guest has none. */
export function createMeetApi(baseUrl: string, token?: () => string | null, send: typeof fetch = fetch) {
    async function post<T>(path: string, body: object): Promise<T> {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        const auth = token?.();
        if (auth) headers.Authorization = auth;
        const response = await send(new URL(`${MEET_API_PREFIX}${path}`, baseUrl).toString(), {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            credentials: "omit",
        });
        const answer = (await response.json().catch(() => undefined)) as { error?: string } | undefined;
        if (!response.ok) throw new MeetApiError(response.status, answer?.error);
        return answer as T;
    }

    return {
        link: (code: string) => post<MeetLinkView>("link", { code }),
        knock: (code: string, name: string | undefined, secret: string | undefined) =>
            post<MeetKnockAnswer>("knock", { code, name, secret }),
        guest: (code: string, secret: string, epoch: number | undefined) =>
            post<MeetGuestView>("guest", { code, secret, epoch }),
        leave: (code: string, secret: string) => post<unknown>("leave", { code, secret }),
        create: () => post<{ code: string; expiresAt: number; created: boolean }>("host/create", {}),
        hostState: (code: string, epoch: number | undefined) => post<MeetHostView>("host/state", { code, epoch }),
        admit: (code: string, guestId: string) => post<unknown>("host/admit", { code, guestId }),
        decline: (code: string, guestId: string) => post<unknown>("host/decline", { code, guestId }),
        declineAll: (code: string) => post<unknown>("host/decline-all", { code }),
        remove: (code: string, guestId: string) => post<unknown>("host/remove", { code, guestId }),
        end: (code: string) => post<unknown>("host/end", { code }),
    };
}

export type MeetApi = ReturnType<typeof createMeetApi>;
