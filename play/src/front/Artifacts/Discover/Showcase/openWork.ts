import { get } from "svelte/store";
import type { ShowcaseEntry } from "./api";

/**
 * Opens a members-only entry: a Brick template on its own sheet, anything else in a window beside the map (or brings the
 * open one to the front). The window stores are loaded on use, as for opening a team copy.
 */
export async function openShowcaseWork(
    universeId: string,
    universeName: string,
    entry: ShowcaseEntry,
    maker: string
): Promise<void> {
    if (entry.kind === "brick_template") {
        const { openTemplateSheet } = await import("../../../Chat/Bricks/Templates/OpenTemplates");
        openTemplateSheet(entry.subjectId, { version: entry.newerVersion ?? entry.version });
        return;
    }
    const [{ lowerChatSheet }, stores, { bringOpenHereInFront }, { ShowcaseWorkCoWebsite }] = await Promise.all([
        import("../../../Chat/ChatSheetStore"),
        import("../../../Stores/CoWebsiteStore"),
        import("../../../Stores/SideWindowInFrontStore"),
        import("../../../WebRtc/CoWebsite/ShowcaseWorkCoWebsite"),
    ]);
    const { coWebsites, openedByPersonCoWebsite } = stores;
    lowerChatSheet();
    const summary = { title: entry.title, kind: entry.artifactKind ?? "page", universe: universeName, maker };
    const existing = get(coWebsites).find(
        (coWebsite) => coWebsite instanceof ShowcaseWorkCoWebsite && coWebsite.entryId === entry.entryId
    );
    if (existing instanceof ShowcaseWorkCoWebsite) {
        // A refusal wrote over these
        existing.summary.set(summary);
        existing.version.set(entry.version);
        existing.asked.update((times) => times + 1);
        if (get(coWebsites).length > 1) {
            coWebsites.remove(existing);
            coWebsites.add(existing);
        }
        bringOpenHereInFront();
        return;
    }
    coWebsites.add(
        openedByPersonCoWebsite(new ShowcaseWorkCoWebsite(universeId, entry.entryId, summary, entry.version))
    );
}
