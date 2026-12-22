<script lang="ts">
    import { clickOutside } from "svelte-outside";
    import { availabilityStatusStore } from "../../../Stores/MediaStore";

    import { gameManager } from "../../../Phaser/Game/GameManager";
    import { barItemsInMenuStore, openedMenuStore } from "../../../Stores/MenuStore";
    import { LL } from "../../../../i18n/i18n-svelte";
    import Woka from "../../Woka/WokaFromUserId.svelte";
    import ChevronDownIcon from "../../Icons/ChevronDownIcon.svelte";
    import XIcon from "../../Icons/XIcon.svelte";
    import MenuBurgerIcon from "../../Icons/MenuBurgerIcon.svelte";
    import { getColorHexOfStatus, getStatusLabel } from "../../../Utils/AvailabilityStatus";
    import { createFloatingUiActions } from "../../../Utils/svelte-floatingui";
    import ProfileMenuContent from "./ProfileMenuContent.svelte";

    let userName = gameManager.getPlayerName() || "";
    let profileButton: HTMLButtonElement;

    // Escape closes the open menu and puts the focus back on its button, so the keyboard picks up where it was.
    function closeOnEscape(event: KeyboardEvent) {
        if (event.key !== "Escape" || $openedMenuStore !== "profileMenu") return;
        event.stopPropagation();
        openedMenuStore.close("profileMenu");
        profileButton?.focus();
    }

    const [floatingUiRef, floatingUiContent, arrowAction] = createFloatingUiActions(
        {
            placement: "bottom-end",
        },
        8
    );
</script>

<svelte:window on:keydown={closeOnEscape} />

