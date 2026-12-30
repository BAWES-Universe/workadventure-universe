import { z } from "zod";
import { botApiService } from "../../../external-modules/bots/services/BotApiService";
import { signInInPopup } from "../Apps/Reconnect";
import { teamAccess, teamView } from "./TeamView";

const provider = z.object({ key: z.string().min(1), name: z.string().min(1) });
export const postModes = ["rightAway", "asksFirst", "off"] as const;
const app = provider.extend({
    id: z.string().min(1),
    account: z.string(),
    signedInBy: z.string().nullable(),
    mine: z.boolean(),
    needsSignIn: z.boolean(),
    post: z.enum(postModes),
    canPost: z.boolean().optional(),
});
const view = teamAccess.extend({ apps: z.array(app), available: z.array(provider) });
type Manage = { action: "policy"; id: string; post: (typeof postModes)[number] } | { action: "disconnect"; id: string };
export type TeamAppAction =
    | Manage
    | { action: "connect"; key: string; id?: string; confirmed: true; returnUrl: string };

export function teamApps(id: string) {
    return teamView<z.infer<typeof view>, Manage>(
        id,
        (action) => botApiService.teamApps(id, action),
        (answer) => view.parse(answer)
    );
}

/** Called only on the tap below the team warning. A provider return cannot mark the account connected.
 * Only a fresh GET from Orbit, after it verifies the account, can do that. */
export async function signIntoTeamApp(brickId: string, key: string, id: string | undefined, signal: AbortSignal) {
    let started = false;
    const authorize = async () => {
        started = true;
        const result = await botApiService.teamApps(brickId, {
            action: "connect",
            key,
            ...(id ? { id } : {}),
            confirmed: true,
            returnUrl: window.location.href.split("?")[0].split("#")[0],
        });
        const response = view.extend({ url: z.string().url() }).parse(result);
        if (response.botId !== brickId || response.part !== "runs" || new URL(response.url).protocol !== "https:") {
            throw new Error("Unexpected sign-in response");
        }
        return response.url;
    };
    const result = await signInInPopup(key, { teamAuthorize: authorize, signal });
    // A blocked popup has not yet made a sign-in request. Use this tab, and never start a second one.
    if (result === "blocked" && !started && !signal.aborted) {
        const url = await authorize();
        if (!signal.aborted) window.location.assign(url);
        return;
    }
    if (result === "blocked") throw new Error("Sign-in unavailable");
}
