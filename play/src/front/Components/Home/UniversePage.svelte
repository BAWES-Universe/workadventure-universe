<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { countLocaleStore } from "../../Home/Digits";
    import { openOrbitPage } from "../../external-modules/admin-api/index";
    import { orbitInReachStore } from "../../Home/OrbitReach";
    import { hereNowByUniverseStore } from "../../Home/HereNow";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import type { OpenUniverse, UniverseTab } from "../../Home/HomeUniverse";
    import { homeUniverseStore } from "../../Home/HomeUniverse";
    import { liveNowStore } from "../../Home/LivePlaces";
    import { roleIn, roomUrlOf } from "../../Home/OrbitPlaces";
    import { homePeopleStore } from "../../Home/People";
    import { sayHour } from "../../Home/placeWords";
    import { universeOf } from "../../Home/RoomFacts";
    import { openUniverseInvite } from "../../Home/UniverseInvite";
    import { sameRoom } from "../../Chat/Components/Room/DirectChat/PartnerNowIn";
    import LibraryTab from "../../Artifacts/Library/LibraryTab.svelte";
    import { openYourArtifacts } from "../../Artifacts/openYourArtifacts";
    import Badge from "./Badge.svelte";
    import PersonRow from "./PersonRow.svelte";
    import PlaceNumbers from "./PlaceNumbers.svelte";
    import PlaceStar from "./PlaceStar.svelte";
    import RoleName from "./RoleName.svelte";
    import RoomCard from "./RoomCard.svelte";
    import RoomPicture from "./RoomPicture.svelte";
    import {
        IconArrowLeft,
        IconDots,
        IconDoor,
        IconLock,
        IconPlus,
        IconStar,
        IconUserPlus,
        IconUsers,
        IconWorld,
    } from "@wa-icons";

    /** One universe: its rooms by world, the people in it now, and what its team shares. */
    export let universe: OpenUniverse;

    const read = universeOf(universe.id);
    const TABS: UniverseTab[] = ["rooms", "people", "library"];

    $: words = $LL.home.space;
    $: tabNames = { rooms: words.tabRooms(), people: words.tabPeople(), library: words.tabLibrary() };
    $: orbit = $orbitInReachStore;
    $: places = $read.places;
    $: about = places?.universe;
    $: name = about?.name ?? universe.name;
    $: role = about && roleIn(about);
    $: runs = role === "owner" || role === "admin";
    $: worlds = places?.worlds ?? [];
    $: rooms = worlds.flatMap((world) => world.rooms);
    $: builds = worlds.some((world) => world.canBuild);
    const PLACE_MARK = "¤";
    $: here = $hereNowByUniverseStore.get(universe.id) ?? 0;
    $: numbers = about && [
        { name: words.hereNowLabel(), value: here.toLocaleString($countLocaleStore), live: here > 0 },
        {
            name: words.visitsThisWeek(),
            value: about.visitsThisWeek.toLocaleString($countLocaleStore),
            // Who runs it may see who they were, on the page for that.
            run: orbit && runs ? () => manage("/visitors") : undefined,
        },
        { name: words.worlds(), value: worlds.length.toLocaleString($countLocaleStore) },
        { name: words.rooms(), value: rooms.length.toLocaleString($countLocaleStore) },
    ];
    // Its place stands out, wherever the sentence has it.
    $: rankWords = words.rank({ place: PLACE_MARK, of: about?.rank?.of ?? 0 }).split(PLACE_MARK);
    $: intro = [about?.description?.trim(), about?.runBy ? words.runBy({ name: about.runBy }) : undefined]
        .filter(Boolean)
        .join(" · ");
    // The band shows a room with people in it, or its first one.
    $: shown =
        rooms.find((room) =>
            $liveNowStore.places.some(({ url, count }) => count > 0 && sameRoom(url, roomUrlOf(room.playPath)))
        ) ?? rooms[0];
    $: people = $homePeopleStore.online.filter(
        ({ place }) => place && rooms.some((room) => sameRoom(place.url, roomUrlOf(room.playPath)))
    );

    function manage(page = "") {
        openOrbitPage(`/admin/universes/${encodeURIComponent(universe.id)}${page}`);
    }
</script>

