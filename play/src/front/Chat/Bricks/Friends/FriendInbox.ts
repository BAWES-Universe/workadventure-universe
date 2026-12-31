import { get, readable } from "svelte/store";
import { botApiService } from "../../../external-modules/bots/services/BotApiService";
import { userIsConnected } from "../../../Stores/MenuStore";
import { runFriendAction } from "../../Components/UserList/FriendActions";
import { overview, type Command, type Overview } from "./FriendAsk";

// One quick follow-up after something changed, at the default interval for a person deciding on another device
// (https://www.rfc-editor.org/rfc/rfc8628#section-3.5), then once a minute as GitHub's Events API is checked
// (https://docs.github.com/en/rest/activity/events), and at once on return.
const QUICK_MS = 5000;
const POLL_MS = 60_000;

type View = { data?: Overview; offline?: boolean };
let reload: () => Promise<void> = () => Promise.resolve();
let account = 0;

/** Something just changed, such as a new notice in a chat: read at once. Several at the same moment read once. */
export let friendNews: () => void = () => {};

/** One reader shared by every visible card and sheet. A missing second route means Orbit is still upgrading. */
export const friendInbox = readable<View>({}, (set) => {
    let epoch = 0;
    let current: Overview | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let quick = true;
    const clear = () => {
        quick = true;
        account++;
        epoch++;
        clearTimeout(timer);
        current = undefined;
        set({});
    };
    const read = async () => {
        clearTimeout(timer);
        const turn = ++epoch;
        if (!get(userIsConnected) || !botApiService.signedIn || document.hidden) return;
        try {
            const [directory, inbox] = await Promise.all([
                botApiService.friendBricks("connections"),
                botApiService.friendBricks("asks"),
            ]);
            if (turn !== epoch) return;
            current = overview(directory, inbox);
            set({ data: current });
        } catch (error) {
            if (turn !== epoch) return;
            if ((error as { status?: number })?.status === 404) {
                current = undefined;
                set({});
            } else {
                set({ data: current, offline: true });
            }
        } finally {
            if (turn === epoch) schedule();
        }
    };
    const schedule = () => {
        timer = setTimeout(() => void read(), quick ? QUICK_MS : POLL_MS);
        quick = false;
    };
    const changed = () => {
        quick = true;
        return read();
    };
    reload = changed;
    friendNews = () => {
        // Before the first answer, the first read is already on its way
        if (!current) return;
        quick = true;
        clearTimeout(timer);
        timer = setTimeout(() => void read(), 0);
    };
    const leave = botApiService.onIdentityChange(clear);
    const initialized = botApiService.onInitialize(() => void read());
    const visibility = () => void changed();
    document.addEventListener("visibilitychange", visibility);
    const connected = userIsConnected.subscribe((now) => {
        if (!now) clear();
        else void read();
    });
    return () => {
        document.removeEventListener("visibilitychange", visibility);
        leave();
        initialized();
        connected();
        clear();
        reload = () => Promise.resolve();
        friendNews = () => {};
    };
});

export async function act(data: Overview, command: Command): Promise<boolean> {
    const then = account;
    const view = get(friendInbox);
    if (view.data !== data || view.offline) return false;
    try {
        if (command.action === "block") {
            const connection = data.connections.find((c) => c.id === command.id && c.status === "incoming");
            if (!connection || !(await runFriendAction(connection.friendUuid, connection.friendName ?? "", "block")))
                return false;
        } else if (command.action === "withdraw") {
            await botApiService.friendBricks("connections", { action: "stop", id: command.id });
        } else {
            const connections = ["request", "accept", "refuse", "share", "end"].includes(command.action);
            await botApiService.friendBricks(connections ? "connections" : "asks", command);
        }
        return then === account;
    } catch {
        return false;
    } finally {
        if (then === account) await reload();
    }
}
