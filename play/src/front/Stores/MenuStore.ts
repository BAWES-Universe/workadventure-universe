import type { Readable, Writable } from "svelte/store";
import { derived, get, writable } from "svelte/store";
import type { ComponentProps, ComponentType, SvelteComponentTyped } from "svelte";
import type { Translation } from "../../i18n/i18n-types";
import { connectionManager } from "../Connection/ConnectionManager";
import { localUserStore } from "../Connection/LocalUserStore";
import { ABSOLUTE_PUSHER_URL } from "../Enum/ComputedConst";
import {
    ENABLE_OPENID,
    ENABLE_REPORT_ISSUES_MENU,
    OPID_PROFILE_SCREEN_PROVIDER,
    REPORT_ISSUES_URL,
} from "../Enum/EnvironmentVariable";
import MapSubMenu from "../Components/ActionBar/MenuIcons/MapSubMenu.svelte";
import LoginMenuItem from "../Components/ActionBar/MenuIcons/LoginMenuItem.svelte";
import OrbitMenuItem from "../Components/ActionBar/MenuIcons/OrbitMenuItem.svelte";
import ExploreMenuItem from "../Components/ActionBar/MenuIcons/ExploreMenuItem.svelte";
import CustomActionBarButton from "../Components/ActionBar/MenuIcons/CustomActionBarButton.svelte";
import { analyticsClient } from "../Administration/AnalyticsClient";
import { homeNavShownStore, homePanelStore } from "../Home/HomePanelStore";
import { userCanSendMessagesStore } from "./GameStore";
import { megaphoneCanBeUsedStore } from "./MegaphoneStore";
import { chatVisibilityStore, isMatrixChatEnabledStore } from "./ChatStore";
import { gameSceneStore } from "./GameSceneStore";
import { mobileLayoutStore } from "./MobileLayoutStore";
import { modalIframeStore, modalVisibilityStore } from "./ModalStore";
import { broadcastPanelOpenStore, toggleBroadcastPanel } from "./BroadcastStore";
import { getAdditionalMenuItemStore } from "./AdditionalItemsMenuStore";

export const menuIconVisiblilityStore = writable(false);
export const menuVisiblilityStore = writable(false);
export const userIsConnected = writable(false);

export const profileAvailable = derived(userIsConnected, ($userIsConnected) => {
    return $userIsConnected && OPID_PROFILE_SCREEN_PROVIDER !== undefined;
});

let warningContainerTimeout: NodeJS.Timeout | null = null;
function createWarningBannerStore() {
    const { subscribe, set } = writable<boolean>(false);

    return {
        subscribe,
        set,
        activateWarningContainer(timeToClose = 120000) {
            set(true);
            if (warningContainerTimeout) clearTimeout(warningContainerTimeout);
            if (timeToClose !== 0) {
                warningContainerTimeout = setTimeout(() => {
                    set(false);
                    warningContainerTimeout = null;
                }, timeToClose);
            }
        },
    };
}

export const warningBannerStore = createWarningBannerStore();

export enum SubMenusInterface {
    settings = "settings",
    profile = "profile",
    invite = "invite",
    aboutRoom = "credit",
    report = "report",
    chat = "chat",
    shortcuts = "shortcuts",
}

export type MenuKeys = keyof Translation["menu"]["sub"];

export interface TranslatedMenu {
    type: "translated";
    key: MenuKeys;
    visible: Readable<boolean>;
}

/**
 * A menu item from the scripting API
 */
interface ScriptingMenu {
    type: "scripting";
    label: string;
    key: string;
    visible: Readable<boolean>;
}

export type MenuItem = TranslatedMenu | ScriptingMenu;

export const inviteUserActivated = writable(true);
export const mapEditorActivated = writable(false);
export const mapManagerActivated = writable(true);
export const screenSharingActivatedStore = writable(true);
export const mapEditorActivatedForCurrentArea = writable(false);
export const mapEditorActivatedForThematics = writable(false);
export const roomListActivated = writable(true);

const alwaysVisible = writable(true);

