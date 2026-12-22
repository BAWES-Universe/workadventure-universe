<script lang="ts">
    import { onMount } from "svelte";
    import type { UniverseRoomDescription, UniverseWorldDescription } from "@workadventure/messages";
    import LL from "../../../i18n/i18n-svelte";
    import { goToRoom } from "../../Home/HomeRooms";
    import { openHomeTab } from "../../Home/HomeTabs";
    import { lookingInStore } from "../../Home/LookIn";
    import { openChat } from "../../Chat/openChat";
    import { navChat } from "../../Chat/Stores/ChatStore";
    import { canOpenOrbit, openOrbitPage } from "../../external-modules/admin-api/index";
    import { exploreFoldedWorldsStore, exploreStore } from "../../Stores/ExploreStore";
    import { mapEditorModeStore } from "../../Stores/MapEditorStore";
    import { adminDashboardActivatedStore, mapEditorMenuVisibleStore } from "../../Stores/MenuStore";
    import { peopleOnlineStore } from "../../Stores/WhoIsHereStore";
    import { analyticsClient } from "../../Administration/AnalyticsClient";
    import { fold } from "../../Utils/foldTransition";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { displayName } from "../Exploration/exploreText";
    import HomeRow from "./HomeRow.svelte";
    import HomeSection from "./HomeSection.svelte";
    import PersonFace from "./PersonFace.svelte";
    import RoomPicture from "./RoomPicture.svelte";
    import WalkInButton from "./WalkInButton.svelte";
    import { IconChevronDown, IconPencil, IconPlanet, IconPlus, IconSearch, IconX } from "@wa-icons";

    /**
     * Where to go: the rooms with people in them now, every room of this universe by world, and who is online. What makes
     * and changes rooms is here too: the room editor, and Orbit's pages for rooms and worlds.
     */

    const FACES_SHOWN = 6;

    // Who is where moves all the time: what is known shows at once, and is read again.
    onMount(() => exploreStore.refresh());

    let search = "";
    $: query = search.trim().toLowerCase();

    interface PlacedRoom {
        room: UniverseRoomDescription;
        world: UniverseWorldDescription;
    }

    function matches(query: string, { room, world }: PlacedRoom): boolean {
        return [room.name, room.description ?? "", world.name].some((text) => text.toLowerCase().includes(query));
    }

    $: allWorlds = $exploreStore.universe?.worlds ?? [];
    $: worlds = allWorlds
        .map((world) => ({
            world,
            rooms: world.rooms.filter((room) => query === "" || matches(query, { room, world })),
        }))
        .filter(({ rooms }) => rooms.length > 0);
    $: live =
        query === ""
            ? allWorlds
                  .flatMap((world) => world.rooms.map((room) => ({ room, world })))
                  .filter(({ room }) => !room.isCurrent && (room.peopleNow ?? 0) > 0)
                  .sort((a, b) => (b.room.peopleNow ?? 0) - (a.room.peopleNow ?? 0))
            : [];

    function toggleWorld(slug: string) {
        exploreFoldedWorldsStore.update((folded) => {
            const next = new Set(folded);
            if (!next.delete(slug)) next.add(slug);
            return next;
        });
    }

    // Looking in, a room's row shows that room; Walk in is its button. In a room, both take the player over there.
    function show(room: UniverseRoomDescription) {
        goToRoom(room.roomUrl, false);
    }
    function walkIn(room: UniverseRoomDescription) {
        goToRoom(room.roomUrl, true);
    }

    function lineOf(room: UniverseRoomDescription, lookingIn: boolean): string | undefined {
        if (room.isCurrent) return lookingIn ? $LL.home.place.lookingIn() : $LL.home.place.youAreHere();
        if ((room.peopleNow ?? 0) > 0) return $LL.home.place.here(room.peopleNow ?? 0);
        return room.description?.trim() || (room.stars > 0 ? $LL.home.space.stars(room.stars) : undefined);
    }

    // One face for a person, however many tabs they have open.
    const myUuid = localUserStore.getLocalUser()?.uuid;
    $: others = [
        ...new Map(
            ($peopleOnlineStore ?? [])
                .filter((person) => person.uuid === undefined || person.uuid !== myUuid)
                .map((person) => [person.uuid ?? person.chatId ?? person.spaceUserId ?? "", person])
        ).values(),
    ];

    function openPeople() {
        navChat.switchToUserList();
        openChat("button");
    }

    function editRoom() {
        analyticsClient.toggleMapEditor(true);
        // The editor works on the map: nothing lies over it.
        openHomeTab("map");
        mapEditorModeStore.switchMode(true);
    }

    $: orbit = $adminDashboardActivatedStore && canOpenOrbit();
