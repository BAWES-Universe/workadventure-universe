<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { countLocaleStore } from "../../../Home/Digits";
    import { sameRoom } from "../../../Chat/Components/Room/DirectChat/PartnerNowIn";
    import { goToRoom } from "../../../Home/HomeRooms";
    import { homeSheetIsDeepStore, homeSheetStore } from "../../../Home/HomeSheets";
    import { openHomeTab } from "../../../Home/HomeTabs";
    import type { LivePlace } from "../../../Home/LivePlaces";
    import { liveNowStore } from "../../../Home/LivePlaces";
    import { lookingInStore } from "../../../Home/LookIn";
    import { homePeopleStore, peopleIn } from "../../../Home/People";
    import { sayHour, sayHowLong, sayWhen } from "../../../Home/placeWords";
    import { roomFacts } from "../../../Home/RoomFacts";
    import { whoIsHereStore } from "../../../Stores/WhoIsHereStore";
    import HomeSheet from "../HomeSheet.svelte";
    import PersonRow from "../PersonRow.svelte";
    import PlaceNumbers from "../PlaceNumbers.svelte";
    import PlaceStar from "../PlaceStar.svelte";
    import PlaceView from "../PlaceView.svelte";
    import { IconArrowLeft, IconEye, IconRobot, IconX } from "@wa-icons";

    /** A closer look at a room before going there: its map, how busy it is, who is in it, and Walk in. */
    export let place: LivePlace;

    $: words = $LL.home.place;
    // Who is in it moves on while this is open.
    $: now = $liveNowStore.places.find((live) => sameRoom(live.url, place.url)) ?? place;
    $: people = peopleIn($homePeopleStore, place.url);
    $: unnamed = Math.max(0, now.count - (now.you ? 1 : 0) - people.length);
    const facts = roomFacts(place.url);
    $: onScreen = sameRoom(place.url, $whoIsHereStore.roomUrl);
    $: here = onScreen && !$lookingInStore;
    $: about = [$facts?.universe.name ?? place.universe?.name, $facts?.world.name, $facts?.description?.trim()]
        .filter(Boolean)
        .join(" · ");
    $: numbers = $facts && [
        { name: $LL.home.space.hereNowLabel(), value: String(now.count), live: now.count > 0 },
        { name: $LL.home.space.visits(), value: $facts.visits.toLocaleString($countLocaleStore) },
        { name: $LL.home.space.busiestHour(), value: sayHour($facts.peakHourUtc, $countLocaleStore) },
        {
            name: $LL.home.space.lastVisitor(),
            value: now.count > 0 ? $LL.home.space.justNow() : sayHowLong($LL, $facts.lastVisit, $countLocaleStore),
        },
    ];
    function go() {
        homeSheetStore.set(undefined);
        if (here) openHomeTab("map");
        else goToRoom(place.url, true, place.name);
    }
    /** The room on screen, seen live, without being in it. */
    function look() {
        homeSheetStore.set(undefined);
        if (onScreen) openHomeTab("map");
        else goToRoom(place.url, false, place.name);
    }
</script>

<HomeSheet label={place.name} ownTop>
    <div class="uh-scroll">
        <div class="view">
            <PlaceView place={now} most={5} />
            {#if $lookingInStore}
                <button type="button" class="look" data-testid="peekLook" on:click={look}>
                    <span class="uh-win-tag"><IconEye font-size="15" aria-hidden="true" />{words.lookInside()}</span>
                </button>
            {/if}
        </div>
        <div class="uh-hd">
            <div class="uh-grow">
                <h2 class="uh-h">{place.name || words.thisRoom()}</h2>
                {#if about}<p class="uh-t2 about">{about}</p>{/if}
            </div>
            {#if $facts}
                <PlaceStar place={$facts} onCard={false} testId="peekStar" />
            {/if}
            <button
                type="button"
                class="uh-ib g"
                aria-label={$homeSheetIsDeepStore ? $LL.home.back() : $LL.home.close()}
                data-testid="homeSheetClose"
                on:click={() => homeSheetStore.back()}
            >
                {#if $homeSheetIsDeepStore}
                    <IconArrowLeft font-size="20" class="rtl:-scale-x-100" />
                {:else}
                    <IconX font-size="20" />
                {/if}
            </button>
        </div>
        <PlaceNumbers {numbers} />
        {#if $facts?.yourLastVisit && !here}
            <p class="uh-hint last">
                {$LL.home.space.yourLastVisit()}: <b>{sayWhen($LL, $facts.yourLastVisit, $countLocaleStore)}</b>
            </p>
        {/if}
        {#each people as person (person.uuid)}
            <PersonRow {person} sayWhere={false} />
        {/each}
        {#if unnamed > 0}
            <p class="uh-row k"><span class="uh-dot" />{words.here(now.count)}</p>
        {:else if people.length === 0}
            <p class="uh-hint last">{words.nobodyInside()}</p>
        {/if}
        {#if now.bricks}
            <p class="uh-row k">
                <span class="uh-pic m" aria-hidden="true"><IconRobot font-size="20" /></span>
                <span class="uh-grow uh-t1">{words.bricksHere(now.bricks)}</span>
            </p>
        {/if}
    </div>
    <div class="uh-foot">
        <button type="button" class="uh-cta" data-testid="peekWalkIn" on:click={go}>
            {here ? words.backToMap() : words.walkIn()}
        </button>
        {#if $lookingInStore}
            <p class="uh-hint under">{words.nobodySeesYou()}</p>
        {/if}
    </div>
</HomeSheet>

<style>
    .view {
        position: relative;
        height: 190px;
        margin: 10px 14px 0;
        overflow: hidden;
        border-radius: 20px;
    }
    /* All of the picture opens it; the words say so in its corner. */
    .look {
        position: absolute;
        inset: 0;
        z-index: 2;
    }
    .look .uh-win-tag {
        inset: auto 10px 10px auto;
    }
    .look:focus-visible {
        outline-offset: -3px;
        border-radius: 20px;
    }
    .about {
        white-space: normal;
    }
    .last {
        margin: 0 16px 8px;
        text-align: center;
    }
    .last b {
        color: #fff;
        font-weight: 600;
    }
    .under {
        margin: 0;
        text-align: center;
    }
</style>