function createSubMenusStore() {
    const store = writable<MenuItem[]>([
        {
            type: "translated",
            key: SubMenusInterface.profile,
            visible: profileAvailable,
        },
        {
            type: "translated",
            key: SubMenusInterface.settings,
            visible: alwaysVisible,
        },
        {
            type: "translated",
            key: SubMenusInterface.aboutRoom,
            visible: alwaysVisible,
        },
        {
            type: "translated",
            key: SubMenusInterface.chat,
            visible: isMatrixChatEnabledStore,
        },
        {
            type: "translated",
            key: SubMenusInterface.report,
            visible: derived(
                gameSceneStore,
                ($gameSceneStore) =>
                    $gameSceneStore?.room.reportIssuesUrl !== undefined ||
                    (ENABLE_REPORT_ISSUES_MENU != undefined &&
                        ENABLE_REPORT_ISSUES_MENU &&
                        REPORT_ISSUES_URL != undefined)
            ),
        },
        {
            type: "translated",
            key: SubMenusInterface.shortcuts,
            visible: alwaysVisible,
        },
    ]);
    const { subscribe, update } = store;

    return {
        subscribe,
        /**
         * Returns a translated menu item by its key.
         * Throw an error if the key was not found.
         */

        findByKey(key: MenuKeys | string): MenuItem {
            const menuItem = get(store).find((menu) => menu.key === key);
            if (menuItem === undefined) {
                throw new Error(`Menu key: ${key} was not founded in menuStore`);
            }
            return menuItem;
        },
        /**
         * Returns a custom menu item by its label.
         * Throw an error if the label was not found.
         */
        findByLabel(label: string): MenuItem {
            const menuItem = get(store).find((menu) => menu.type === "scripting" && menu.label === label);
            if (menuItem === undefined) {
                throw new Error(`Custom menu with label: ${label} was not founded in menuStore`);
            }
            return menuItem;
        },
        findMenuIndex(menuItem: MenuItem): number {
            const index = get(store).findIndex((item) => menuItem === item);
            if (index === -1) {
                throw new Error("Menu not found in menu store");
            }
            return index;
        },
        addScriptingMenu(menuCommand: string, menuKey: string) {
            update((menuList) => {
                if (!menuList.find((menu) => menu.type === "scripting" && menu.key === menuKey)) {
                    menuList.push({
                        type: "scripting",
                        label: menuCommand,
                        key: menuKey,
                        visible: alwaysVisible,
                    });
                }
                return menuList;
            });
        },
        removeScriptingMenu(key: string) {
            update((menuList) => {
                const index = menuList.findIndex((menu) => /*menu.type === "scripting" &&*/ menu.key === key);
                if (index !== -1) {
                    menuList.splice(index, 1);
                }
                return menuList;
            });
        },
    };
}

export const subMenusStore = createSubMenusStore();

function createActiveSubMenuStore() {
    const activeSubMenuStore = writable<number>(0);
    const { subscribe, set } = activeSubMenuStore;

    return {
        subscribe,
        activateByIndex(index: number) {
            set(index);
        },
        activateByMenuItem(menuItem: MenuItem) {
            const index = subMenusStore.findMenuIndex(menuItem);
            set(index);
        },
        isActive(menuItem: MenuItem): boolean {
            const index = subMenusStore.findMenuIndex(menuItem);
            return index === get(activeSubMenuStore);
        },
    };
}

export const activeSubMenuStore = createActiveSubMenuStore();

export const customMenuIframe = new Map<string, { url: string; allowApi: boolean; allow?: string | undefined }>();

export function handleMenuRegistrationEvent(
    menuName: string,
    iframeUrl: string | undefined = undefined,
    key: string,
    source: string | undefined = undefined,
    options: { allowApi: boolean; allow?: string | undefined }
) {
    if (get(subMenusStore).find((item) => item.type === "scripting" && item.label === menuName)) {
        console.warn("The menu " + menuName + " already exist.");
        return;
    }

    subMenusStore.addScriptingMenu(menuName, key);

    if (iframeUrl !== undefined) {
        const url = new URL(iframeUrl, source);
        customMenuIframe.set(key, { url: url.toString(), allowApi: options.allowApi, allow: options.allow });
    }
}

