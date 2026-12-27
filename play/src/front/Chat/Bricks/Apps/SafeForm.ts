import { canOpenOrbit, openOrbitPage } from "../../../external-modules/admin-api/index";
import type { KeyKind } from "./KeyRemoval";
import { KEY_FORM_LINK, keyFormLinkId, openKeyFormSheet } from "./KeyFormLink";
import { openAppsPage } from "./OpenApps";

/**
 * Where "Safe form" leads, from the warning over the message box: the place a key of that kind is added. The form there
 * opens empty: a key is never carried into it.
 */

/** Orbit's page for adding the key of an AI account */
export const AI_KEY_PAGE = "/admin/you/ai-keys/new";

/** The person's own Brick's direct chat: the only chat where a Brick can make the form for an App. */
export interface OwnBrickChat {
    /** What the Brick said last */
    lastBrickWords: () => string | undefined;
    /** Asks the Brick to ask which App the key is for */
    askWhichApp: () => Promise<void>;
}

/** The form the Brick's words already point at, when its last words offered one. */
export function offeredKeyForm(words: string | undefined): string | undefined {
    const at = words?.lastIndexOf(KEY_FORM_LINK) ?? -1;
    return at < 0 ? undefined : keyFormLinkId(words?.slice(at).match(/^#key-form=[\w-]+/)?.[0]);
}

export function openSafeForm(kind: KeyKind, brick: OwnBrickChat | undefined): void {
    if (kind === "ai" && canOpenOrbit()) {
        openOrbitPage(AI_KEY_PAGE);
        return;
    }
    if (kind === "app" && brick) {
        const offered = offeredKeyForm(brick.lastBrickWords());
        if (offered) {
            openKeyFormSheet(offered);
            return;
        }
        brick.askWhichApp().catch((error) => {
            console.warn("Could not ask the Brick for the key form", error);
            openAppsPage();
        });
        return;
    }
    openAppsPage();
}
