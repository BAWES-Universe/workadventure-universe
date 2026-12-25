import * as Sentry from "@sentry/svelte";
import { get } from "svelte/store";
import type CancelablePromise from "cancelable-promise";
import type { PositionMessage, PositionMessage_Direction, SayMessage } from "@workadventure/messages";
import type { WokaMenuAction } from "../../Stores/WokaMenuStore";
import { wokaMenuStore } from "../../Stores/WokaMenuStore";
import { Character } from "../Entity/Character";
import type { GameScene } from "../Game/GameScene";
import type { ActivatableInterface } from "../Game/ActivatableInterface";
import { LL } from "../../../i18n/i18n-svelte";
import { blackListManager } from "../../WebRtc/BlackListManager";
import { showReportScreenStore } from "../../Stores/ShowReportScreenStore";
import { iframeListener } from "../../Api/IframeListener";
import banIcon from "../../Components/images/ban-icon.svg";
import { openDirectChatRoom } from "../../Chat/Utils";
import { userIsConnected } from "../../Stores/MenuStore";
import { localUserStore } from "../../Connection/LocalUserStore";
import { analyticsClient } from "../../Administration/AnalyticsClient";
import { canOpenOrbit, openOrbitMembership, openOrbitProfile } from "../../external-modules/admin-api/index";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { friendsEnabledStore, relationshipsStore } from "../../Chat/Stores/FriendsStore";
import { invitesEnabledStore, ringStore } from "../../Chat/Stores/RingStore";
import { isBotUser } from "../../Chat/UserProvider/ChatUserMapper";
import { botIdFromChatId } from "../../Chat/Bots/BotChatStatus";
import { visitingCaptionStore } from "../../Chat/Bricks/BrickVisitCaption";
import { botDmAccessCache } from "../../Chat/Bots/BotStatusStore";
import { friendMenuAction } from "../../Chat/Components/UserList/FriendMenuAction";
import { invitationReaches } from "../../Chat/Components/UserList/InvitationReach";
import { homeNavShownStore } from "../../Home/HomePanelStore";
import { writeToMet } from "../../Home/WriteToMet";
import { CardAnswers, CARD_ANSWER_KEPT_MS } from "../../Components/ActionsMenu/cardAnswers";
import { addMembershipCardButton } from "./MembershipCardButton";
import { IconClock, IconMessage, IconPlanet, IconUserCircle, IconUserCog, IconUsersPlus, IconWalk } from "@wa-icons";

/** The answers a card holds its buttons back for (see WokaMenuStore.expect). */
const MEMBERSHIP_ANSWER = "membership";
const BOT_MESSAGE_ANSWER = "bot-message";

/**
 * What the membership button says for each person in each universe, kept only for a few seconds, so a button changed in
 * Orbit shows the next time a card opens (#1790). Orbit answers for the universe of the room you are in, so the key
 * holds both.
 */
const membershipAnswers = new CardAnswers(
    (key: string) => botApiService.getMembershipButton(key.slice(key.indexOf("\0") + 1)),
    () => CARD_ANSWER_KEPT_MS
);
const membershipKey = (userUuid: string) => `${botApiService.getRoomId() ?? ""}\0${userUuid}`;

export enum RemotePlayerEvent {
    Clicked = "Clicked",
}

/**
 * Class representing the sprite of a remote player (a player that plays on another computer)
 */
export class RemotePlayer extends Character implements ActivatableInterface {
    public readonly userId: number;
    public readonly userUuid: string;
    public readonly activationRadius: number;

    private visitCardUrl: string | null;

    constructor(
        userId: number,
        userUuid: string,
        Scene: GameScene,
        x: number,
        y: number,
        name: string,
        texturesPromise: CancelablePromise<string[]>,
        direction: PositionMessage_Direction,
        moving: boolean,
        visitCardUrl: string | null,
        companionTexturePromise: CancelablePromise<string>,
        activationRadius?: number,
        private chatID: string | undefined = undefined,
        sayMessage?: SayMessage
    ) {
        super(Scene, x, y, texturesPromise, name, direction, moving, 1, true, companionTexturePromise);

        //set data
        this.userId = userId;
        this.userUuid = userUuid;
        this.visitCardUrl = visitCardUrl;
        this.setClickable(this.getDefaultWokaMenuActions().length > 0);
        this.activationRadius = activationRadius ?? 96;

        if (sayMessage) {
            this.say(sayMessage.message, sayMessage.type);
        }

        this.bindEventHandlers();
        this.watchVisiting(Scene);
    }

