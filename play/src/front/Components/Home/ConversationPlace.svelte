<script lang="ts">
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { sameRoom } from "../../Chat/Components/Room/DirectChat/PartnerNowIn";
    import { goToRoom } from "../../Home/HomeRooms";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import type { LivePlace } from "../../Home/LivePlaces";
    import { liveNowStore } from "../../Home/LivePlaces";
    import { lookingInStore } from "../../Home/LookIn";
    import type { HomePerson } from "../../Home/People";
    import { homePeopleStore, peopleIn } from "../../Home/People";
    import { goTo } from "../../Home/PersonActions";
    import { listNames } from "../../Home/placeWords";
    import { whoIsHereStore } from "../../Stores/WhoIsHereStore";
    import RoomPicture from "./RoomPicture.svelte";

    /** On top of a chat with someone: the room they are in right now, who is there with them, and the way in. */
    export let person: HomePerson;

    $: place = person.place;
    $: live = place && $liveNowStore.places.find((other) => sameRoom(other.url, place?.url));
    $: together = place && sameRoom(place.url, $whoIsHereStore.roomUrl) && !$lookingInStore;
    $: others = peopleIn($homePeopleStore, place?.url).filter(({ uuid }) => uuid !== person.uuid);
    // The names of the people you know. The others are a number, here as everywhere.
    $: names = others.filter(({ known }) => known).map(({ name }) => name);
    $: unnamed = Math.max(others.length, (live?.count ?? 0) - 1) - names.length;
    $: words = $LL.home.conversation;

    function look() {
        if (!place) return;
        const about: LivePlace = live ?? { url: place.url, name: place.name, people: [], count: 1 };
        homeSheetStore.set({ kind: "peek", place: about });
    }
    /** Someone you know is walked up to; anyone else's room is only gone into. */
    function walkIn() {
        if (person.known) goTo(person);
        else if (place) goToRoom(place.url, true, place.name);
    }
</script>

{#if place && place.name && !together}
    <div class="uh conversation-place" data-testid="conversationPlace">
        <button type="button" class="where" data-testid="conversationPlaceOpen" on:click={look}>
            <span class="picture"><RoomPicture roomUrl={place.url} name={place.name} view="spot" /></span>
            <span class="uh-grow"
                >{names.length + unnamed > 0
                    ? words.isInWith({
                          name: person.name,
                          room: place.name,
                          others: listNames(names, $locale, (count) => words.more({ count }), { unnamed }),
                      })
                    : words.isIn({ name: person.name, room: place.name })}</span
            >
        </button>
        <button type="button" class="uh-cta s" data-testid="conversationPlaceWalkIn" on:click={walkIn}>
            {$LL.home.place.walkIn()}
        </button>
    </div>
{/if}

<style>
    .conversation-place {
        display: flex;
        flex: none;
        align-items: center;
        gap: 10px;
        margin: 2px 16px 0;
        padding: 8px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.05);
    }
    :global(.uh) .where {
        display: flex;
        flex: 1 1 auto;
        align-items: center;
        gap: 10px;
        min-width: 0;
        border-radius: 12px;
        color: rgba(255, 255, 255, 0.85);
        font-size: 13.5px;
        line-height: 1.35;
        overflow-wrap: anywhere;
    }
    .picture {
        position: relative;
        flex: none;
        width: 44px;
        height: 44px;
        overflow: hidden;
        border-radius: 12px;
    }
</style>
