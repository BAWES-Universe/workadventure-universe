import { get, writable } from "svelte/store";
import type { ComponentType } from "svelte";
import type { ChatMessage as NewChatMessage } from "../Connection/ChatConnection";
import { chatVisibilityStore } from "../../Stores/ChatStore";
import { ENABLE_CHAT } from "../../Enum/EnvironmentVariable";
import { gameManager } from "../../Phaser/Game/GameManager";
import { matrixSecurity } from "../Connection/Matrix/MatrixSecurity";
import { analyticsClient } from "../../Administration/AnalyticsClient";
import { selectedRoomStore } from "./SelectRoomStore";

type NavChatTab =
    | {
          key: "chat";
      }
    | {
          key: "users";
      }
    | {
          key: "externalModule";
          component: ComponentType;
          props?: Record<string, unknown>;
      };

function createNavChatStore() {
    const defaultValue = ENABLE_CHAT ? "chat" : "users";
    const { subscribe, set } = writable<NavChatTab>({ key: defaultValue });

    return {
        subscribe,
        switchToChat() {
            set({ key: "chat" });
            analyticsClient.openMessageList();
        },
        switchToUserList() {
            const room = gameManager.getCurrentGameScene().room;
            const isChatOnlineListEnabled = room.isChatOnlineListEnabled;
            const isChatDisconnectedListEnabled = room.isChatDisconnectedListEnabled;

            if (isChatOnlineListEnabled || isChatDisconnectedListEnabled) {
                set({ key: "users" });
            }
            analyticsClient.openUserList();
        },
        switchToCustomComponent(component: ComponentType, props?: Record<string, unknown>) {
            set({ key: "externalModule", component, props });
        },
    };
}

export const navChat = createNavChatStore();

export const chatSearchBarValue = writable<string>("");

/**
 * The chat footer's search field is open (on both tabs). Opened by the search button, or by anything that fills the
 * search or asks for its focus (isChatSearchOpen); it stays open until Cancel. On a phone's chat sheet the sheet
 * goes to full height while it is open. Per tab and in memory.
 */
export const chatSearchOpenStore = writable(false);

/** Set to ask the chat panel to open its "Invite someone to join" card (from a map script, for example). */
export const inviteCardRequestStore = writable(false);

/**
 * Height in px the chat sheet needs to show the "Invite someone to join" panel whole, 0 when the panel is closed. On a
 * phone's chat sheet the sheet borrows it while the panel is open (chatSheetInviteHeight) and gives it back on close.
 */
export const chatInviteSheetHeightStore = writable(0);

/** The "Find a group" page (the public Matrix directory), shown over the chat list when true. */
export const findGroupOpenStore = writable(false);

/** The Bricks page (the person's own Bricks, game #1995), shown over the chat list when true. Per tab and in memory. */
export const bricksPageOpenStore = writable(false);

/** The "Add a friend" page, shown over the People tab when true. Per tab and in memory. */
export const addFriendOpenStore = writable(false);

/** Which sections of the People tab are unfolded. Per tab and in memory. */
export const peopleSectionsOpenStore = writable<{
    elsewhere: boolean;
    offline: boolean;
    people: boolean;
    bots: boolean;
}>({
    elsewhere: true,
    offline: false,
    people: true,
    bots: true,
});

/** Which people the People tab lists: everyone (the default), only friends, or friend requests. Per tab, in memory. */
export type PeopleView = "everyone" | "friends" | "requests";
export const peopleViewStore = writable<PeopleView>("everyone");

export function initializeChatVisibilitySubscription() {
    const unsubscriber = chatVisibilityStore.subscribe((visible) => {
        const selectedRoom = get(selectedRoomStore);

        if (!selectedRoom) {
            return;
        }

        const isEncrypted = get(selectedRoom.isEncrypted);

        if (visible && isEncrypted) {
            matrixSecurity.openChooseDeviceVerificationMethodModal().catch((error) => {
                console.error(error);
            });
        }
    });

    return () => {
        unsubscriber();
    };
}

export const selectedChatMessageToReply = writable<NewChatMessage | null>(null);

export const selectedChatMessageToEdit = writable<NewChatMessage | null>(null);

export const shouldRestoreChatStateStore = writable(false);

export const isAChatRoomIsVisible = () => {
    return get(selectedRoomStore) && get(navChat).key === "chat" && get(chatVisibilityStore);
};

export const isChatIdSentToPusher = writable(false);

export const botsChatIds = writable<string[]>([]);

export const chatButtonTooltipStore = writable(false);
export const userListTooltipStore = writable(false);
