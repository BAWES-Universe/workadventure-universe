import { get } from "svelte/store";

/**
 * Opens a team copy in its own window beside the map, or brings the one that is open to the front. The window stores are
 * loaded on use, as for opening any artifact from the gallery: the gallery itself must not pull in the game's screen.
 */
export function openTeamCopy(
    teamId: string,
    itemId: string,
    version?: number,
    summary: { title?: string; kind?: string; latest?: number } = {}
): void {
    void Promise.all([
        import("../../Chat/ChatSheetStore"),
        import("../../Stores/CoWebsiteStore"),
        import("../../Stores/SideWindowInFrontStore"),
        import("../../WebRtc/CoWebsite/TeamCopyCoWebsite"),
    ])
        .then(([{ lowerChatSheet }, stores, { bringOpenHereInFront }, { TeamCopyCoWebsite }]) => {
            const { coWebsites, openedByPersonCoWebsite } = stores;
            lowerChatSheet();
            const existing = get(coWebsites).find(
                (coWebsite) => coWebsite instanceof TeamCopyCoWebsite && coWebsite.itemId === itemId
            );
            if (existing instanceof TeamCopyCoWebsite) {
                existing.version.set(version);
                if (version === undefined && summary.latest) existing.newest.set(summary.latest);
                if (get(coWebsites).length > 1) {
                    coWebsites.remove(existing);
                    coWebsites.add(existing);
                }
                bringOpenHereInFront();
                return;
            }
            const known = { title: summary.title ?? "", kind: summary.kind ?? "", team: "" };
            coWebsites.add(openedByPersonCoWebsite(new TeamCopyCoWebsite(teamId, itemId, known, version)));
        })
        .catch((error) => console.error("Could not open a team copy", error));
}