</script>

<div class="space-tab" data-testid="spaceTab">
    <div class="space-top">
        <div class="space-search u-glass">
            <IconSearch font-size="18" class="space-search-icon" aria-hidden="true" />
            <input
                type="search"
                autocomplete="off"
                placeholder={$LL.home.space.searchPlaceholder()}
                aria-label={$LL.home.space.searchLabel()}
                data-testid="spaceSearch"
                bind:value={search}
            />
            {#if search !== ""}
                <button
                    type="button"
                    class="space-search-clear"
                    aria-label={$LL.chat.header.clearSearch()}
                    title={$LL.chat.header.clearSearch()}
                    on:click={() => (search = "")}
                >
                    <IconX font-size="16" />
                </button>
            {/if}
        </div>
    </div>

    {#if live.length > 0}
        <HomeSection title={$LL.home.space.liveNow()} testId="liveNow">
            <span slot="note" class="u-count">{live.length}</span>
            <div class="live-row">
                {#each live as { room, world } (room.roomUrl)}
                    <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
                    <div class="live-card" on:click={() => show(room)}>
                        <RoomPicture roomUrl={room.roomUrl} name={room.name} />
                        <div class="live-card-text">
                            <button type="button" class="live-card-name" data-testid="liveRoom"
                                >{displayName(room.name)}</button
                            >
                            <span class="live-card-line">
                                <span class="u-live-dot" aria-hidden="true" />
                                {$LL.home.place.here(room.peopleNow ?? 0)}
                                {#if allWorlds.length > 1}· {displayName(world.name)}{/if}
                            </span>
                        </div>
                        <WalkInButton on:click={() => walkIn(room)} />
                    </div>
                {/each}
            </div>
        </HomeSection>
    {/if}

    {#if !$exploreStore.universe}
        <p class="space-note" role="status">
            {#if $exploreStore.status === "loading"}
                {$LL.actionbar.explore.loading()}
            {:else}
                {$LL.actionbar.explore.failed()}
                <button type="button" class="space-retry" on:click={() => exploreStore.refresh()}>
                    {$LL.actionbar.explore.retry()}
                </button>
            {/if}
        </p>
    {:else if worlds.length === 0}
        <p class="space-note">
            {query === "" ? $LL.actionbar.explore.noRooms() : $LL.actionbar.explore.noRoomFound()}
        </p>
    {:else}
        {#each worlds as { world, rooms } (world.slug)}
            {@const open = query !== "" || !$exploreFoldedWorldsStore.has(world.slug)}
            <section class="world" aria-label={displayName(world.name)}>
                <button
                    type="button"
                    class="world-head"
                    aria-expanded={open}
                    aria-label={(open ? $LL.chat.peopleTab.collapse : $LL.chat.peopleTab.expand)({
                        section: displayName(world.name),
                    })}
                    data-testid="spaceWorld"
                    on:click={() => toggleWorld(world.slug)}
                >
                    <span class="world-name">{displayName(world.name)}</span>
                    <span class="u-count">{world.rooms.length}</span>
                    <IconChevronDown
                        font-size="16"
                        class="world-fold {open ? '' : '-rotate-90 rtl:rotate-90'}"
                        aria-hidden="true"
                    />
                </button>
                {#if open}
                    <div transition:fold>
                        {#each rooms as room (room.roomUrl)}
                            <HomeRow
                                title={displayName(room.name)}
                                current={room.isCurrent}
                                testId="spaceRoom"
                                on:click={() => show(room)}
                            >
                                <RoomPicture slot="picture" roomUrl={room.roomUrl} name={room.name} small />
                                <svelte:fragment slot="line">
                                    {#if room.isCurrent || (room.peopleNow ?? 0) > 0}
                                        <span class="u-live-dot" aria-hidden="true" />
                                    {/if}
                                    {lineOf(room, $lookingInStore) ?? $LL.home.place.nobodyHere()}
                                </svelte:fragment>
                                <svelte:fragment slot="end">
                                    {#if !room.isCurrent || $lookingInStore}
                                        <WalkInButton
                                            label="{$LL.home.place.walkIn()}: {displayName(room.name)}"
                                            on:click={() => walkIn(room)}
                                        />
                                    {/if}
                                </svelte:fragment>
                            </HomeRow>
                        {/each}
                    </div>
                {/if}
            </section>
        {/each}
    {/if}

    {#if query === "" && $peopleOnlineStore}
        <HomeSection
            title={$LL.home.space.peopleOnline()}
            action={$LL.home.space.seeAll()}
            onAction={openPeople}
            testId="peopleOnline"
        >
            <span slot="note" class="u-count">{others.length}</span>
            {#if others.length === 0}
                <p class="space-note start">{$LL.home.space.nobodyElse()}</p>
            {:else}
                <button type="button" class="faces" on:click={openPeople}>
                    {#each others.slice(0, FACES_SHOWN) as person (person.uuid ?? person.chatId ?? person.spaceUserId)}
                        <span class="face">
                            <PersonFace {person} />
                            <span class="face-name">{person.username ?? ""}</span>
                        </span>
                    {/each}
                </button>
            {/if}
        </HomeSection>
    {/if}

    {#if query === "" && ($mapEditorMenuVisibleStore || orbit)}
        <div class="space-tools">
            {#if $mapEditorMenuVisibleStore}
                <HomeRow title={$LL.home.space.editRoom()} testId="spaceEditRoom" on:click={editRoom}>
                    <IconPencil slot="picture" font-size="22" />
                </HomeRow>
            {/if}
            {#if orbit}
                <HomeRow
                    title={$LL.home.space.newRoom()}
                    testId="spaceNewRoom"
                    on:click={() => openOrbitPage("/admin/rooms/new")}
                >
                    <IconPlus slot="picture" font-size="22" />
                </HomeRow>
                <HomeRow
                    title={$LL.home.space.yours()}
                    line={$LL.home.space.yoursHint()}
                    testId="spaceOrbit"
                    on:click={() => openOrbitPage("/admin/space")}
                >
                    <IconPlanet slot="picture" font-size="22" />
                </HomeRow>
            {/if}
        </div>
    {/if}
</div>

<style>
    .space-top {
        padding: 0 16px;
        /* Room for the panel's close button on a computer. */
        padding-inline-end: var(--home-panel-close-room, 16px);
    }
    .space-search {
        position: relative;
        display: flex;
        align-items: center;
        height: 44px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
    }
    .space-search:focus-within {
        border-color: rgba(167, 139, 250, 0.6);
        box-shadow: 0 0 0 3px rgba(134, 41, 252, 0.18);
    }
    .space-search :global(.space-search-icon) {
        position: absolute;
        inset-inline-start: 14px;
        color: rgba(255, 255, 255, 0.6);
        pointer-events: none;
    }
    .space-search input {
        width: 100%;
        height: 100%;
        margin: 0;
        padding: 0 44px 0 40px;
        border: 0;
        border-radius: 999px;
        background: transparent;
        color: #fff;
        font-size: 14px;
    }
    .space-search input:focus {
        outline: none;
        box-shadow: none;
    }
    .space-search input::placeholder {
        color: rgba(255, 255, 255, 0.5);
    }
    .space-search input::-webkit-search-cancel-button {
        -webkit-appearance: none;
        appearance: none;
    }
    .space-search-clear {
        position: absolute;
        inset-inline-end: 4px;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 36px;
        height: 36px;
        margin: 0;
        padding: 0;
        border-radius: 999px;
        background: transparent;
        color: rgba(255, 255, 255, 0.7);
        cursor: pointer;
    }
    .live-row {
        display: flex;
        gap: 10px;
        overflow-x: auto;
        padding: 6px 16px 4px;
        scroll-snap-type: x proximity;
        scroll-padding: 16px;
        scrollbar-width: none;
    }
    .live-row::-webkit-scrollbar {
        display: none;
    }
    .live-card {
        position: relative;
        display: flex;
        flex: none;
        align-items: flex-end;
        gap: 8px;
        width: min(264px, 78%);
        height: 128px;
        padding: 10px;
        box-sizing: border-box;
        overflow: hidden;
        border-radius: 16px;
        background: #1f1c2f;
        scroll-snap-align: start;
        cursor: pointer;
    }
    .live-card :global(.room-picture) {
        position: absolute;
        inset: 0;
    }
    /* The words stay readable over any map. */
    .live-card::after {
        content: "";
        position: absolute;
        inset: 30% 0 0 0;
        background: linear-gradient(180deg, transparent, rgba(10, 8, 20, 0.9));
        pointer-events: none;
    }
    .live-card-text,
    .live-card :global(.walk-in) {
        position: relative;
        z-index: 1;
    }
    .live-card :global(.walk-in) {
        background: rgba(20, 18, 30, 0.85);
    }
    .live-card-text {
        flex: 1 1 auto;
        min-width: 0;
    }
    .live-card-name {
        display: block;
        max-width: 100%;
        margin: 0;
        padding: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        background: transparent;
        color: #fff;
        font-size: 15px;
        font-weight: 700;
        line-height: 20px;
        text-align: start;
        cursor: pointer;
    }
    .live-card-line {
        display: flex;
        align-items: center;
        gap: 6px;
        overflow: hidden;
        white-space: nowrap;
        font-size: 12.5px;
        line-height: 18px;
        color: rgba(255, 255, 255, 0.85);
    }
    .space-tab :global(.home-row-line .u-live-dot) {
        display: inline-block;
        margin-inline-end: 4px;
        vertical-align: 1px;
    }
    .world {
        margin-top: 14px;
    }
    .world-head {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        min-height: 40px;
        margin: 0;
        padding: 0 16px;
        background: transparent;
        color: #fff;
        cursor: pointer;
    }
    .world-head:focus-visible {
        outline: none;
        box-shadow: inset 0 0 0 2px #fff;
    }
    .world-name {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 15px;
        font-weight: 700;
    }
    .world-head :global(.world-fold) {
        flex: none;
        margin-inline-start: auto;
        color: rgba(255, 255, 255, 0.5);
        transition: transform 200ms ease-out;
    }
    .space-note {
        margin: 0;
        padding: 24px 16px;
        text-align: center;
        font-size: 14px;
        color: rgba(255, 255, 255, 0.62);
    }
    .space-note.start {
        padding: 4px 16px;
        text-align: start;
    }
    .space-retry {
        margin: 0;
        padding: 0 4px;
        background: transparent;
        color: #c4b5fd;
        text-decoration: underline;
        text-underline-offset: 2px;
        cursor: pointer;
    }
    .faces {
        display: flex;
        gap: 4px;
        width: calc(100% - 16px);
        margin: 0 8px;
        padding: 6px 4px;
        border-radius: 14px;
        overflow: hidden;
        background: transparent;
        cursor: pointer;
    }
    .faces:focus-visible {
        outline: none;
        box-shadow: inset 0 0 0 2px #fff;
    }
    @media (hover: hover) {
        .faces:hover {
            background: rgba(255, 255, 255, 0.06);
        }
    }
    .face {
        display: flex;
        flex: 0 0 56px;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        min-width: 0;
    }
    .face-name {
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 11.5px;
        color: rgba(255, 255, 255, 0.75);
    }
    .space-tools {
        margin-top: 18px;
        padding-top: 8px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
    }
</style>
