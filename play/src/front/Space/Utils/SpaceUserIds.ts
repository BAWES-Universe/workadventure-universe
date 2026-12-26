/**
 * A space user id is `<something standing for the room>_<avatar id>`. The pusher builds it, so another avatar of the
 * same room is found from your own id.
 */

/** The id in spaces of avatar `userId` in the same room as `ownSpaceUserId`. */
export function spaceUserIdInMyRoom(ownSpaceUserId: string, userId: number): string {
    return `${ownSpaceUserId.slice(0, ownSpaceUserId.lastIndexOf("_"))}_${userId}`;
}

/**
 * A sender's id as map scripts read it: `<room url>_<avatar id>` for somebody in your own room (a script knows its
 * room by its url), and as it is for anybody else.
 */
export function scriptSenderId(senderId: string, ownSpaceUserId: string, roomUrl: string): string {
    const room = ownSpaceUserId.slice(0, ownSpaceUserId.lastIndexOf("_") + 1);
    return room && senderId.startsWith(room) ? `${roomUrl}_${senderId.slice(room.length)}` : senderId;
}