export function handleMenuUnregisterEvent(key: string) {
    subMenusStore.removeScriptingMenu(key);
    customMenuIframe.delete(key);
}

export function handleOpenMenuEvent(key: string) {
    // The "Global Messages" menu page is now the Broadcast card: map scripts asking for it get the card.
    if (key === "globalMessages") {
        toggleBroadcastPanel();
        return;
    }
    const menu = subMenusStore.findByKey(key);
    activeSubMenuStore.activateByMenuItem(menu);
    menuVisiblilityStore.set(true);
}

export function getProfileUrl() {
    return new URL(
        `profile-callback?token=${localUserStore.getAuthToken()}&playUri=${connectionManager.currentRoom?.key}`,
        ABSOLUTE_PUSHER_URL
    ).toString();
}

export interface CustomButtonActionBarDescriptor {
    id: string;
    label?: string | undefined;
    tooltipTitle?: string | undefined;
    tooltipDesc?: string | undefined;
    imageSrc?: string | undefined;
    state: "normal" | "active" | "forbidden" | "disabled";
    bgColor?: string | undefined;
    textColor?: string | undefined;
    isGradient?: boolean | undefined;
}

export const additionalRightButtonsMenu = derived(getAdditionalMenuItemStore("top"), ($additionalTopMenuItems) => {
    const menuItems: RightMenuItem<CustomActionBarButton>[] = [];
    $additionalTopMenuItems.forEach((props, id) => {
        menuItems.push({
            id: id,
            fallsInBurgerMenuStore: writable(false),
            component: CustomActionBarButton,
            props: {
                last: false,
                button: props,
            },
        });
    });
    return menuItems;
});

export interface RightMenuItem<T extends SvelteComponentTyped> {
    id: string;
    fallsInBurgerMenuStore: Writable<boolean>;
    component: ComponentType<T>;
    props: ComponentProps<T>;
}

const mapsMenuItem: RightMenuItem<MapSubMenu> = {
    id: "maps",
    fallsInBurgerMenuStore: writable(false),
    component: MapSubMenu,
    props: {},
};

const loginMenuItem: RightMenuItem<LoginMenuItem> = {
    id: "login",
    fallsInBurgerMenuStore: writable(true),
    component: LoginMenuItem,
    props: {
        last: false,
    },
};

// Store to track if Orbit (admin dashboard) should be shown
export const adminDashboardActivatedStore = writable(false);
/**
 * Orbit is on its way back (the room was rebuilt by a reconnect, or the game has just opened): its button keeps its
 * place, greyed out, so the bar does not show Tools there for a second and then swap it for Orbit.
 */
export const adminDashboardPendingStore = writable(false);

const orbitMenuItem: RightMenuItem<OrbitMenuItem> = {
    id: "orbit",
    fallsInBurgerMenuStore: writable(false), // Highest priority - stays visible on mobile
    component: OrbitMenuItem,
    props: {},
};

// "Explore {Universe}" in its own pill between Tools and Orbit. When the bar runs out of room it moves into the menu
// like the other items here. Phones show it in the zoom column instead (ExplorerMenu.svelte).
/**
 * The desktop bar is short of room (#1734): Explore says "Explore" instead of "Explore {Universe}", so Tools can stay in
 * the bar. Set by ActionBar.svelte only while the full name would push a button into the menu.
 */
export const exploreShortLabelStore = writable(false);

const exploreMenuItem: RightMenuItem<ExploreMenuItem> = {
    id: "explore",
    fallsInBurgerMenuStore: writable(false),
    component: ExploreMenuItem,
    props: {},
};

