import { get } from "svelte/store";
import { coWebsites, openedByPersonCoWebsite } from "../../../Stores/CoWebsiteStore";
import { bringOpenHereInFront } from "../../../Stores/SideWindowInFrontStore";
import { DriveCoWebsite } from "../../../WebRtc/CoWebsite/DriveCoWebsite";
import { lowerChatSheet } from "../../ChatSheetStore";
import { driveView } from "./Drive";

/** Opens the Drive in the window, at its start or at one Brick's files. When it is open already, it comes to the front. */
export function openDrive(botId?: string): void {
    lowerChatSheet();
    driveView.set(botId ? { screen: "brick", botId } : { screen: "home" });
    const existing = get(coWebsites).find((coWebsite) => coWebsite instanceof DriveCoWebsite);
    if (existing) {
        if (get(coWebsites).length > 1) {
            coWebsites.remove(existing);
            coWebsites.add(existing);
        }
        bringOpenHereInFront();
        return;
    }
    coWebsites.add(openedByPersonCoWebsite(new DriveCoWebsite()));
}