    private visitingUnsubscriber: (() => void) | undefined;

    /**
     * A Brick that walks beside someone (game #2005) says so under its name: the bot server tags it `visiting:<name>`.
     * The tags come with the world's user list, which may arrive just after the player, so this follows the list.
     */
    private watchVisiting(scene: GameScene): void {
        if (!this.userUuid.startsWith("bot-")) return;
        this.visitingUnsubscriber = visitingCaptionStore(scene.allUsersInWorldStore, LL, this.userUuid).subscribe(
            (caption) => this.setCaption(caption)
        );
    }

    public updatePosition(position: PositionMessage): void {
        this.playAnimation(position.direction, position.moving);
        this.setX(position.x);
        this.setY(position.y);

        this.setDepth(position.y); //this is to make sure the perspective (player models closer the bottom of the screen will appear in front of models nearer the top of the screen).

        if (this.companion) {
            this.companion.setTarget(position.x, position.y, position.direction);
        }
    }

    public getVisitCardUrl(): string | null {
        return this.visitCardUrl;
    }

    public registerWokaMenuAction(action: WokaMenuAction): void {
        wokaMenuStore.addAction({
            ...action,
            priority: action.priority ?? 0,
            callback: () => {
                action.callback();
                wokaMenuStore.removeRemotePlayer(this.userUuid, this.userId);
            },
        });
    }

    public unregisterWokaMenuAction(actionName: string) {
        wokaMenuStore.removeAction(actionName);
    }

    public activate(): void {
        this.toggleActionsMenu();
    }

    /**
     * Shows this avatar's card, and leaves it as it is when it already shows (Locate, from the People tab or a
     * search): unlike a click on the avatar, it never closes the card.
     */
    public showCard(): void {
        if (this.isCardShown()) return;
        this.openActionsMenu();
    }

    public deactivate(): void {
        wokaMenuStore.removeRemotePlayer(this.userUuid, this.userId);
    }

    public destroy(): void {
        this.visitingUnsubscriber?.();
        wokaMenuStore.removeRemotePlayer(this.userUuid, this.userId);
        super.destroy();
    }

    public isActivatable(): boolean {
        return this.isClickable();
    }

    /** This avatar's card is the one showing (not a card of another tab or device of the same person). */
    private isCardShown(): boolean {
        const card = get(wokaMenuStore);
        return card !== undefined && !card.isSelf && card.userId === this.userId && card.userUuid === this.userUuid;
    }

    private toggleActionsMenu(): void {
        // Close the woka menu if it is already open for this avatar
        if (this.isCardShown()) {
            wokaMenuStore.removeRemotePlayer(this.userUuid, this.userId);
            return;
        }
        this.openActionsMenu();
    }

    /** Counts the times this card was opened, so an answer from Orbit only joins the opening it was asked for. */
    private cardOpening = 0;

    private openActionsMenu(): void {
        this.cardOpening += 1;
        // Track the open woka menu action
        analyticsClient.openWokaMenu();

        // Initialize the woka menu
        wokaMenuStore.initialize(this.playerName, this.userId, this.userUuid, this.visitCardUrl ?? undefined);

        // Add the default actions to the woka menu
        for (const action of this.getDefaultWokaMenuActions()) {
            wokaMenuStore.addAction(action);
        }
        this.addBotMessageWhenAllowed(this.cardOpening);
        void this.addMembershipAction(this.cardOpening);

        // Send the remote player clicked event to the iframe listener
        const userFound = this.scene.getRemotePlayersRepository().getPlayers().get(this.userId);
        if (!userFound) {
            console.error("Undefined clicked player!");
            return;
        }

        // Send the remote player clicked event to the iframe listener
        iframeListener.sendRemotePlayerClickedEvent(userFound);
    }

