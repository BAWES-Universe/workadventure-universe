import type { HouseRules } from "@workadventure/messages";

/** One rule on the "House rules here" card, in the order the card lists them. */
export type HouseRulesRow =
    | { kind: "ringsOff" }
    | { kind: "ringsMembers"; name: string }
    | { kind: "requestsOff" }
    | { kind: "requestsMembers"; name: string }
    | { kind: "findByNameOff" }
    | { kind: "hideRoomName" }
    /** Only this room holds invites back: who may invite you elsewhere in this world. */
    | { kind: "elsewhere"; world: string; from: "friends" | "friends_and_members" };

export function houseRulesRows(rules: HouseRules): HouseRulesRow[] {
    const rows: HouseRulesRow[] = [];
    if (rules.rings === "off") rows.push({ kind: "ringsOff" });
    else if (rules.rings === "members") rows.push({ kind: "ringsMembers", name: rules.ringsMembersOf });
    if (rules.friendRequests === "off") rows.push({ kind: "requestsOff" });
    else if (rules.friendRequests === "members") {
        rows.push({ kind: "requestsMembers", name: rules.friendRequestsMembersOf });
    }
    if (rules.findByNameOff) rows.push({ kind: "findByNameOff" });
    if (rules.hideRoomName) rows.push({ kind: "hideRoomName" });
    if (rules.elsewhere === "friends" || rules.elsewhere === "friends_and_members") {
        rows.push({ kind: "elsewhere", world: rules.worldName, from: rules.elsewhere });
    }
    return rows;
}
