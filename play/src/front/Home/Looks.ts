import { derived, get } from "svelte/store";
import type { CompanionTexture } from "@workadventure/messages";
import { CompanionTextureCollection } from "@workadventure/messages";
import LL from "../../i18n/i18n-svelte";
import { analyticsClient } from "../Administration/AnalyticsClient";
import { getWokaTextureUrl } from "../Components/Woka/WokaData";
import type { SaveResult } from "../Connection/ConnectionManager";
import { connectionManager } from "../Connection/ConnectionManager";
import { localUserStore } from "../Connection/LocalUserStore";
import { areCharacterTexturesValid } from "../Connection/LocalUserUtils";
import { gameManager } from "../Phaser/Game/GameManager";
import { closeHomeSheet } from "./HomeSheets";
import { homeToastStore } from "./HomeToast";

/** How you look to others: your name, your avatar and who comes along. Each is saved first, and shows once it is. */

// Everyone in the room sees it after you joined it again, looking in or walked in as before. Before the first room it
// shows on the page it was opened from.
function shown(said: string): void {
    closeHomeSheet();
    if (!gameManager.canResumeGame) return;
    homeToastStore.show(said);
    gameManager.rejoinCurrentRoom();
}

export async function changeName(name: string): Promise<void> {
    analyticsClient.validationName();
    await connectionManager.saveName(name);
    gameManager.setPlayerName(name);
    // Also kept on this device, signed in or not: a device that kept an older name showed it again (#1192).
    localUserStore.setName(name, localUserStore.isLogged());
    shown(get(LL).home.looks.nameSaved({ name }));
}

export async function wearAvatar(textures: string[]): Promise<SaveResult> {
    if (!areCharacterTexturesValid(textures)) return "failed";
    analyticsClient.validationWoka("SelectWoka");
    const result = await connectionManager.saveTextures(textures);
    if (result !== "saved") return result;
    gameManager.setCharacterTextureIds(textures);
    shown(get(LL).home.looks.avatarSaved());
    return result;
}

export async function bringCompanion(id: string | null): Promise<SaveResult> {
    if (id !== null) analyticsClient.selectCompanion();
    const result = await connectionManager.saveCompanionTexture(id);
    if (result !== "saved") return result;
    localUserStore.setCompanionTextureId(id);
    gameManager.setCompanionTextureId(id);
    shown(id === null ? get(LL).home.looks.companionStays() : get(LL).home.looks.companionSaved());
    return result;
}

/** Who can come along in the room on screen. */
export async function readCompanions(): Promise<CompanionTextureCollection[]> {
    const room = encodeURIComponent(gameManager.currentMapRoom.href);
    const response = await fetch(getWokaTextureUrl(`companion/list?roomUrl=${room}`), {
        headers: { Authorization: localUserStore.getAuthToken() ?? "" },
        credentials: "include",
    });
    if (!response.ok) throw new Error(`Could not read the companions: ${response.status}`);
    return CompanionTextureCollection.array()
        .parse(await response.json())
        .filter((collection) => collection.textures.length > 0);
}

/** The ones that come with Universe are files with a number: they get a name one can say. */
export const companionNameStore = derived(LL, ($LL) => ({ id, name }: CompanionTexture): string => {
    const known: Record<string, () => string> = $LL.home.looks.companions;
    return known[id]?.() ?? name;
});
