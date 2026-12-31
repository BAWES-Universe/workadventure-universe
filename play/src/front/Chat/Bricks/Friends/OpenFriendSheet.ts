import { openModal } from "svelte-modals";
import type { Dialog } from "./FriendAsk";
export function openFriendSheet(view: Dialog) {
    // A card is also reachable from the Bricks list, which uses the same sheet.
    import("./FriendSheet.svelte")
        .then(({ default: Sheet }) => openModal(Sheet, { view }))
        .catch((error) => console.error(error));
}