    /**
     * Membership, as Orbit says it applies to this person in the universe you are in: Give membership, Pending invite,
     * Roles or Membership. Orbit is asked when the card opens, and the button joins the card when it answers; no
     * answer, or an answer of none, leaves the card as it is.
     */
    private async addMembershipAction(opening: number): Promise<void> {
        if (!canOpenOrbit()) return;
        // The card holds its buttons back until Orbit has answered, so this one never appears late and moves the others
        wokaMenuStore.expect(this.userUuid, MEMBERSHIP_ANSWER);
        try {
            await addMembershipCardButton({
                userUuid: this.userUuid,
                ask: (userUuid) => membershipAnswers.get(membershipKey(userUuid)),
                // The card may have closed, turned to someone else or been opened again while Orbit answered
                stillShown: () => opening === this.cardOpening && this.isCardShown(),
                add: (action) => wokaMenuStore.addAction(action),
                open: (userUuid) => {
                    // Membership is about to change there: the next card asks again
                    membershipAnswers.forget(membershipKey(userUuid));
                    openOrbitMembership(userUuid);
                },
                icons: { membership: IconPlanet, pending: IconClock, roles: IconUserCog },
            });
        } finally {
            // An answer from an earlier opening must not end the wait of the one that is open now
            if (opening === this.cardOpening) wokaMenuStore.settle(this.userUuid, MEMBERSHIP_ANSWER);
        }
    }

    private getDefaultWokaMenuActions(): WokaMenuAction[] {
        const actions: WokaMenuAction[] = [];
        const worldUser = [...(get(this.scene.allUsersInWorldStore)?.values() ?? [])].find(
            (user) => user.uuid === this.userUuid
        );
        const isBot = isBotUser({ uuid: this.userUuid, tags: worldUser?.tags });
        // Under the card's "more" (⋯) button: it opens the Moderate screen, which says what blocking does and asks
        // before doing it (Block, or Report to the room's admins). Nobody blocks or reports a bot, so its card has
        // neither the button nor the list.
        if (!isBot) {
            const blocked = blackListManager.isBlackListed(this.userUuid);
            actions.push({
                actionName: blocked ? get(LL).report.block.unblock() : get(LL).report.block.blockOrReport(),
                protected: true,
                priority: -1,
                overflow: true,
                style: blocked ? undefined : "text-red-500",
                testId: "wokamenu-block-user-button",
                callback: () => {
                    // Track the report user action
                    analyticsClient.reportUser();

                    showReportScreenStore.set({ userUuid: this.userUuid, userName: this.playerName });
                },
                actionIcon: banIcon,
            });
        }
        if (!blackListManager.isBlackListed(this.userUuid)) {
            actions.push({
                // Walks you to them: the same words as the People tab's button.
                actionName: get(LL).chat.userList.walkTo(),
                protected: false,
                priority: 2,
                style: "bg-white/10 hover:bg-white/30",
                callback: () => {
                    // Track the talk to user action
                    analyticsClient.goToUser();

                    if (this.scene.connection != undefined)
                        this.scene.connection.emitAskPosition(this.userUuid, this.scene.roomUrl);
                },
                actionIcon: IconWalk,
            });
        }
        // Only a signed-in player gets a chat id, so this shows when you are both signed in: the same button,
        // words and flow as the People tab's Message, between Walk to and Block. Never on another of your own tabs
        // or devices: there is no chat with yourself.
        const chatID = this.getChatID();
        const isMyOtherSession =
            chatID === localUserStore.getChatId() || this.userUuid === localUserStore.getLocalUser()?.uuid;
        // Invite: whoever on the map an invitation reaches and you haven't blocked, guests too, between Walk to and Add
        // friend.
        if (
            get(invitesEnabledStore) &&
            !isMyOtherSession &&
            !isBot &&
            !blackListManager.isBlackListed(this.userUuid) &&
            invitationReaches(
                {
                    uuid: this.userUuid,
                    isGuest: worldUser?.isLogged === false,
                    sharesUniverse: worldUser?.sharesUniverse,
                },
                get(relationshipsStore)
            )
        ) {
            actions.push({
                actionName: get(LL).chat.friends.ring.ring(),
                protected: false,
                priority: 1.8,
                style: "bg-white/10 hover:bg-white/30",
                testId: "wokamenu-invite-button",
                callback: () => {
                    ringStore.ring(this.userUuid, this.playerName).catch((e) => console.error(e));
                },
                actionIcon: IconUsersPlus,
            });
        }
        // A bot's Message waits for its owner's yes (see addBotMessageWhenAllowed), so nobody refused ever sees it.
        if (chatID !== undefined && get(userIsConnected) && !isMyOtherSession && !isBot) {
            actions.push(this.messageAction(chatID));
        }
        // Add friend beside Message when you are both signed in; once asked or friends, the follow-up (cancel,
        // remove) waits under "more", and accepting their request stays beside Message. Bots are not friends.
        if (chatID !== undefined && get(friendsEnabledStore) && !isMyOtherSession && !isBot) {
            const relationship = get(relationshipsStore).get(this.userUuid) ?? "none";
            const friendAction = friendMenuAction(relationship, this.userUuid, this.playerName, get(LL));
            if (friendAction) {
                const inMain = relationship === "none" || relationship === "request_received";
                actions.push({
                    actionName: friendAction.label,
                    protected: false,
                    priority: inMain ? 1.5 : -0.5,
                    overflow: !inMain,
                    // Accepting a request is the one main step on the card
                    style: friendAction.danger
                        ? "text-red-500"
                        : relationship === "request_received"
                        ? "is-primary"
                        : "bg-white/10 hover:bg-white/30",
                    testId: "wokamenu-friend-button",
                    callback: friendAction.act,
                    actionIcon: friendAction.icon,
                });
            }
        }
        // Their profile in Orbit, when you are both signed in (only signed-in players have a chat id): after Message.
        // A bot has no profile.
        if (chatID !== undefined && canOpenOrbit() && !isBot) {
            actions.push({
                actionName: get(LL).chat.userList.viewProfile(),
                protected: false,
                priority: 0,
                style: "bg-white/10 hover:bg-white/30",
                testId: "wokamenu-view-profile-button",
                callback: () => {
                    openOrbitProfile(this.userUuid);
                },
                actionIcon: IconUserCircle,
            });
        }
        return actions;
    }

