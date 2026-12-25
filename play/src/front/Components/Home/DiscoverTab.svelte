<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import Discover from "../../Artifacts/Discover/Discover.svelte";
    import { destination } from "../../Artifacts/Discover/open";
    import { openTemplateList } from "../../Chat/Bricks/Templates/OpenTemplates";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { myPlacesStore } from "../../Home/OrbitPlaces";
    import { userIsConnected } from "../../Stores/MenuStore";
    import RoomCard from "./RoomCard.svelte";
    import SheetAction from "./SheetAction.svelte";
    import UniverseLibraries from "./UniverseLibraries.svelte";
    import { IconRobot } from "@wa-icons";

    /** What others made and shared, in one page: games, apps, templates to make a Brick from, and the way to your universes. */

    // Something in particular was asked for from elsewhere ("See it in Discover").
    let focus: { artifactId?: string; maker?: string } | undefined;
    $: if ($destination) {
        focus = $destination;
        destination.set(undefined);
    }

    $: rooms = $myPlacesStore.places?.popular ?? [];
    onMount(() => {
        if (!$myPlacesStore.places) myPlacesStore.refresh().catch((error: unknown) => console.error(error));
    });
</script>

<div class="uh-hd">
    <h2 class="uh-h uh-grow">{$LL.home.tabs.discover()}</h2>
</div>
<!-- "list": what Discover scrolls back to where it was. -->
<div class="uh-scroll list discover-tab" data-testid="discoverTab">
    <Discover visible {focus}>
        <div slot="first" class="wide">
            {#if rooms.length > 0}
                <section aria-label={$LL.home.discover.rooms()} data-testid="discoverRooms">
                    <div class="uh-sh">
                        <h3>{$LL.home.discover.rooms()}</h3>
                        <span class="uh-t2 about">{$LL.home.space.openToEveryone()}</span>
                        <button type="button" on:click={() => homeSheetStore.set({ kind: "open", tab: "rooms" })}
                            >{$LL.home.discover.seeAll()}</button
                        >
                    </div>
                    <div class="uh-shelf">
                        {#each rooms as room (room.id)}<RoomCard {room} />{/each}
                    </div>
                </section>
            {/if}
        </div>
        <div slot="libraries" class="wide"><UniverseLibraries /></div>
    </Discover>
    <div class="more uh-box">
        {#if $userIsConnected}
            <SheetAction
                icon={IconRobot}
                color="#f59e0b"
                title={$LL.home.discover.bricks()}
                testId="discoverTemplates"
                on:click={openTemplateList}
            />
        {/if}
    </div>
</div>

<style>
    .more {
        margin-top: 22px;
    }
    /* Its shelves run to the edges of the page, as every other shelf of the home does. */
    .discover-tab :global(.gallery) {
        gap: 0;
        padding: 0 16px;
    }
    .wide {
        margin: 0 -16px;
    }
    .discover-tab :global(.gallery .rail),
    .discover-tab :global(.gallery .chips) {
        margin: 0 -16px;
        padding: 2px 16px 4px;
        scroll-padding: 16px;
        scrollbar-width: none;
    }
    .discover-tab :global(.gallery .chips) {
        gap: 8px;
        padding-block: 10px 4px;
    }
    .discover-tab :global(.gallery form) {
        height: 44px;
        border-color: rgba(255, 255, 255, 0.1);
        background: rgba(255, 255, 255, 0.07);
        color: var(--uh-mut);
    }
    .discover-tab :global(.gallery form button) {
        width: 44px;
        height: 42px;
    }
    /* Under 16px an iPhone zooms the page in when the keyboard opens. */
    .discover-tab :global(.gallery input) {
        height: 100%;
        font-size: 16px;
    }
    .discover-tab :global(.gallery input::placeholder) {
        color: var(--uh-mut);
        font-size: 15px;
    }
    .discover-tab :global(.gallery .chips button) {
        position: relative;
        min-height: 36px;
        padding: 0 13px;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 18px;
        background: rgba(255, 255, 255, 0.05);
        font-size: 13.5px;
        font-weight: 600;
    }
    .discover-tab :global(.gallery .chips button::before) {
        content: "";
        position: absolute;
        inset: -4px -2px;
    }
    .discover-tab :global(.gallery .chips button[aria-pressed="true"]) {
        border-color: transparent;
        background: var(--uh-grad);
        color: #fff;
    }
    .discover-tab :global(.gallery h3) {
        margin: 0;
        font-weight: 600;
    }
    .discover-tab :global(.gallery .title) {
        margin: 20px 0 8px;
    }
    .discover-tab :global(.gallery .title button) {
        min-height: 32px;
        color: #c4b5fd;
    }
    .discover-tab :global(.gallery .rail) {
        gap: 12px;
    }
    .discover-tab :global(.gallery .rail article) {
        flex: 0 0 156px;
    }
    .discover-tab :global(.gallery .cover) {
        border-radius: 14px;
    }
</style>
