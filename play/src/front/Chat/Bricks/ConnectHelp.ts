import * as Sentry from "@sentry/svelte";
import { get } from "svelte/store";
import { LL } from "../../../i18n/i18n-svelte";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { warningMessageStore } from "../../Stores/ErrorStore";
import { composerWordsRequestStore } from "../Stores/ComposerWordsRequestStore";
import { openBrickChat } from "./BrickChat";
import { loadMyBricks, myBricksStore } from "./MyBricksStore";

async function ask(token: string): Promise<void> {
    const words = await botApiService.getRegisterHelp(token);
    await loadMyBricks();
    const bricks = get(myBricksStore) ?? [];
    const brick = bricks.find((one) => one.isDefault) ?? bricks[0];
    if (!brick) throw new Error("No Brick to ask");
    const room = await openBrickChat(brick.id);
    // Opening can end without a chat and without an error: the person is told, and can start again from the App's page
    if (!room) throw new Error("The Brick's chat did not open");
    composerWordsRequestStore.set({ roomId: room.id, words });
}

/**
 * "Start with {Brick}" on an App's page in Orbit opens the game here: their Brick's chat, with the request in the message box for the
 * person to read and send. Nothing is sent for them.
 */
export function startConnectHelp(token: string): void {
    const run = () => {
        ask(token).catch((error: unknown) => {
            console.error("Could not start the App's set-up with a Brick", error);
            Sentry.captureException(error);
            warningMessageStore.addWarningMessage(get(LL).chat.brick.apps.directory.connectHelpFailed());
        });
    };
    if (botApiService.isInitialized()) return run();
    const stop = botApiService.onInitialize(() => {
        stop();
        run();
    });
}
