<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { goToRoom, walkInHere } from "../../../Home/HomeRooms";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { homeToastStore } from "../../../Home/HomeToast";
    import { liveNowStore, quietPlace } from "../../../Home/LivePlaces";
    import { lookersStore, lookingInStore } from "../../../Home/LookIn";
    import { homePeopleStore, peopleIn } from "../../../Home/People";
    import { roomFacts, starsOfStore, toggleStar, universeOf } from "../../../Home/RoomFacts";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import { sameRoom } from "../../../Chat/Components/Room/DirectChat/PartnerNowIn";
    import { openChat } from "../../../Chat/openChat";
    import { navChat } from "../../../Chat/Stores/ChatStore";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import { enterExploreTheRoom } from "../../../Phaser/Game/MapEditor/ExploreTheRoom";
    import { inviteUserActivated } from "../../../Stores/MenuStore";
    import { whoIsHereStore } from "../../../Stores/WhoIsHereStore";
    import { openHomeTab } from "../../../Home/HomeTabs";
    import { chatSheetLayoutStore } from "../../../Chat/ChatSheetStore";
    import { findPersonalDesk, walkToPersonalDesk } from "../../ActionBar/MenuIcons/ProfileActions";
    import WokaFromUserId from "../../Woka/WokaFromUserId.svelte";
    import HomeSheet from "../HomeSheet.svelte";
    import PersonRow from "../PersonRow.svelte";
    import RoomRow from "../RoomRow.svelte";
    import SheetAction from "../SheetAction.svelte";
    import {
        IconArmchair,
        IconEye,
        IconRobot,
        IconStar,
        IconStarFilled,
        IconTools,
        IconUserPlus,
        IconWorldSearch,
    } from "@wa-icons";

    /** The place on screen: who is here, how many look in, what one can do here, and the rooms around it. */

    $: words = $LL.home.place;
    $: roomUrl = $whoIsHereStore.roomUrl;
    $: name = $whoIsHereStore.roomName ?? words.thisRoom();
    $: facts = roomUrl ? roomFacts(roomUrl) : undefined;
    $: people = peopleIn($homePeopleStore, roomUrl);
    // The ones listed, and the ones only counted: a person who hides where they are has no row.
    $: count = Math.max($whoIsHereStore.here?.people ?? 0, people.length + ($lookingInStore ? 0 : 1));
    $: bricks = $whoIsHereStore.here?.bots ?? 0;

    $: universeId = $facts?.universe.id;
    $: universe = universeId ? universeOf(universeId) : undefined;
    $: all = ($universe?.places?.worlds ?? [])
        .flatMap((world) => world.rooms)
        .map((room) => {
            const place = quietPlace(room);
            return $liveNowStore.places.find((live) => sameRoom(live.url, place.url)) ?? place;
        });
    $: others = all.filter(({ url }) => !sameRoom(url, roomUrl));
    // The one you are in comes first. Looking in, it is what this sheet is about already.
    $: rooms = $lookingInStore ? others : [...all.filter(({ url }) => sameRoom(url, roomUrl)), ...others];

    const me = gameManager.getPlayerName() ?? localUserStore.getName() ?? "";
    const desk = findPersonalDesk();

    function showMap() {
        homeSheetStore.set(undefined);
        if ($chatSheetLayoutStore) openHomeTab("map");
    }

    function lookAround() {
        showMap();
        enterExploreTheRoom();
    }

    function tools() {
        if ($lookingInStore) homeToastStore.show(words.walkInFirst(), { label: words.walkIn(), run: walkInHere });
        else homeSheetStore.open({ kind: "tools" });
    }

    function toDesk() {
        showMap();
        walkToPersonalDesk().catch((error: unknown) => console.error(error));
    }

    function everyone() {
        homeSheetStore.set(undefined);
        navChat.switchToUserList();
        openChat("button");
    }

    $: starred = $facts !== undefined && $starsOfStore($facts).starred;
    function star() {
        if ($facts) toggleStar($facts).catch((error: unknown) => console.error(error));
    }
