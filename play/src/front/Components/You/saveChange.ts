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

/**
 * Shows the change to the others here and on the player's own screen. False when the server could not.
 * stillTheirs: asked once the answer is in, whether the device may still keep the change (see samePersonAsNow).
 */
async function show(change: Change, stillTheirs: () => boolean = () => true): Promise<boolean> {
    try {
        const scene = gameManager.getCurrentGameScene();
        const shown = await scene.connection?.changeAppearance(change);
        if (!shown) return false;
        scene.applyOwnAppearance(change, shown, stillTheirs());
        return true;
    } catch (error) {
        console.warn("The change could not be shown to the room", error);
        return false;
    }
}

/**
 * Asks later whether the same person is still here: a sign-out, or a sign-in in another tab, can come while a change is
 * on its way. Read from the device, which is what the tabs share.
 */
function samePersonAsNow(): () => boolean {
    const who = () => `${localUserStore.getLocalUser()?.uuid} ${localUserStore.storedTokenIsAccounts()}`;
    const before = who();
    return () => who() === before;
}

export async function changeName(name: string): Promise<ChangeOutcome> {
    const stillTheirs = samePersonAsNow();
    const saved = await connectionManager.saveAccountName(name);
    if (saved === "failed") return "failed";
    if (await show({ name }, stillTheirs)) return "saved";
    if (saved !== "saved") return "failed";
    // On the account but not shown here: the device keeps it too, so that joining again does not bring the old one back
    gameManager.setPlayerName(name);
    if (stillTheirs()) localUserStore.setName(name, localUserStore.isLogged());
    return "notShown";
}

/** A guest has nothing kept on a server: when the room cannot be shown a change, nothing has changed. */
function hasAccountToSaveTo(): boolean {
    return localUserStore.isLogged() && Boolean(hasCapability("api/save-textures"));
}

export async function changeAvatar(textureIds: string[]): Promise<ChangeOutcome> {
    const stillTheirs = samePersonAsNow();
    const saved = await connectionManager.saveTextures(textureIds);
    if (saved !== "saved") return saved;
    if (await show({ characterTextureIds: textureIds }, stillTheirs)) return "saved";
    if (!hasAccountToSaveTo()) return "failed";
    gameManager.setCharacterTextureIds(textureIds, stillTheirs());
    return "notShown";
}

export async function changeCompanion(textureId: string | null): Promise<ChangeOutcome> {
    const stillTheirs = samePersonAsNow();
    const saved = await connectionManager.saveCompanionTexture(textureId);
    if (saved !== "saved") return saved;
    if (await show({ companionTextureId: textureId ?? "" }, stillTheirs)) return "saved";
    if (!hasAccountToSaveTo()) return "failed";
    // For this page only: the account has it, and the device's own copy would stay for whoever uses it next
    gameManager.setCompanionTextureId(textureId);
    return "notShown";
}
