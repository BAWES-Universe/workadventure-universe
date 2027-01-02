import type { MatrixClient, RoomMember } from "matrix-js-sdk";
import { EventType, MatrixEvent, RoomMemberEvent } from "matrix-js-sdk";
import type { Writable } from "svelte/store";
import { get, writable } from "svelte/store";
import type { ChatRoomMember, ChatRoomMembership, memberTypingInformation } from "../ChatConnection";
import { ChatPermissionLevel, TYPING_STOP_GRACE_MS } from "../ChatConnection";
import type { PictureStore } from "../../../Stores/PictureStore";
import { botIdFromChatId } from "../../Bots/BotChatStatus";
import { changingMatrixAvatarStore } from "./MatrixMedia";

export class MatrixChatRoomMember implements ChatRoomMember {
    private handleRoomMemberMembership = this.onRoomMemberMembership.bind(this);
    private handleRoomMemberName = this.onRoomMemberName.bind(this);
    private handleRoomMemberPowerLevel = this.onRoomMemberPowerLevel.bind(this);
    private handleRoomMemberTyping = this.onRoomMemberTyping.bind(this);
    readonly id: string;
    readonly name: Writable<string>;
    readonly membership: Writable<ChatRoomMembership>;
    readonly permissionLevel: Writable<ChatPermissionLevel>;
    readonly isTypingInformation: Writable<{ id: string; name: string | null; pictureStore: PictureStore } | null> =
        writable(null);
    /** Their chat account picture (the Woka their game saved there), as the chat shows it. */
    readonly pictureStore: PictureStore;
    private typingGraceTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly pictureMxc: Writable<string | undefined>;
    private readonly isBot: boolean;

    constructor(private roomMember: RoomMember, client: MatrixClient) {
        this.id = roomMember.userId;
        this.isBot = botIdFromChatId(this.id) !== undefined;
        this.name = writable(this.roomMember.name);
        this.membership = writable(this.roomMember.membership);
        this.permissionLevel = writable(MatrixChatRoomMember.getPermissionLevel(this.roomMember.powerLevelNorm));
        this.pictureMxc = writable(this.roomMember.getMxcAvatarUrl());
        this.pictureStore = changingMatrixAvatarStore(client, this.pictureMxc, 24);
        this.startHandlingChatRoomMemberEvents();
        // Built while they are already typing: that was said before anyone here listened, and it isn't said again.
        if (this.roomMember.typing) this.showTyping();
    }

    /**
     * After a gap in the sync the SDK moves the room to a copy of its state, with new member objects. The old ones
     * hear nothing more, so the new one is listened to from here on.
     */
    follow(roomMember: RoomMember): void {
        if (roomMember === this.roomMember) return;
        // The copy doesn't know who was typing: told here, so a later "stopped" is still heard as a change.
        if (this.roomMember.typing) {
            roomMember.setTypingEvent(
                new MatrixEvent({ type: EventType.Typing, content: { user_ids: [roomMember.userId] } })
            );
        }
        this.stopHandlingChatRoomMemberEvents();
        this.roomMember = roomMember;
        this.startHandlingChatRoomMemberEvents();
        this.name.set(roomMember.name);
        this.membership.set(roomMember.membership ?? "unknown");
        this.permissionLevel.set(MatrixChatRoomMember.getPermissionLevel(roomMember.powerLevelNorm));
        this.refreshPicture();
    }

    private startHandlingChatRoomMemberEvents(): void {
        this.roomMember.on(RoomMemberEvent.Membership, this.handleRoomMemberMembership);
        this.roomMember.on(RoomMemberEvent.PowerLevel, this.handleRoomMemberPowerLevel);
        this.roomMember.on(RoomMemberEvent.Name, this.handleRoomMemberName);
        this.roomMember.on(RoomMemberEvent.Typing, this.handleRoomMemberTyping);
    }

    private stopHandlingChatRoomMemberEvents(): void {
        this.roomMember.off(RoomMemberEvent.Membership, this.handleRoomMemberMembership);
        this.roomMember.off(RoomMemberEvent.PowerLevel, this.handleRoomMemberPowerLevel);
        this.roomMember.off(RoomMemberEvent.Name, this.handleRoomMemberName);
        this.roomMember.off(RoomMemberEvent.Typing, this.handleRoomMemberTyping);
    }

    private showTyping(): void {
        const memberInformation: memberTypingInformation = {
            id: this.id,
            name: get(this.name),
            pictureStore: this.pictureStore,
        };
        this.isTypingInformation.set(memberInformation);
    }

    private onRoomMemberMembership(ev: MatrixEvent, member: RoomMember) {
        this.membership.set(member.membership ?? "unknown");
    }
    private onRoomMemberName(ev: MatrixEvent, member: RoomMember) {
        this.name.set(member.name);
    }
    private onRoomMemberPowerLevel(ev: MatrixEvent, member: RoomMember) {
        this.permissionLevel.set(MatrixChatRoomMember.getPermissionLevel(member.powerLevelNorm));
    }
    private onRoomMemberTyping(ev: MatrixEvent, member: RoomMember) {
        this.clearTypingGrace();
        if (member.typing) {
            this.showTyping();
            return;
        }
        if (get(this.isTypingInformation) === null) return;
        // A bot says "stopped" only once it has sent its whole answer, so its dots go at once.
        if (this.isBot) {
            this.isTypingInformation.set(null);
            return;
        }
        // The dots stay a moment after a "stopped", in case typing starts again right away.
        this.typingGraceTimer = setTimeout(() => {
            this.typingGraceTimer = undefined;
            this.isTypingInformation.set(null);
        }, TYPING_STOP_GRACE_MS);
    }

    /**
     * Their message arrived: they are no longer typing it, and the dots go at once. A bot still typing has more of its
     * answer on the way (a "let me look" line before a tool, an artifact, media), so its dots stay until it stops.
     */
    stoppedTyping(): void {
        if (this.isBot && this.roomMember.typing) return;
        this.clearTypingGrace();
        this.isTypingInformation.set(null);
    }

    private clearTypingGrace(): void {
        if (this.typingGraceTimer === undefined) return;
        clearTimeout(this.typingGraceTimer);
        this.typingGraceTimer = undefined;
    }

    static getPermissionLevel(powerLevel: number): ChatPermissionLevel {
        return powerLevel >= 100
            ? ChatPermissionLevel.ADMIN
            : powerLevel >= 50
            ? ChatPermissionLevel.MODERATOR
            : ChatPermissionLevel.USER;
    }
    static getPowerLevel(chatPermissionLevel: ChatPermissionLevel): number {
        switch (chatPermissionLevel) {
            case ChatPermissionLevel.USER:
                return 0;
            case ChatPermissionLevel.MODERATOR:
                return 50;
            case ChatPermissionLevel.ADMIN:
                return 100;
            default:
                throw new Error(`${chatPermissionLevel} is not handle`);
        }
    }

    /** Their member event changed: they may have a new picture. */
    refreshPicture(): void {
        const mxc = this.roomMember.getMxcAvatarUrl();
        if (mxc !== get(this.pictureMxc)) this.pictureMxc.set(mxc);
    }

    destroy() {
        this.stopHandlingChatRoomMemberEvents();
        this.clearTypingGrace();
    }
}