export const rightActionBarMenuItems: Readable<RightMenuItem<SvelteComponentTyped>[]> = derived(
    [
        additionalRightButtonsMenu,
        userIsConnected,
        adminDashboardActivatedStore,
        adminDashboardPendingStore,
        roomListActivated,
        mobileLayoutStore,
    ],
    ([
        $additionalButtonsMenu,
        $userIsConnected,
        $adminDashboardActive,
        $adminDashboardPending,
        $roomListActivated,
        $mobileLayout,
    ]) => {
        const menuItems: RightMenuItem<SvelteComponentTyped>[] = [];
        // Orbit's button is there while Orbit is ready and while it is on its way.
        const $adminDashboardActivated = $adminDashboardActive || $adminDashboardPending;

        // Add additional buttons from "top" location first
        const additionalButtons = [...$additionalButtonsMenu.values()];
        if (additionalButtons.length > 0) {
            // Set last prop on last additional button if there will be items after
            const lastAdditional = additionalButtons[additionalButtons.length - 1];
            lastAdditional.props = {
                ...lastAdditional.props,
                last: (!$userIsConnected && ENABLE_OPENID) || $adminDashboardActivated,
            };
        }
        menuItems.push(...additionalButtons);

        // Then login button (already has fallsInBurgerMenuStore: true)
        if (!$userIsConnected && ENABLE_OPENID) {
            // Create a copy to set props properly
            const loginItem = { ...loginMenuItem };
            // Login should have last=true if build or orbit comes after it (to get margin and rounded right edge)
            // This ensures Login gets proper styling when it's not the last item
            loginItem.props = {
                ...loginItem.props,
                last: $adminDashboardActivated || true, // Build always comes after
            };
            menuItems.push(loginItem);
        }

        // Build menu (will move to burger menu on mobile if space is limited)
        menuItems.push(mapsMenuItem);

        if ($roomListActivated && !$mobileLayout) {
            menuItems.push(exploreMenuItem);
        }

        // Add Orbit button LAST (highest priority - stays visible on mobile)
        // Since items are right-aligned, the last item in array stays visible when space is limited
        if ($adminDashboardActivated) {
            // Create a copy to avoid mutating the original
            const orbitItem = { ...orbitMenuItem };
            // Orbit is the last item, so it should have last prop for proper styling (rounded end edge).
            // Its own pill: round on the start side too (a full pill, not a half one), the edge drawn there, start
            // padding, and a margin before it. The !important utilities override the ActionBarButton defaults.
            const existingClassList = orbitItem.props.classList || "";
            const orbitPill = "!rounded-s-xl u-seg-start !ps-2 !ml-1 @md/actions:!ml-2 @xl/actions:!ml-4";
            orbitItem.props = {
                ...orbitItem.props,
                last: true,
                classList: existingClassList ? `${existingClassList} ${orbitPill}` : orbitPill,
            };
            menuItems.push(orbitItem);
        } else {
            // If orbit is not active, set last prop on the actual last item (build menu)
            if (menuItems.length > 0) {
                menuItems[menuItems.length - 1].props.last = true;
            }
        }

        return menuItems;
    }
);

/** The bar's buttons that do not fit in it: the menu shows them instead. */
export const barItemsInMenuStore: Readable<RightMenuItem<SvelteComponentTyped>[]> = derived(
    rightActionBarMenuItems,
    ($rightActionBarMenuItems, set) =>
        // Followed even while no button is in the menu: the list changes when a button moves.
        derived(
            $rightActionBarMenuItems.map((item) => item.fallsInBurgerMenuStore),
            ($inMenu) => $rightActionBarMenuItems.filter((_, index) => $inMenu[index])
        ).subscribe(set),
    [] as RightMenuItem<SvelteComponentTyped>[]
);

// It is ok to not unsubscribe to this store because it is a singleton.

/*additionalButtonsMenu.subscribe((map) => {
    addClassicButtonActionBarEvent.set(
        [...map.values()].filter((c) => c.type === "button") as AddClassicButtonActionBarEvent[]
    );
    addActionButtonActionBarEvent.set(
        [...map.values()].filter((c) => c.type === "action") as AddActionButtonActionBarEvent[]
    );
});*/

// The store that decides what tools to display just below the menu (typically triggered when you click on an item in the action bar)
export const activeSecondaryZoneActionBarStore = writable<"emote" | "audio-manager" | undefined>(undefined);

export const helpTextDisabledStore = derived(
    activeSecondaryZoneActionBarStore,
    ($activeSecondaryZoneActionBarStore) => {
        return $activeSecondaryZoneActionBarStore !== undefined;
    }
);