<div class="band">
    <span class="band-picture">
        <RoomPicture roomUrl={shown ? roomUrlOf(shown.playPath) : universe.id} name={shown ? shown.name : ""} />
    </span>
    <button
        type="button"
        class="uh-ib"
        aria-label={words.back()}
        data-testid="universeBack"
        on:click={() => homeUniverseStore.close()}
    >
        <IconArrowLeft font-size="20" class="rtl:-scale-x-100" />
    </button>
    <span class="uh-grow" />
    {#if about?.canInvite}
        <button
            type="button"
            class="uh-ib"
            aria-label={words.inviteTo({ universe: name })}
            title={words.invite()}
            data-testid="universeInvite"
            on:click={() => openUniverseInvite({ id: universe.id, name })}
        >
            <IconUserPlus font-size="20" />
        </button>
    {/if}
    <button
        type="button"
        class="uh-ib"
        aria-label={words.moreOf({ universe: name })}
        data-testid="universeMore"
        on:click={() =>
            homeSheetStore.set({ kind: "universe", universe: { id: universe.id, name }, role: role ?? undefined })}
    >
        <IconDots font-size="20" />
    </button>
</div>
<div class="title">
    <Badge id={universe.id} {name} />
    <div class="uh-grow title-text">
        <h2 class="uh-h" data-testid="universeName">{name}</h2>
        <p class="uh-t2">
            {#if role}<RoleName {role} />{/if}
            {#if about}
                {#if role}<span aria-hidden="true">·</span>{/if}
                {#if here > 0}
                    <span class="uh-dot" />{words.hereNow(here)}
                {:else}
                    {words.memberCount(about.members)}
                {/if}
            {/if}
        </p>
    </div>
    {#if about}
        <PlaceStar
            place={{ id: universe.id, name, stars: about.stars, starred: about.starred }}
            kind="universe"
            onCard={false}
            testId="universeStar"
        />
    {/if}
</div>
<div class="uh-seg" role="tablist" aria-label={name}>
    {#each TABS as tab (tab)}
        <button
            type="button"
            role="tab"
            aria-selected={universe.tab === tab}
            data-testid="universeTab"
            on:click={() => homeUniverseStore.showTab(tab)}>{tabNames[tab]}</button
        >
    {/each}
</div>

{#if universe.tab === "library"}
    <div class="library" data-testid="universeLibrary">
        {#if role}
            <LibraryTab visible teamId={universe.id} onlyThisTeam on:yours={openYourArtifacts} />
        {:else if about}
            <p class="uh-hint library-closed">{words.libraryClosed()}</p>
        {/if}
    </div>
{:else}
    <div class="uh-scroll" data-testid="universePage">
        {#if universe.tab === "rooms"}
            {#if places || $read.status === "loading"}<PlaceNumbers {numbers} wide />{/if}
            {#if about?.rank && about.rank.position <= 3 && about.rank.position < about.rank.of}
                <p class="uh-hint about">
                    {rankWords[0]}<b class="uh-rank">#{about.rank.position.toLocaleString($countLocaleStore)}</b
                    >{rankWords[1]}
                </p>
            {/if}
            {#if intro}<p class="uh-hint about">{intro}</p>{/if}
            {#each worlds as world (world.id)}
                <section aria-label={world.name}>
                    <div class="uh-wh">
                        <div class="uh-grow">
                            <h3>
                                {world.name}{#if !world.open}<IconLock
                                        font-size="14"
                                        class="uh-lock"
                                        aria-label={words.private()}
                                    />{/if}
                            </h3>
                            <p class="uh-t2" data-testid="worldAccess">
                                {world.open ? words.openToEveryone() : words.onlyItsMembers()}{world.description
                                    ? ` · ${world.description}`
                                    : ""}
                            </p>
                            <p class="uh-t2 world-facts">
                                {[
                                    words.roomCount(world.rooms.length),
                                    words.memberCount(world.members),
                                    ...(world.peakHourUtc === null
                                        ? []
                                        : [
                                              words.busiestHourAt({
                                                  hour: sayHour(world.peakHourUtc, $countLocaleStore),
                                              }),
                                          ]),
                                ].join(" · ")}
                                {#if world.stars > 0}
                                    · <IconStar font-size="12" class="world-star" aria-hidden="true" />&#8202;<span
                                        class="sr-only">{words.stars(world.stars)}</span
                                    ><span aria-hidden="true">{world.stars}</span>
                                {/if}
                            </p>
                        </div>
                        {#if orbit && world.canBuild}
                            <button
                                type="button"
                                class="uh-ib g"
                                aria-label={words.newRoomIn({ world: world.name })}
                                title={words.newRoom()}
                                data-testid="worldNewRoom"
                                on:click={() =>
                                    openOrbitPage(`/admin/rooms/new?worldId=${encodeURIComponent(world.id)}`)}
                            >
                                <IconPlus font-size="20" />
                            </button>
                        {/if}
                    </div>
                    <div class="uh-grid">
                        {#each world.rooms as room (room.id)}<RoomCard {room} inUniverse />{/each}
                    </div>
                </section>
            {/each}
            {#if places && rooms.length === 0}
                <div class="uh-none">
                    <span class="uh-mut"><IconDoor font-size="34" /></span>
                    <h3 class="uh-h">{words.noRooms()}</h3>
                    <p>{words.noRoomsHint()} {runs || builds ? words.noRoomsBuild() : ""}</p>
                    {#if orbit && (runs || builds)}
                        <button type="button" class="uh-cta" on:click={() => openOrbitPage("/admin/rooms/new")}>
                            {words.newRoom()}
                        </button>
                    {/if}
                </div>
            {:else if !places && $read.status === "loading"}
                <div class="uh-grid" aria-hidden="true">
                    {#each [0, 1, 2, 3] as card (card)}<span class="uh-sk card" />{/each}
                </div>
            {:else if !places}
                <div class="uh-none" role="status">
                    <h3 class="uh-h">{words.failed()}</h3>
                    <p>{words.failedHint()}</p>
                </div>
            {/if}
            {#if orbit && role === "owner"}
                <div class="wide">
                    <button
                        type="button"
                        class="uh-sec"
                        data-testid="universeNewWorld"
                        on:click={() =>
                            openOrbitPage(`/admin/worlds/new?universeId=${encodeURIComponent(universe.id)}`)}
                    >
                        <IconWorld font-size="20" />{words.newWorld()}
                    </button>
                </div>
            {/if}
        {:else}
            <div class="uh-sh">
                <h3>{words.online()}</h3>
                <span class="uh-count q">{people.length}</span>
                {#if orbit && runs}
                    <button type="button" on:click={() => manage("/members")}>{words.invite()}</button>
                {/if}
            </div>
            {#each people as person (person.uuid)}
                <PersonRow {person} />
            {:else}
                <p class="uh-mut quiet">{words.noPeople()}</p>
            {/each}
            {#if orbit && about && role}
                <div class="wide">
                    <button
                        type="button"
                        class="uh-sec"
                        data-testid="universeMembers"
                        on:click={() => manage("/members")}
                    >
                        <IconUsers font-size="20" />{(runs ? words.allMembersAndRoles : words.allMembersCount)(
                            about.members
                        )}
                    </button>
                </div>
            {/if}
        {/if}
    </div>
{/if}

<style>
    .band {
        position: relative;
        display: flex;
        flex: none;
        align-items: flex-start;
        gap: 8px;
        height: 104px;
        padding: 12px;
        overflow: hidden;
    }
    .band-picture {
        position: absolute;
        inset: 0;
    }
    .band::after {
        content: "";
        position: absolute;
        inset: 0;
        background: linear-gradient(rgba(20, 18, 30, 0.1) 30%, #1a1728);
        pointer-events: none;
    }
    :global(.uh) .band .uh-ib {
        z-index: 1;
        background: rgba(20, 18, 30, 0.82);
    }
    .title {
        position: relative;
        z-index: 1;
        display: flex;
        flex: none;
        align-items: center;
        gap: 12px;
        margin-top: -22px;
        padding: 0 16px 10px;
    }
    .title :global(.uh-pic) {
        width: 56px;
        height: 56px;
        border-radius: 18px;
        font-size: 18px;
        box-shadow: 0 0 0 3px #1a1728;
    }
    .title-text {
        padding-top: 18px;
    }
    .title-text h2 {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .title-text .uh-t2 {
        display: flex;
        align-items: center;
        gap: 5px;
    }
    .title :global(.uh-star-big) {
        margin-top: 16px;
        background: none;
    }
    .about {
        margin: 0 16px 4px;
    }
    .world-facts {
        color: #cfc9e6;
        white-space: normal;
    }
    .world-facts :global(.world-star) {
        display: inline;
        vertical-align: -1px;
    }
    .wide {
        padding: 14px 16px;
    }
    :global(.uh) .wide .uh-sec {
        width: 100%;
    }
    .quiet {
        padding: 6px 16px 10px;
        font-size: 14px;
    }
    .card {
        height: 160px;
        border-radius: 20px;
    }
    .library-closed {
        padding: 20px 16px;
    }
    .library {
        position: relative;
        display: flex;
        flex: 1 1 auto;
        flex-direction: column;
        min-height: 0;
        padding-bottom: var(--u-home-bar-space, 0px);
    }
</style>