<div data-testid="action-user" class="flex items-center transition-all pointer-events-auto">
    <!-- A real button: Tab reaches it, Enter and Space open the menu, and screen readers announce it. -->
    <button
        type="button"
        class="group profile-button u-surface-flat rounded-xl h-16 @sm/actions:h-14 @xl/actions:h-16 p-2 cursor-pointer text-start"
        aria-label={$LL.menu.icon.open.menu()}
        aria-haspopup="menu"
        aria-expanded={$openedMenuStore === "profileMenu"}
        bind:this={profileButton}
        use:floatingUiRef
        on:click|preventDefault={() => {
            openedMenuStore.toggle("profileMenu");
        }}
    >
        <div
            class="profile-burger h-12 w-12 @sm/actions:h-10 @sm/actions:w-10 @xl/actions:h-12 @xl/actions:w-12 p-1 m-0 items-center justify-center flex @md/actions:hidden"
        >
            {#if $openedMenuStore !== "profileMenu"}
                <!-- pointer-events-none is important for clickOutside to work. Otherwise, the
                     SVG is the target of the click, is removed from the DOM on click and considered to be
                     outside the main div -->
                <MenuBurgerIcon classList="pointer-events-none" />
            {:else}
                <XIcon classList="pointer-events-none" />
            {/if}
        </div>
        <div
            class="profile-pill hidden @md/actions:flex items-center h-full rounded-full transition-colors gap-2 pl-0 pr-3"
        >
            <div
                class="overflow-hidden p-2 flex items-center justify-center rounded-full h-full aspect-square relative"
            >
                <Woka userId={-1} placeholderSrc="" customWidth="30px" />
            </div>
            <div class="grow flex flex-row @xl/actions:flex-col justify-start text-start pr-2">
                <div
                    class="font-bold text-white leading-5 whitespace-nowrap select-none text-base @sm/actions:text-sm @xl/actions:text-base order-last @xl/actions:order-first flex items-center"
                >
                    <!-- Names can be 32 letters long: cut a long one, so the menu never pushes the bar apart. -->
                    <span class="truncate max-w-[11rem]" title={userName}>{userName}</span>
                </div>
                <div class="text-xxs bold whitespace-nowrap select-none flex items-center">
                    <div
                        class="aspect-square h-2 w-2 rounded-full me-1.5"
                        style="background-color: {getColorHexOfStatus($availabilityStatusStore)}"
                    />
                    <div
                        class="hidden @xl/actions:block"
                        style="color: {getColorHexOfStatus($availabilityStatusStore)};filter: brightness(200%);"
                    >
                        {getStatusLabel($availabilityStatusStore)}
                    </div>
                </div>
            </div>
            <div>
                <ChevronDownIcon
                    strokeWidth="2"
                    classList="transition-all opacity-50 {$openedMenuStore === 'profileMenu' ? 'rotate-180' : ''}"
                    height="h-4"
                    width="w-4"
                />
            </div>
        </div>
    </button>
    {#if $openedMenuStore === "profileMenu"}
        <!-- before:content-[''] before:absolute before:w-0 before:h-0 before:-top-[14px] before:right-6 before:border-solid before:border-8 before:border-transparent before:border-b-contrast/80 -->
        <!-- The whole menu stays on screen on a phone, however many items fall into it (logged in, apps, map tools,
             script items): the box is capped to the visible height minus the action bar, and scrolls inside. -->
        <div
            class="profile-menu absolute top-0 left-0 z-10 flex flex-col u-surface rounded-2xl p-1 w-64 max-w-[calc(100vw-10px)] text-white select-none"
            data-testid="profile-menu"
            use:floatingUiContent
            use:clickOutside={() => {
                openedMenuStore.close("profileMenu");
            }}
        >
            <div class="u-surface-arrow" use:arrowAction />
            <div class="profile-menu-scroll p-0 m-0 list-none overflow-y-auto overscroll-contain rounded-[12px]">
                <ProfileMenuContent
                    on:close={() => openedMenuStore.close("profileMenu")}
                    barItems={$barItemsInMenuStore}
                />
            </div>
        </div>
    {/if}
</div>

<style>
    /* Never taller than what is visible above (phone) or below (desktop) the action bar: 6rem covers the bar at its
       tallest (16px padding + 64px button), the 8px gap to it and an 8px margin at the far edge. dvh follows the
       phone's browser bars; vh is the fallback for older browsers. */
    .profile-menu {
        max-height: calc(100vh - 6rem);
        max-height: calc(100dvh - 6rem);
    }
    .profile-menu-scroll {
        flex: 1 1 auto;
        min-height: 0;
        -webkit-overflow-scrolling: touch;
    }
    /* The name and status light up only where hovering exists; a tap on a phone leaves nothing behind. */
    @media (hover: hover) {
        .group:hover .profile-pill {
            background-color: rgba(255, 255, 255, 0.08);
        }
    }
    /* Pressed (a tap on a phone, a click), and open: the bar's pressed grey, on the round burger or the name pill.
       Open is grey, not the gradient, which means switched on. */
    .profile-burger {
        border-radius: 9999px;
        transition: background-color 150ms ease;
    }
    .profile-button:active .profile-burger,
    .profile-button:active .profile-pill {
        background-color: rgba(255, 255, 255, 0.12);
    }
    .profile-button[aria-expanded="true"] .profile-burger,
    .profile-button[aria-expanded="true"] .profile-pill {
        background-color: rgba(255, 255, 255, 0.14);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1);
    }
    /* Reached with the keyboard: the same white ring as the bar's other buttons. */
    .profile-button:focus-visible {
        outline: none;
    }
    .profile-button:focus-visible .profile-pill,
    .profile-button:focus-visible .profile-burger {
        border-radius: 9999px;
        box-shadow: inset 0 0 0 2px #fff;
    }
    /* Touch: the same 64px pill as the other controls, whatever the width. */
    @media (pointer: coarse) {
        .profile-button.profile-button {
            height: 4rem;
        }
        .profile-burger.profile-burger {
            height: 3rem;
            width: 3rem;
        }
    }
</style>