</script>

<HomeSheet label={name} title={name}>
    <div class="uh-scroll">
        <div class="uh-stat">
            {#if $inviteUserActivated}
                <button
                    type="button"
                    class="uh-tile"
                    data-testid="placeInvite"
                    on:click={() => homeSheetStore.open({ kind: "invite" })}
                >
                    <IconUserPlus font-size="22" />{words.invite()}
                </button>
            {/if}
            {#if $facts}
                <button type="button" class="uh-tile" aria-pressed={starred} data-testid="placeStar" on:click={star}>
                    {#if starred}
                        <IconStarFilled font-size="22" class="star" />{words.starred()}
                    {:else}
                        <IconStar font-size="22" />{words.star()}
                    {/if}
                </button>
            {/if}
            <button type="button" class="uh-tile" data-testid="placeLookAround" on:click={lookAround}>
                <IconWorldSearch font-size="22" />{words.lookAround()}
            </button>
            <button type="button" class="uh-tile" data-testid="placeTools" on:click={tools}>
                <IconTools font-size="22" />{words.mapTools()}
            </button>
        </div>
        {#if desk && !desk.inside && !$lookingInStore}
            <div class="desk">
                <SheetAction icon={IconArmchair} title={words.yourDesk()} testId="placeDesk" on:click={toDesk} />
            </div>
        {/if}

        <div class="uh-sh">
            <h3>{words.hereNow()}</h3>
            <span class="uh-count q" data-testid="placeCount">{count}</span>
            {#if count > 1}
                <button type="button" on:click={everyone}>{words.seeAllPeople()}</button>
            {/if}
        </div>
        {#each people as person (person.uuid)}
            <PersonRow {person} sayWhere={false} />
        {/each}
        {#if !$lookingInStore}
            <div class="uh-row k" data-testid="placeYou">
                <span class="uh-pic m">
                    <WokaFromUserId userId={-1} placeholderSrc="" customWidth="32px" />
                    <span class="uh-dot" />
                </span>
                <span class="uh-grow">
                    <span class="uh-t1">{me}</span>
                    <span class="uh-t2">{words.youInRoom()}</span>
                </span>
            </div>
        {:else if count === 0}
            <p class="uh-row k uh-mut">{words.nobodyInside()}</p>
        {/if}
        {#if bricks > 0}
            <div class="uh-row k">
                <span class="uh-pic m"><IconRobot font-size="20" /></span>
                <span class="uh-t1">{words.bricksHere(bricks)}</span>
            </div>
        {/if}
        {#if !$lookingInStore && $lookersStore > 0}
            <div class="uh-row k" data-testid="placeLookers">
                <span class="uh-pic m lookers"><IconEye font-size="20" /></span>
                <span class="uh-grow">
                    <span class="uh-t1">{words.lookers($lookersStore)}</span>
                    <span class="uh-t2 whole">{words.lookersHint()}</span>
                </span>
            </div>
        {/if}

        {#if $facts && others.length > 0}
            <div class="uh-sh"><h3>{words.roomsIn({ universe: $facts.universe.name })}</h3></div>
            <div class="uh-box">
                {#each rooms as place (place.url)}
                    <RoomRow {place} sayUniverse={false} />
                {/each}
            </div>
        {/if}
    </div>
    {#if $lookingInStore && roomUrl}
        <div class="uh-foot">
            <button
                type="button"
                class="uh-cta"
                data-testid="placeWalkIn"
                on:click={() => {
                    homeSheetStore.set(undefined);
                    if (roomUrl) goToRoom(roomUrl, true);
                }}
            >
                {words.walkIn()}
            </button>
            <p class="uh-hint under">{words.nobodySeesYou()}</p>
        </div>
    {/if}
</HomeSheet>

<style>
    .uh-stat :global(.star) {
        color: #e9c74c;
    }
    .desk {
        margin-top: 8px;
    }
    .lookers {
        color: #c4b5fd;
    }
    .whole {
        white-space: normal;
    }
    .under {
        margin: 0;
        text-align: center;
    }
</style>
