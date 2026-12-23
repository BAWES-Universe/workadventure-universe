import { replaceKey } from "../Bricks/Apps/KeyForm";
import { reconnectApp } from "../Bricks/Apps/Reconnect";
import { openBotPage } from "../../external-modules/bots/index";
import { reconnectBotServer } from "../../external-modules/bots/services/reconnectServer";
import type { ToolSignInLost } from "./BotToolSignIn";

/**
 * Signs one lost connection of a bot in again, where that is done for its kind: "done" when it was signed in, "stopped" when
 * the person closed the window, "blocked" when the window or the form could not open, "elsewhere" when a page of its own is
 * open for it now. Call it straight from the tap, so the browser doesn't block the window.
 */
export async function signInAgain(
    botId: string,
    lost: ToolSignInLost
): Promise<"done" | "stopped" | "blocked" | "noForm" | "elsewhere"> {
    if (lost.kind !== "oauth") {
        // An App's pasted key is replaced where the Apps page replaces it, never through a sign-in window
        if (lost.connectionId) return (await replaceKey(lost.connectionId)) ? "elsewhere" : "noForm";
        // A pasted key or token of the bot's own server is typed on the server's own page
        openBotPage(botId);
        return "elsewhere";
    }
    // An App's own sign-in, the one the Apps page has (it also knows GitHub and the ready-made Apps); otherwise the bot's server
    if (lost.connectionId) return reconnectApp(lost.connectionId);
    const result = await reconnectBotServer(botId, lost.serverId);
    return result === "cancelled" ? "stopped" : result;
}
