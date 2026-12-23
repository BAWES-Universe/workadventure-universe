<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import type { HomeTab } from "../../Home/HomePanelStore";
    import { currentPlayerWokaStore } from "../../Stores/CurrentPlayerWokaStore";
    import Woka from "../Woka/Woka.svelte";
    import RoomPicture from "./RoomPicture.svelte";
    import { IconCompass, IconMap, IconMessageCircle, IconTelescope, IconUserCircle } from "@wa-icons";

    /**
     * One of the five tabs: an icon in a pill that fills with the brand's gradient while it is open, its name under it.
     * Map shows the place itself, ringed while you are in it, and You shows your avatar.
     */
    export let tab: HomeTab;
    export let current: boolean;
    export let count = 0;
    /** The room the Map tab goes to. */
    export let place: { url: string; name: string } | undefined = undefined;
    /** The player is in that room, not only looking in. */
    export let inPlace = false;

    const icons = {
        chats: IconMessageCircle,
        space: IconTelescope,
        map: IconMap,
        discover: IconCompass,
        you: IconUserCircle,
    };

    $: name = $LL.home.tabs[tab]();
</script>

<button
    type="button"
    class="home-tab {tab}"
    class:current
    class:in-place={inPlace && tab === "map"}
    aria-current={current ? "page" : undefined}
    aria-label={count > 0 ? $LL.home.tabs.withCount({ name, count }) : name}
    data-testid="homeTab-{tab}"
    on:click
>
    {#if tab === "map" && place}
        <span class="home-tab-place"><RoomPicture roomUrl={place.url} name={place.name} view="spot" /></span>
    {:else}
        <span class="home-tab-icon">
            {#if tab === "you"}
                {#if $currentPlayerWokaStore}
                    <span class="home-tab-avatar"><Woka src={$currentPlayerWokaStore} customWidth="28px" /></span>
                {/if}
            {/if}
            {#if tab !== "you" || !$currentPlayerWokaStore}
                <svelte:component this={icons[tab]} font-size="22" />
            {/if}
            {#if count > 0}
                <span class="uh-count home-tab-count" aria-hidden="true">{count > 99 ? "99+" : count}</span>
            {/if}
        </span>
    {/if}
    <span class="home-tab-name" aria-hidden="true">{name}</span>
</button>

<style>
    .home-tab.home-tab {
        --tab-icon-w: 50px;
        --tab-icon-h: 30px;
        position: relative;
        display: flex;
        flex: 1 1 0;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 3px;
        min-width: 0;
        color: rgba(255, 255, 255, 0.72);
        /* Longer names, such as the German one for Discover, fit five across the smallest phones. */
        font-size: clamp(9.5px, 3vw, 11.5px);
        font-weight: 600;
        line-height: 1.35;
    }
    .home-tab-icon,
    .home-tab-place {
        position: relative;
        display: grid;
        place-items: center;
        width: var(--tab-icon-w);
        height: var(--tab-icon-h);
        border-radius: 17px;
        transition: background-color 150ms ease, box-shadow 150ms ease;
    }
    .home-tab-place {
        overflow: hidden;
        border-radius: 12px;
        box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.28);
    }
    .current .home-tab-place,
    .in-place .home-tab-place {
        box-shadow: 0 0 0 2px #a78bfa, 0 0 14px rgba(134, 41, 252, 0.8);
    }
    .home-tab-name {
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .home-tab-avatar {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 30px;
        height: 30px;
        overflow: hidden;
        border-radius: 15px;
        background: #3a3560;
    }
    .home-tab-avatar.hidden {
        display: none;
    }
    .home-tab-count {
        position: absolute;
        top: -4px;
        inset-inline-end: 0;
        /* A thin ink ring keeps the count apart from the icon it sits on. */
        box-shadow: 0 0 0 2px #1a1727;
    }
    .home-tab.current {
        color: #fff;
    }
    .current .home-tab-icon {
        background: linear-gradient(90deg, #8629fc, #4156f6);
    }
    @media (hover: hover) {
        .home-tab:hover {
            color: #fff;
        }
        .home-tab:hover:not(.current) .home-tab-icon {
            background-color: rgba(255, 255, 255, 0.08);
        }
    }
    .home-tab:active:not(.current) .home-tab-icon {
        background-color: rgba(255, 255, 255, 0.12);
    }
    .home-tab:focus-visible {
        outline: none;
    }
    .home-tab:focus-visible .home-tab-icon,
    .home-tab:focus-visible .home-tab-place {
        box-shadow: 0 0 0 2px #fff;
    }
</style>
