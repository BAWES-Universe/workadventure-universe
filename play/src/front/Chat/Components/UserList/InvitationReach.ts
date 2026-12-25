import type { Relationship } from "../../Stores/FriendsStore";
import { localUserStore } from "../../../Connection/LocalUserStore";
import type { AnyKindOfUser } from "../../Connection/ChatConnection";

/**
 * Whether an invitation reaches someone online in this world. The server has the last word (FriendsRings.ts): friends and
 * people of one universe ask each other over, and a guest can be asked by anyone around.
 */
export function invitationReaches(
    { uuid, isGuest, sharesUniverse }: Pick<AnyKindOfUser, "uuid" | "isGuest" | "sharesUniverse">,
    relationships: ReadonlyMap<string, Relationship>
): boolean {
    if (isGuest) return true;
    return (
        localUserStore.isLogged() &&
        (sharesUniverse === true || (uuid !== undefined && relationships.get(uuid) === "friends"))
    );
}
