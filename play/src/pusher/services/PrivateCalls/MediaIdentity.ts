import { randomUUID } from "crypto";

const memberIds = new WeakMap<object, string>();

export function isPrivateCallSpace(localName: string): boolean {
    return localName.startsWith("private-call-");
}

/** The default member ID contains the room URL. Use the same opaque ID for every leg of a call's media routing. */
export function memberId(localName: string, data: { spaceUserId: string }): string {
    if (!isPrivateCallSpace(localName)) return data.spaceUserId;
    const existing = memberIds.get(data);
    if (existing) return existing;
    const id = `member_${randomUUID()}`;
    memberIds.set(data, id);
    return id;
}

/** A media tile needs a name and Avatar. Calling never grants location, room roles or contact details. */
export function callPrivacy(localName: string) {
    return isPrivateCallSpace(localName)
        ? {
              playUri: undefined,
              roomName: undefined,
              chatID: undefined,
              visitCardUrl: undefined,
              tags: [],
              permissions: "0",
          }
        : {};
}
