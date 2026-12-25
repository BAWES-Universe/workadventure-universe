import { derived } from "svelte/store";
import { canOpenOrbit } from "../external-modules/admin-api/index";
import { adminDashboardActivatedStore, adminDashboardPendingStore } from "../Stores/MenuStore";

/**
 * Orbit can be opened here, or is on its way back while the room is joined again: what opens it stays in its place, and
 * opens it once it is back (openOrbitPage).
 */
export const orbitInReachStore = derived(
    [adminDashboardActivatedStore, adminDashboardPendingStore],
    ([$active, $pending]) => $pending || ($active && canOpenOrbit())
);
