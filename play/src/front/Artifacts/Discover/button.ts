import { derived, get } from "svelte/store";
import type { Readable } from "svelte/store";
import { analyticsClient } from "../../Administration/AnalyticsClient";
import { DESKTOP_LAYOUT_MIN_WIDTH } from "../../Stores/BarInViewStore";
import { broadcastPanelOpenStore } from "../../Stores/BroadcastStore";
import { chatVisibilityStore } from "../../Stores/ChatStore";
import {
    activeCoWebsiteStore,
    coWebsites,
    fullScreenCowebsite,
    openHereFloatsStore,
    windowSize,
} from "../../Stores/CoWebsiteStore";
import { menuVisiblilityStore, openedMenuStore } from "../../Stores/MenuStore";
import { modalVisibilityStore, roomListVisibilityStore } from "../../Stores/ModalStore";
import { openHereTuckedStore, sideWindowInFrontStore } from "../../Stores/SideWindowInFrontStore";
import { windowInFrontStore } from "../../Stores/WindowInFrontStore";
import { YourArtifactsCoWebsite } from "../../WebRtc/CoWebsite/YourArtifactsCoWebsite";
import { openArtifactsWindow } from "../openYourArtifacts";
import { inDiscover, openDiscover } from "./open";

/** Discover is what the person is looking at: the window is up, on Discover, with nothing over it. */
const inFront = () =>
    derived(
        [
            inDiscover,
            coWebsites,
            activeCoWebsiteStore,
            openHereFloatsStore,
            openHereTuckedStore,
            modalVisibilityStore,
            sideWindowInFrontStore,
            roomListVisibilityStore,
            menuVisiblilityStore,
            broadcastPanelOpenStore,
            chatVisibilityStore,
            windowInFrontStore,
            windowSize,
            fullScreenCowebsite,
        ],
        ([
            $inDiscover,
            $coWebsites,
            $active,
            $floats,
            $tucked,
            $modal,
            $sideInFront,
            $roomList,
            $settings,
            $broadcast,
            $chat,
            $windowInFront,
            $size,
            $expanded,
        ]) => {
            if (!$inDiscover || !($active instanceof YourArtifactsCoWebsite) || !$coWebsites.includes($active))
                return false;
            if ($roomList || $settings || $broadcast || ($modal && $sideInFront === "orbit")) return false;
            // On an upright phone the window is a sheet: tucked away, or under the chat whenever the chat is open.
            if (!$floats) return !$tucked && !$chat;
            // Elsewhere the chat covers it only where the two overlap.
            const overlap = $expanded || $size.width < DESKTOP_LAYOUT_MIN_WIDTH;
            return !($chat && $windowInFront === "chat" && overlap);
        }
    );

// Built on first use: the bar's menu store imports the pill that imports this file, so the stores it reads are not all
// there while this file is first evaluated.
let built: Readable<boolean> | undefined;
export const discoverInFrontStore: Readable<boolean> = {
    subscribe: (run, invalidate) => (built ??= inFront()).subscribe(run, invalidate),
};

/**
 * The Discover button (the bar's pill, the phone's side column). Opens Discover, or brings it back in front as it was
 * left; pressed while it is in front, it closes it, as the Rooms button does with its list.
 */
export function toggleDiscover(): void {
    openedMenuStore.closeAll();
    const open = get(coWebsites).find((coWebsite) => coWebsite instanceof YourArtifactsCoWebsite);
    if (open && get(discoverInFrontStore)) {
        coWebsites.remove(open);
        return;
    }
    analyticsClient.openedDiscover();
    // Whatever would cover the window goes.
    roomListVisibilityStore.set(false);
    menuVisiblilityStore.set(false);
    broadcastPanelOpenStore.set(false);
    // Still on Discover behind something: back in front with its search and place kept.
    if (open && get(inDiscover)) openArtifactsWindow();
    else openDiscover();
}
