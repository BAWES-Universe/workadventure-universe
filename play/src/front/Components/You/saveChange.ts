import { connectionManager } from "../../Connection/ConnectionManager";
import type { SaveResult } from "../../Connection/ConnectionManager";
import { localUserStore } from "../../Connection/LocalUserStore";
import { hasCapability } from "../../Connection/Capabilities";
import { gameManager } from "../../Phaser/Game/GameManager";

/**
 * How a change made in the room ended. "failed" and "notAllowed": nothing changed, the player keeps what they had.
 * "notShown": it is kept on their account, but the others here could not be shown it.
 */
export type ChangeOutcome = SaveResult | "notShown";

interface Change {
    name?: string;
    characterTextureIds?: string[];
    companionTextureId?: string;
}

/** Shows the change to the others here and on the player's own screen. False when the server could not. */
async function show(change: Change): Promise<boolean> {
    try {
        const scene = gameManager.getCurrentGameScene();
        const shown = await scene.connection?.changeAppearance(change);
        if (!shown) return false;
        scene.applyOwnAppearance(change, shown);
        return true;
    } catch (error) {
        console.warn("The change could not be shown to the room", error);
        return false;
    }
}

export async function changeName(name: string): Promise<ChangeOutcome> {
    const saved = await connectionManager.saveAccountName(name);
    if (saved === "failed") return "failed";
    if (await show({ name })) return "saved";
    if (saved !== "saved") return "failed";
    // On the account but not shown here: the device keeps it too, so that joining again does not bring the old one back
    gameManager.setPlayerName(name);
    localUserStore.setName(name, localUserStore.isLogged());
    return "notShown";
}

/** A guest has nothing kept on a server: when the room cannot be shown a change, nothing has changed. */
function hasAccountToSaveTo(): boolean {
    return localUserStore.isLogged() && Boolean(hasCapability("api/save-textures"));
}

export async function changeAvatar(textureIds: string[]): Promise<ChangeOutcome> {
    const saved = await connectionManager.saveTextures(textureIds);
    if (saved !== "saved") return saved;
    if (await show({ characterTextureIds: textureIds })) return "saved";
    if (!hasAccountToSaveTo()) return "failed";
    gameManager.setCharacterTextureIds(textureIds);
    return "notShown";
}

export async function changeCompanion(textureId: string | null): Promise<ChangeOutcome> {
    const saved = await connectionManager.saveCompanionTexture(textureId);
    if (saved !== "saved") return saved;
    if (await show({ companionTextureId: textureId ?? "" })) return "saved";
    if (!hasAccountToSaveTo()) return "failed";
    localUserStore.setCompanionTextureId(textureId);
    gameManager.setCompanionTextureId(textureId);
    return "notShown";
}
