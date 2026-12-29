import { get } from "svelte/store";
import { MsgType } from "matrix-js-sdk";
import type { PrivateCallHistory } from "@workadventure/messages";
import { locale } from "../../../i18n/i18n-svelte";
import { gameManager } from "../../Phaser/Game/GameManager";
import { MatrixChatConnection } from "../Connection/Matrix/MatrixChatConnection";
import { callMessage } from "./CallHistory";

export async function sendCallHistory(history: PrivateCallHistory): Promise<void> {
    const chat = await gameManager.getChatConnection();
    if (!(chat instanceof MatrixChatConnection) || !history.chatId) throw new Error("Chat unavailable");
    const client = await chat.clientPromise;
    const direct = chat.getDirectRoomFor(history.chatId) ?? (await chat.createDirectRoom(history.chatId));
    if (!direct || direct.type !== "direct") throw new Error("No direct room");
    const room = client.getRoom(direct.id);
    if (!room || room.getMyMembership() !== "join") throw new Error("Chat not joined");
    const peer = room.getMember(history.chatId);
    if (!peer || !["invite", "join"].includes(peer.membership ?? "")) throw new Error("Chat unavailable");
    if (
        room
            .getMembers()
            .some(
                (member) =>
                    member.userId !== history.chatId &&
                    member.userId !== client.getUserId() &&
                    (member.membership === "join" || member.membership === "invite")
            )
    )
        throw new Error("Not a one-to-one room");
    const { txnId, ...message } = callMessage(history, get(locale) === "ar-SA");
    const existing = room.getEventForTxnId(txnId);
    if (existing) return;
    // The ordinary client encrypts encrypted DMs and queues the normal local echo. No clear-text fallback.
    await client.sendMessage(direct.id, { msgtype: MsgType.Text, ...message }, txnId);
}