export const mapEditorMenuVisibleStore = derived(
    [mapEditorActivated, mapManagerActivated, mapEditorActivatedForThematics],
    ([$mapEditorActivated, $mapManagerActivated, $mapEditorActivatedForThematics]) => {
        return ($mapEditorActivated || $mapEditorActivatedForThematics) && $mapManagerActivated;
    }
);
/** Broadcast is in the menu for whoever may go live here, for whoever may send messages and voice notes,
 * and for whoever may edit the room (to set who can go live here, even while broadcasting is off). */
export const globalMessageVisibleStore = derived(
    [megaphoneCanBeUsedStore, userCanSendMessagesStore, mapEditorActivated],
    ([$megaphoneCanBeUsedStore, $userCanSendMessagesStore, $mapEditorActivated]) => {
        return $megaphoneCanBeUsedStore || $userCanSendMessagesStore || $mapEditorActivated;
    }
);
export const mapMenuVisibleStore = derived(
    [mapEditorMenuVisibleStore, globalMessageVisibleStore, getAdditionalMenuItemStore("buildMenu")],
    ([$mapEditorMenuVisibleStore, $globalMessageVisibleStore, $additionalBuildMenuItems]) => {
        return $mapEditorMenuVisibleStore || $globalMessageVisibleStore || $additionalBuildMenuItems.size > 0;
    }
);

type Menus = "appMenu" | "profileMenu" | "mapMenu";

function createOpenedMenuStore() {
    const openedMenuStore = writable<Menus | undefined>(undefined);
    const { subscribe, set } = openedMenuStore;

    return {
        subscribe,
        open(menu: Menus) {
            set(menu);
            activeSecondaryZoneActionBarStore.set(undefined);
        },
        close(menu: Menus) {
            if (get({ subscribe }) === menu) {
                set(undefined);
            }
        },
        closeAll() {
            set(undefined);
        },
        toggle(menu: Menus) {
            if (get({ subscribe }) === menu) {
                set(undefined);
            } else {
                set(menu);
                activeSecondaryZoneActionBarStore.set(undefined);
                analyticsClient.openProfileMenu();
            }
        },
    };
}

export const openedMenuStore = createOpenedMenuStore();

/**
 * The menu a right-hand bar button opens. When the button no longer fits and leaves the bar, its menu leaves with it:
 * a menu left open behind a hidden button keeps its box and arrow on screen, and keeps the bar in front of Orbit.
 */
const menuOfBarItem: Record<string, Menus> = { maps: "mapMenu" };

export function closeMenuOfHiddenBarItem(itemId: string) {
    const menu = menuOfBarItem[itemId];
    if (menu !== undefined) {
        openedMenuStore.close(menu);
    }
}

export function showMenuItem(key: MenuKeys | string) {
    const menuItem = subMenusStore.findByKey(key);
    if (get(menuVisiblilityStore)) {
        menuVisiblilityStore.set(false);
        activeSubMenuStore.activateByIndex(0);
        return;
    }
    activeSubMenuStore.activateByMenuItem(menuItem);
    menuVisiblilityStore.set(true);

    // With the tabs, the settings open over whatever is on screen, and closing them comes back to it.
    if (!get(homeNavShownStore)) {
        chatVisibilityStore.set(false);
        homePanelStore.set(undefined);
    }
    modalVisibilityStore.set(false);
    modalIframeStore.set(null);
    broadcastPanelOpenStore.set(false);
}

/** The pages of the settings. Privacy is one of its own in the new home, and in General without it. */
export type SettingsSection = "general" | "sound" | "notifications" | "privacy";

/** The settings page the next opening of Settings shows, set by a row that opens one (Notifications in the menu). */
export const requestedSettingsPageStore = writable<SettingsSection | undefined>(undefined);

/** Opens the settings window on one of its pages. */
export function showSettingsPage(page: SettingsSection) {
    requestedSettingsPageStore.set(page);
    if (get(menuVisiblilityStore)) menuVisiblilityStore.set(false);
    showMenuItem(SubMenusInterface.settings);
}
