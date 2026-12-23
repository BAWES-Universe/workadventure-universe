<script lang="ts">
    import { onDestroy } from "svelte";
    import { get } from "svelte/store";
    import type { SvelteComponentTyped } from "svelte";
    import { silentStore } from "../../Stores/MediaStore";

    import { gameManager } from "../../Phaser/Game/GameManager";
    import { chatVisibilityStore } from "../../Stores/ChatStore";
    import type { RightMenuItem } from "../../Stores/MenuStore";
    import { closeMenuOfHiddenBarItem, exploreShortLabelStore, rightActionBarMenuItems } from "../../Stores/MenuStore";
    import { hideActionBarStoreBecauseOfChatBar } from "../../Chat/ChatSidebarWidthStore";
    import { mobileLayoutStore } from "../../Stores/MobileLayoutStore";
    import { chatSheetLayoutStore } from "../../Chat/ChatSheetStore";
    import { homeNavShownStore } from "../../Home/HomePanelStore";
    import { phoneTabsStore } from "../../Home/HomePhone";
    import { lookingInStore } from "../../Home/LookIn";
    import RoomPill from "../Home/RoomPill.svelte";
    import RoomDoor from "../Home/RoomDoor.svelte";
    import { homeNavPlaceStore } from "../../Home/HomeNavPlace";
    import CompactHud from "../Home/CompactHud.svelte";
    import PhoneHud from "../Home/PhoneHud.svelte";
    import MicAndCamera from "./MicAndCamera.svelte";
    import ChatMenuItem from "./MenuIcons/ChatMenuItem.svelte";
    import UserListMenuItem from "./MenuIcons/UserListMenuItem.svelte";
    import ResponsiveActionBar from "./ResponsiveActionBar.svelte";
    import ProfileMenu from "./MenuIcons/ProfileMenu.svelte";
    import VisibilityChecker from "./VisibilityChecker.svelte";
    import ContextualMenuItems from "./MenuIcons/ContextualMenuItems.svelte";
    import CloseChatMenuItem from "./MenuIcons/CloseChatMenuItem.svelte";
    import SilentBlock from "./SilentBlock.svelte";

    let rightDiv: HTMLDivElement;
    let actionBarWidth: number;

    const gameScene = gameManager.getCurrentGameScene();
    const showChatButton = gameScene.room.isChatEnabled;
    const showUserListButton = gameScene.room.isChatOnlineListEnabled;

    $: isSmallScreen = actionBarWidth < 640;
    // On a phone held upright the chat rises from the bottom, so its button can sit under the right thumb, below
    // Express; the menu takes the bottom left corner. (While the chat is open the bar is hidden.)
    $: swapped = $chatSheetLayoutStore;

    // With the tabs (HomeNav.svelte), chats, Explore, Orbit and the menu are in the tabs: the bar holds the room (its name,
    // who is here, Walk in or Leave) and the microphone and camera. An upright phone has them around the map instead.
    $: tabs = $homeNavShownStore;
    // Beside a panel on a small window, the bar keeps what no tab has: Leave loses its word first, then the room's pill
    // goes (its list of people is in Chats).
    const ROOM_FOR_LEAVE_WORD = 580;
    const ROOM_FOR_PILL = 480;
    const IN_THE_TABS = new Set(["explore", "orbit"]);
    $: shortDoor = actionBarWidth > 0 && actionBarWidth < ROOM_FOR_LEAVE_WORD;
    $: pillFits = !(actionBarWidth > 0 && actionBarWidth < ROOM_FOR_PILL);
    $: rightItems = tabs
        ? $rightActionBarMenuItems.filter((item) => !IN_THE_TABS.has(item.id))
        : $rightActionBarMenuItems;

    let firstVisibleItemIndex = 0;

    // Desktop bar short of room (#1734). Before a button has to move into the menu, Explore drops the universe's name;
    // a button in the menu leaves no gap (VisibilityChecker's collapse); and as soon as there is room again, the button
    // comes back first, then Explore's full name. FIT_MARGIN keeps a button from coming back at a width where it
    // would go straight back into the menu.
    const FIT_MARGIN = 16;
    let freeWidth = 0;
    const itemWidths: Record<string, number> = {};
    let foldedIds = new Set<string>();
    let comingBack: string | undefined = undefined;
    let comingBackTimer: ReturnType<typeof setTimeout> | undefined = undefined;
    // Explore's width with its full name and with "Explore" alone, each read while it showed.
    const exploreWidths: { long?: number; short?: number } = {};

    $: desktopBar = !$mobileLayoutStore;
    $: recordExploreWidth(itemWidths["explore"]);
    function recordExploreWidth(width: number | undefined) {
        if (!width) return;
        if ($exploreShortLabelStore) exploreWidths.short = width;
        else exploreWidths.long = width;
    }

    $: fitBar(freeWidth, foldedIds, rightItems, desktopBar);
    // Shortening happens at once; giving room back waits until the bar has settled for GROW_DELAY ms, so the widths
    // read while buttons are still appearing (entering a meeting room) don't flip Explore's name back and forth.
    const GROW_DELAY = 150;
    let growTimer: ReturnType<typeof setTimeout> | undefined = undefined;
    function fitBar(
        free: number,
        folded: Set<string>,
        items: RightMenuItem<SvelteComponentTyped>[],
        desktop: boolean,
        settled = false
    ) {
        if (!desktop) {
            exploreShortLabelStore.set(false);
            return;
        }
        // Short of room: Explore shortens first. (Only buttons still in the list count: one that left the bar while
        // in the menu, Orbit for instance, is not waiting for room.)
        const anyInMenu = items.some((item) => folded.has(item.id));
        if ((anyInMenu || free < 0) && !get(exploreShortLabelStore)) exploreShortLabelStore.set(true);

        const grow = nextGrowth(free, folded, items);
        if (grow === undefined) {
            clearTimeout(growTimer);
            growTimer = undefined;
        } else if (settled) {
            grow();
        } else if (growTimer === undefined) {
            growTimer = setTimeout(() => {
                growTimer = undefined;
                fitBar(freeWidth, foldedIds, rightItems, desktopBar, true);
            }, GROW_DELAY);
        }
    }

    function nextGrowth(
        free: number,
        folded: Set<string>,
        items: RightMenuItem<SvelteComponentTyped>[]
    ): (() => void) | undefined {
        if (comingBack !== undefined) return undefined;
        // The button in the menu nearest the bar comes back first, once its whole width fits.
        const nextBack = [...items].reverse().find((item) => folded.has(item.id));
        if (nextBack !== undefined) {
            return free >= (itemWidths[nextBack.id] ?? Infinity) + FIT_MARGIN
                ? () => bringBack(nextBack.id)
                : undefined;
        }
        // Nothing in the menu: Explore gets its full name back once that fits too.
        if (!get(exploreShortLabelStore)) return undefined;
        const current = itemWidths["explore"] ?? 0;
        const extra = (exploreWidths.long ?? current) - (exploreWidths.short ?? current);
        return free >= extra + FIT_MARGIN ? () => exploreShortLabelStore.set(false) : undefined;
    }

    // Takes the button's room back for a moment; the observer then confirms it fits and shows it.
    function bringBack(id: string) {
        comingBack = id;
        clearTimeout(comingBackTimer);
        comingBackTimer = setTimeout(() => {
            if (comingBack === id) comingBack = undefined;
        }, 400);
    }

    onDestroy(() => {
        clearTimeout(comingBackTimer);
        clearTimeout(growTimer);
        // The widths read above go with this bar: a bar shown again (it is removed while the chat or the map editor
        // leaves it no room) starts from Explore's full name and measures again, as on first load.
        exploreShortLabelStore.set(false);
    });

    function onMenuItemVisibilityChange(isVisible: boolean, button: RightMenuItem<SvelteComponentTyped>) {
        button.fallsInBurgerMenuStore.set(!isVisible);
        if (!isVisible) closeMenuOfHiddenBarItem(button.id);
        if (isVisible) foldedIds.delete(button.id);
        else foldedIds.add(button.id);
        foldedIds = foldedIds;
        if (isVisible && comingBack === button.id) comingBack = undefined;

        // Let's recompute the first visible item index
        for (let i = 0; i < rightItems.length; i++) {
            if (!get(rightItems[i].fallsInBurgerMenuStore)) {
                firstVisibleItemIndex = i;
                break;
            }
        }
    }
