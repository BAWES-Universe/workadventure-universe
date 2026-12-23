import { get } from "svelte/store";
import type { FriendLinkAnswer } from "@workadventure/messages";
import LL from "../../../../i18n/i18n-svelte";
import { ConnectionClosedError } from "../../../Connection/ConnectionClosedError";
import { connectionManager } from "../../../Connection/ConnectionManager";
import { localUserStore } from "../../../Connection/LocalUserStore";
import { rememberFriendLink, takeFriendLink } from "../../../Connection/PendingFriendLink";
import { wokaMenuStore } from "../../../Stores/WokaMenuStore";
import type { Relationship } from "../../Stores/FriendsStore";
import { peopleCardReturn } from "../../Stores/PeopleCardReturnStore";
import { friendMenuAction } from "./FriendMenuAction";
import { createLayerPictures } from "./LayerPictures";
import { IconUserPlus } from "@wa-icons";

/** The card of whoever a friend link belongs to, with Add friend. A guest signs in first, then sees it again. */
export function showFriendLinkCard(card: FriendLinkAnswer, code: string): void {
    const ll = get(LL);
    // On a phone, opened from "Add a friend": the card shows over the map, and closing it comes back.
    peopleCardReturn.tappedPerson(card.uuid);
    wokaMenuStore.initialize(
        card.name,
        -1,
        card.uuid,
        card.visitCardUrl || undefined,
        false,
        createLayerPictures()(card)
    );
    if (!localUserStore.isLogged()) {
        wokaMenuStore.addAction({
            actionName: ll.chat.friends.addFriend(),
            actionIcon: IconUserPlus,
            testId: "friend-link-add",
            callback: () => {
                rememberFriendLink(code);
                connectionManager.goToSignIn();
            },
        });
        return;
    }
    // Friends already: the card says so, and removing a friend is not what a friend link is for.
    if (card.relationship === "friends") return;
    const entry = friendMenuAction(card.relationship as Relationship, card.uuid, card.name, ll);
    if (!entry) return;
    wokaMenuStore.addAction({
        actionName: entry.label,
        actionIcon: entry.icon,
        testId: "friend-link-add",
        callback: entry.act,
    });
}

/** Once in a room: shows the card of the friend link that brought the player here, if one did. */
export async function openPendingFriendLink(connection: {
    queryFriendLink(code: string): Promise<FriendLinkAnswer>;
}): Promise<void> {
    const code = takeFriendLink();
    if (!code) return;
    try {
        const card = await connection.queryFriendLink(code);
        if (card.found && card.relationship !== "self") showFriendLinkCard(card, code);
    } catch (e) {
        // The room's connection closed before the answer: the next room shows it.
        if (e instanceof ConnectionClosedError) rememberFriendLink(code);
        else console.warn("Friend link: could not open it", e);
    }
}
