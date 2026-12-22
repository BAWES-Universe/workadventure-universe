<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import type { HomeTab } from "../../Home/HomePanelStore";
    import WokaFromUserId from "../Woka/WokaFromUserId.svelte";
    import { IconCompass, IconMap, IconMessageCircle, IconTelescope, IconUserCircle } from "@wa-icons";

    /** One of the five tabs: an icon in a pill that fills with the brand's gradient while it is open, its name under it. */
    export let tab: HomeTab;
    export let current: boolean;
    export let count = 0;

    const icons = {
        chats: IconMessageCircle,
        space: IconTelescope,
        map: IconMap,
        discover: IconCompass,
        you: IconUserCircle,
    };

    let avatarShown = false;
    $: name = $LL.home.tabs[tab]();
</script>

<button
    type="button"
    class="home-tab"
    class:current
    aria-current={current ? "page" : undefined}
    aria-label={count > 0 ? $LL.home.tabs.withCount({ name, count }) : name}
    data-testid="homeTab-{tab}"
    on:click
>
    <span class="home-tab-icon">
        {#if tab === "you"}
            <span class="home-tab-avatar" class:hidden={!avatarShown}>
                <WokaFromUserId userId={-1} placeholderSrc="" customWidth="26px" bind:resolved={avatarShown} />
            </span>
        {/if}
        {#if tab !== "you" || !avatarShown}
            <svelte:component this={icons[tab]} font-size="22" />
        {/if}
        {#if count > 0}
            <span class="u-badge home-tab-badge" aria-hidden="true">{count > 99 ? "99+" : count}</span>
        {/if}
    </span>
    <span class="home-tab-name" aria-hidden="true">{name}</span>
</button>

<style>
    .home-tab {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 3px;
        flex: 1 1 0;
        min-width: 0;
        height: 56px;
        margin: 0;
        padding: 0;
        border: 0;
        background: transparent;
        color: rgba(255, 255, 255, 0.72);
        font: inherit;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
    }
    .home-tab-icon {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 52px;
        height: 30px;
        border-radius: 999px;
        transition: background-color 150ms ease;
    }
    .home-tab-name {
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 11px;
        font-weight: 600;
        line-height: 14px;
    }
    .home-tab-avatar {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 28px;
    }
    .home-tab-avatar.hidden {
        display: none;
    }
    .home-tab-badge {
        position: absolute;
        top: -4px;
        inset-inline-end: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        min-width: 18px;
        height: 18px;
        padding: 0 5px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 700;
        line-height: 1;
        font-variant-numeric: tabular-nums;
        /* A thin ink ring keeps the count apart from the icon it sits on. */
        box-shadow: 0 0 0 2px #14121e;
    }
    @media (hover: hover) {
        .home-tab:hover {
            color: #fff;
        }
        .home-tab:hover:not(.current) .home-tab-icon {
            background: rgba(255, 255, 255, 0.08);
        }
    }
    .home-tab:active:not(.current) .home-tab-icon {
        background: rgba(255, 255, 255, 0.12);
    }
    .home-tab.current {
        color: #fff;
    }
    .home-tab.current .home-tab-icon {
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .home-tab:focus-visible {
        outline: none;
    }
    .home-tab:focus-visible .home-tab-icon {
        box-shadow: 0 0 0 2px #fff;
    }
</style>