</script>

{#if $phoneTabsStore}
    <PhoneHud />
{:else if tabs && $homeNavPlaceStore === "compact"}
    <CompactHud />
{:else if !$hideActionBarStoreBecauseOfChatBar}
    <ResponsiveActionBar bind:rightDiv bind:actionBarWidth bind:freeWidth centred={!tabs}>
        <div slot="left" class="justify-start flex-none">
            {#if tabs}
                <!-- The panels start here. -->
            {:else if swapped}
                <ProfileMenu />
            {:else}
                <div class="flex relative transition-all duration-150 z-[2]" data-testid="chat-action">
                    {#if !$chatVisibilityStore}
                        <ChatMenuItem chatEnabledInAdmin={showChatButton} last={isSmallScreen ? true : undefined} />
                        {#if !isSmallScreen && showUserListButton}
                            <UserListMenuItem state={showUserListButton ? "normal" : "disabled"} />
                        {/if}
                    {:else}
                        <CloseChatMenuItem />
                    {/if}
                </div>
            {/if}
        </div>

        <div
            slot="center"
            class="@xxs/actions:justify-center justify-end main-action pointer-events-auto {tabs
                ? ''
                : 'min-w-32 @sm/actions:min-w-[192px]'}"
            class:hidden={tabs && $lookingInStore}
        >
            <div
                class="relative z-[1] {tabs
                    ? 'uh-hw uh-surf tabs-hardware'
                    : 'flex justify-center gap-1 @md/actions:gap-2 @xl/actions:gap-4 mx-1 @md/actions:mx-2 @xl/actions:mx-4'}"
            >
                <div class="hidden @sm/actions:flex items-center">
                    <ContextualMenuItems />
                </div>

                <div>
                    <MicAndCamera />
                </div>
            </div>
            <!-- NAV : SILENT BLOCK (bar at the top: under the microphone and camera, as before) -->
            {#if $silentStore && !$mobileLayoutStore}
                <SilentBlock placement="below" />
            {/if}
        </div>

        <!-- NAV : SILENT BLOCK (phones, bar at the bottom: above the whole bar, centred on the screen) -->
        <svelte:fragment slot="overlay">
            {#if $silentStore && $mobileLayoutStore}
                <SilentBlock placement="above" />
            {/if}
        </svelte:fragment>

        <div
            slot="right"
            id="action-wrapper"
            class="flex flex-1 justify-end {tabs ? 'gap-3' : 'gap-1 @md/actions:gap-2 @xl/actions:gap-4'}"
        >
            <div class="flex flex-row flex-0 gap-0">
                {#if rightDiv}
                    {#each rightItems as button, index (button.id)}
                        <VisibilityChecker
                            parent={rightDiv}
                            onVisibilityChange={(visibility) => onMenuItemVisibilityChange(visibility, button)}
                            collapse={desktopBar && comingBack !== button.id}
                            bind:width={itemWidths[button.id]}
                        >
                            <svelte:component
                                this={button.component}
                                {...button.props}
                                first={firstVisibleItemIndex === index}
                                classList={button.props.last && index !== rightItems.length - 1
                                    ? "me-1 @md/actions:me-2 @xl/actions:me-4"
                                    : ""}
                            />
                        </VisibilityChecker>
                    {/each}
                {/if}
            </div>

            <div class="flex justify-end {tabs ? 'items-center gap-3' : 'gap-1 md:gap-2 xl:gap-4'}">
                {#if tabs}
                    {#if pillFits}<RoomPill />{/if}
                    <RoomDoor iconOnly={shortDoor} />
                {:else if swapped}
                    <div class="flex relative transition-all duration-150 z-[2]" data-testid="chat-action">
                        <ChatMenuItem chatEnabledInAdmin={showChatButton} last={true} />
                    </div>
                {:else}
                    <ProfileMenu />
                {/if}
            </div>
        </div>
    </ResponsiveActionBar>
{/if}

<style>
    /* With the tabs: one pill, as round as the ones beside it. */
    .tabs-hardware {
        height: 52px;
        padding: 0 4px;
        border-radius: 26px;
    }
</style>
