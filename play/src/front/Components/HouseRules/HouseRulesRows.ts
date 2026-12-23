import type { HouseRules } from "@workadventure/messages";

/** The level of the place a rule comes from. */
export type HouseRulesLevel = "universe" | "world" | "room";

/** One rule on the "House rules here" card, in the order the card lists them. `by` is missing when Orbit doesn't say. */
export type HouseRulesRow =
    | { kind: "ringsOff"; by?: HouseRulesLevel }
    | { kind: "ringsMembers"; name: string; by?: HouseRulesLevel }
    | { kind: "requestsOff"; by?: HouseRulesLevel }
    | { kind: "requestsMembers"; name: string; by?: HouseRulesLevel }
    | { kind: "findByNameOff"; by?: HouseRulesLevel }
    | { kind: "hideRoomName"; by?: HouseRulesLevel }
    /** Only this room holds invites back: who may invite you elsewhere in this world. */
    | { kind: "elsewhere"; world: string; from: "friends" | "friends_and_members" };

const level = (by: string): HouseRulesLevel | undefined =>
    by === "universe" || by === "world" || by === "room" ? by : undefined;

export function houseRulesRows(rules: HouseRules): HouseRulesRow[] {
    const rows: HouseRulesRow[] = [];
    const ringsBy = level(rules.ringsBy);
    const requestsBy = level(rules.friendRequestsBy);
    if (rules.rings === "off") rows.push({ kind: "ringsOff", by: ringsBy });
    else if (rules.rings === "members") rows.push({ kind: "ringsMembers", name: rules.ringsMembersOf, by: ringsBy });
    if (rules.friendRequests === "off") rows.push({ kind: "requestsOff", by: requestsBy });
    else if (rules.friendRequests === "members") {
        rows.push({ kind: "requestsMembers", name: rules.friendRequestsMembersOf, by: requestsBy });
    }
    if (rules.findByNameOff) rows.push({ kind: "findByNameOff", by: level(rules.findByNameBy) });
    if (rules.hideRoomName) rows.push({ kind: "hideRoomName", by: level(rules.hideRoomNameBy) });
    if (rules.elsewhere === "friends" || rules.elsewhere === "friends_and_members") {
        rows.push({ kind: "elsewhere", world: rules.worldName, from: rules.elsewhere });
    }
    return rows;
}
