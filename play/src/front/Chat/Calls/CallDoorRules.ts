/** A decision for one specific person. A grant made by me and permission to call them are independent. */
export interface CallCheck {
    allowed: boolean;
    allowedByMe: boolean;
    isFriend: boolean;
    targetUuid?: string;
}

export function callTarget(check: CallCheck | undefined, blocked: boolean): string | undefined {
    if (blocked || !check?.allowed || !check.targetUuid) return undefined;
    return check.targetUuid;
}

export function showAllow(
    check: CallCheck | undefined,
    from: "friends" | "nobody" | undefined,
    accepted: boolean,
    blocked: boolean,
    friend: boolean
): boolean {
    return accepted && !blocked && !friend && from === "friends" && check?.allowedByMe === false && !check.isFriend;
}

/** An incoming direct chat that I accepted. A pending invitation, my own outgoing first message, and a group
 * that happens to have two people in it are all different. A profile change can remove the original inviter
 * from the SDK's current member event, so fall back to the sender of the room creation event. */
export function acceptedDirectChat(
    direct: boolean,
    myId: string | undefined,
    partnerId: string | undefined,
    initiatedBy: string | undefined,
    members: readonly { id: string; membership: string }[]
): boolean {
    if (!direct || !myId || !partnerId || myId === partnerId || initiatedBy !== partnerId) return false;
    const active = members.filter((member) => member.membership !== "leave" && member.membership !== "ban");
    return (
        active.length === 2 &&
        active.some((member) => member.id === myId && member.membership === "join") &&
        active.some((member) => member.id === partnerId && member.membership === "join")
    );
}

/** Keep every existing action and its order. On the ordinary card this produces Walk to, Invite, Call. */
export function withCallTile<T extends { testId?: string }>(actions: readonly T[], tile: T | undefined): readonly T[] {
    if (!tile) return actions;
    const invite = actions.findIndex((action) => action.testId === "wokamenu-invite-button");
    const at = invite < 0 ? actions.findIndex((action) => action.testId === "wokamenu-message-button") : invite + 1;
    if (at < 0) return [...actions, tile];
    return [...actions.slice(0, at), tile, ...actions.slice(at)];
}

/** Keep the live line local to the two-person conversation. The server writes no ongoing history event. */
export function isCurrentChat(
    call: { phase: string; peerUuid: string; chatId: string } | undefined,
    uuid: string | undefined,
    chatId: string
): boolean {
    if (!call || call.phase !== "active") return false;
    return uuid ? uuid === call.peerUuid : !!chatId && call.chatId === chatId;
}
