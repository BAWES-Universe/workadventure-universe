import { get } from "svelte/store";
import { gameSceneStore } from "../../Stores/GameSceneStore";
import type { CardAction } from "../../Components/ActionsMenu/personCardModel";
import { wokaMenuStore } from "../../Stores/WokaMenuStore";
import { accessFor } from "./CallDoorAccess";
import { callTarget, type CallCheck, withCallTile } from "./CallDoorRules";
import { doorWords } from "./CallDoorWords";
import { checkCall, startCall } from "./PrivateCallStore";
import { IconPhoneCall } from "@wa-icons";

export function cardAccess(uuid: string | undefined, blocked: boolean, actions: readonly CardAction[]) {
    // The existing profile action family, absent from guests, our own account and Bricks.
    const person = actions.some((action) => action.testId === "wokamenu-message-button");
    return accessFor(!blocked && person && !uuid?.startsWith("bot-") ? uuid : undefined);
}

const BUTTON = "wokamenu-private-call";

export function cardTiles(actions: CardAction[], check: CallCheck | undefined, locale: string): readonly CardAction[] {
    const uuid = callTarget(check, false);
    if (!uuid) return actions;
    return withCallTile<CardAction>(actions, {
        id: BUTTON,
        label: doorWords(locale).call,
        icon: IconPhoneCall,
        testId: BUTTON,
    });
}

// For an allowed non-friend, use the address already on their visible Avatar. Orbit resolves it
// again before starting, and never has to disclose an address that was hidden from this caller.
async function callFromAvatar(uuid: string) {
    const scene = get(gameSceneStore);
    if (!scene) return;
    const merger = await scene.userProviderMerger;
    if (scene !== get(gameSceneStore)) return;
    for (const { users } of get(merger.usersByRoomStore).values()) {
        const person = users.find((candidate) => candidate.uuid === uuid && candidate.chatId);
        if (person?.chatId) {
            const checked = await checkCall(person.chatId);
            if (checked?.allowed && checked.targetUuid === uuid && scene === get(gameSceneStore)) {
                startCall(person.chatId);
            }
            return;
        }
    }
    startCall(uuid);
}

export function callFromCard(tile: CardAction, check: CallCheck | undefined, blocked: boolean): boolean {
    if (tile.testId !== BUTTON) return false;
    const uuid = callTarget(check, blocked);
    if (uuid) {
        wokaMenuStore.clear();
        if (check?.isFriend) startCall(uuid);
        else void callFromAvatar(uuid).catch(() => undefined);
    }
    return true;
}
