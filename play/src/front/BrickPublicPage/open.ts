import { get, readable } from "svelte/store";
import { locale } from "../../i18n/i18n-svelte";
import { ownBrickInChat } from "../Chat/Bricks/Brick";
import { myBricksByChatId } from "../Chat/Bricks/MyBricksStore";
import { navChat } from "../Chat/Stores/ChatStore";
import { openProfileRoomIdStore } from "../Chat/Stores/PartnerProfileStore";
import { selectedRoomStore } from "../Chat/Stores/SelectRoomStore";
import type { ChatRoomMembershipManagement } from "../Chat/Connection/ChatConnection";
import { localUserStore } from "../Connection/LocalUserStore";
import { botApiService } from "../external-modules/bots/services/BotApiService";
import { chatVisibilityStore } from "../Stores/ChatStore";
import { userIsConnected } from "../Stores/MenuStore";
import { wokaMenuStore } from "../Stores/WokaMenuStore";
import { pageReader, type ReadPage } from "./api";
import { words } from "./words";
import Panel from "./Panel.svelte";
import { IconRobot } from "@wa-icons";

const ANSWER = "brick-public-page";
let uninstall: (() => void) | undefined;
let firstLaunch = true;

function show(id: string, read: ReadPage) {
    const previous = get(navChat);
    const wasOpen = get(chatVisibilityStore);
    function back() {
        if (previous.key === "users") navChat.switchToUserList();
        else navChat.switchToChat();
        if (!wasOpen) chatVisibilityStore.set(false);
    }
    navChat.switchToCustomComponent(Panel, { id, read, back });
    chatVisibilityStore.set(true);
}

// An empty game link resolves to the recipient's last room before the extension starts. Navigation Timing
// retains the initial address. Only the Brick id is used, and only for the first room this document enters.
function initialLink() {
    const initial = performance.getEntriesByType("navigation")[0]?.name;
    return new URL(initial || window.location.href).searchParams.get("brickPage");
}

/** Room-scoped hooks. Never cache the answer that decided whether to show the tile. */
export function installBrickPages(adminUrl: string | undefined) {
    uninstall?.();
    if (!adminUrl) return;
    const read = pageReader(adminUrl);
    let live = true;
    let opening: number | undefined;
    const stopMenu = wokaMenuStore.subscribe((menu) => {
        if (!menu?.userUuid.startsWith("bot-") || opening === menu.opening || !get(userIsConnected)) return;
        opening = menu.opening;
        const id = menu.userUuid.slice(4);
        const current = () => live && get(wokaMenuStore)?.opening === menu.opening;
        wokaMenuStore.expect(menu.userUuid, ANSWER);
        void read(id)
            .then((page) => {
                if (!page || !current() || !get(wokaMenuStore)?.pending.includes(ANSWER)) return;
                wokaMenuStore.addAction({
                    actionName: words(get(locale)).itsPage,
                    actionIcon: IconRobot,
                    priority: 0,
                    testId: "brick-its-page",
                    callback: () => show(id, read),
                });
            })
            // A prior Orbit has no page route. Leave its card alone and try again next opening.
            .catch(() => undefined)
            .finally(() => {
                if (current()) wokaMenuStore.settle(menu.userUuid, ANSWER);
            });
    });
    // The name already asks for the partner profile. Keep that intact underneath the owner's page.
    const stopProfile = openProfileRoomIdStore.subscribe((roomId) => {
        const room = get(selectedRoomStore);
        if (!room || room.id !== roomId || !get(userIsConnected)) return;
        const brick = ownBrickInChat(
            // Only a chat on the chat server has members to give
            get((room as Partial<ChatRoomMembershipManagement>).members ?? readable([])).map((member) => member.id),
            localUserStore.getChatId(),
            get(myBricksByChatId)
        );
        if (!brick) return;
        void read(brick.id)
            .then((page) => {
                if (
                    live &&
                    page?.own &&
                    get(chatVisibilityStore) &&
                    get(openProfileRoomIdStore) === roomId &&
                    get(selectedRoomStore) === room &&
                    get(navChat).key === "chat"
                )
                    show(brick.id, read);
            })
            .catch(() => undefined);
    });
    function requested(event: Event) {
        const id: unknown = event instanceof CustomEvent ? event.detail?.id : undefined;
        if (typeof id === "string" && id && get(userIsConnected)) show(id, read);
    }
    window.addEventListener("universe:brick-page", requested);
    let link = firstLaunch ? initialLink() : undefined;
    firstLaunch = false;
    const stopSignIn = userIsConnected.subscribe((signedIn) => {
        if (signedIn && link) {
            show(link, read);
            link = undefined;
        }
        if (!signedIn) leavePage();
    });
    function leavePage() {
        const tab = get(navChat);
        if (tab.key === "externalModule" && tab.component === Panel) navChat.switchToChat();
    }
    const stopIdentity = botApiService.onIdentityChange(leavePage);
    uninstall = () => {
        live = false;
        stopMenu();
        stopProfile();
        stopSignIn();
        stopIdentity();
        window.removeEventListener("universe:brick-page", requested);
        leavePage();
    };
}