    /** Message: opens your direct chat with them, as the People tab's Message does. */
    private messageAction(chatID: string): WokaMenuAction {
        return {
            actionName: get(LL).chat.userList.message(),
            protected: false,
            priority: 1,
            style: "bg-white/10 hover:bg-white/30",
            testId: "wokamenu-message-button",
            callback: () => {
                // Track the opened chat action
                analyticsClient.openedChat();

                if (get(homeNavShownStore)) {
                    writeToMet(chatID);
                    return;
                }
                openDirectChatRoom(chatID).catch((error) => {
                    console.error("Error opening direct chat room:", error);
                    Sentry.captureException(error, {
                        extra: {
                            userId: this.userUuid,
                            chatId: chatID,
                            playUri: this.scene.roomUrl,
                            username: this.playerName,
                        },
                    });
                });
            },
            actionIcon: IconMessage,
        };
    }

    /**
     * A bot's card gets Message once Orbit says its owner lets you message it, the way Summon waits for its answer.
     * Bots get a chat id only while bot chats are on. A card closed or showing someone else by then gets nothing.
     */
    private addBotMessageWhenAllowed(opening: number): void {
        const chatID = this.getChatID();
        const botId = botIdFromChatId(chatID);
        if (!chatID || !botId || !get(userIsConnected)) return;
        // The card holds its buttons back until this is answered, so Message never appears late
        wokaMenuStore.expect(this.userUuid, BOT_MESSAGE_ANSWER);
        botDmAccessCache
            .get(botId)
            .then((allowed) => {
                const card = get(wokaMenuStore);
                if (!allowed || card?.userUuid !== this.userUuid) return;
                if (card.actions.some((action) => action.testId === "wokamenu-message-button")) return;
                wokaMenuStore.addAction(this.messageAction(chatID));
            })
            .catch((error) => console.error("[RemotePlayer] Could not check whether you may message this bot:", error))
            .finally(() => {
                if (opening === this.cardOpening) wokaMenuStore.settle(this.userUuid, BOT_MESSAGE_ANSWER);
            });
    }

    /**
     * Their chat id. A player's chat connects after they arrive on the map, so the id they joined with is often
     * empty; the world space (the People tab's source) gets it once their chat is up.
     */
    private getChatID(): string | undefined {
        if (this.chatID) return this.chatID;
        const users = get(this.scene.allUsersInWorldStore);
        if (!users) return undefined;
        for (const user of users.values()) {
            if (user.uuid === this.userUuid && user.chatID) return user.chatID;
        }
        return undefined;
    }

    private bindEventHandlers(): void {
        this.on(Phaser.Input.Events.POINTER_DOWN, (event: Phaser.Input.Pointer) => {
            if (event.downElement.nodeName === "CANVAS" && event.leftButtonDown()) {
                this.emit(RemotePlayerEvent.Clicked);
            }
        });
    }
}
