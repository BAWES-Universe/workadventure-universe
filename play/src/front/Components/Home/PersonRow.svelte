<script lang="ts">
    import { AvailabilityStatus } from "@workadventure/messages";
    import { readable } from "svelte/store";
    import LL from "../../../i18n/i18n-svelte";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { moodOf } from "../../Home/Mood";
    import type { HomePerson } from "../../Home/People";
    import { addFriend, goTo, inviteOver, writeTo } from "../../Home/PersonActions";
    import { askedToChatStore } from "../../Home/Requests";
    import { invitesEnabledStore } from "../../Chat/Stores/RingStore";
    import { relationshipsStore } from "../../Chat/Stores/FriendsStore";
    import { sameRoom } from "../../Chat/Components/Room/DirectChat/PartnerNowIn";
    import { whoIsHereStore } from "../../Stores/WhoIsHereStore";
    import Face from "./Face.svelte";
    import { IconBellRinging, IconMessage, IconUserPlus } from "@wa-icons";

    /**
     * Someone, in every list of the home. Friends and people of your universes: write, invite over, go to them. Anyone
     * else: add as a friend, or ask to chat first.
     */
    export let person: HomePerson;
    /** The list says where they are already. */
    export let sayWhere = true;
    /** There is room to say which universe that is in. */
    export let sayUniverse = false;

    $: words = $LL.home.people;
    $: here = sameRoom(person.place?.url, $whoIsHereStore.roomUrl);
    $: asked = $askedToChatStore.has(person.uuid);
    $: friendAsked = $relationshipsStore.get(person.uuid) === "request_sent";
    const nothingSet = readable(AvailabilityStatus.ONLINE);
    $: availability = person.availability ?? nothingSet;
    $: mood = moodOf($availability, $LL);
    $: where = !person.online
        ? words.offline()
        : person.place && sayWhere
        ? sayUniverse && person.place.universe
            ? `${person.place.name} · ${person.place.universe}`
            : person.place.name
        : person.friend
        ? words.friend()
        : person.known
        ? words.sharedUniverse()
        : words.online();
</script>

<div class="uh-row k" data-testid="homePerson">
    <button
        type="button"
        class="uh-who"
        data-testid="homePersonOpen"
        on:click={() => homeSheetStore.open({ kind: "person", person })}
    >
        <Face {person} />
        <span class="uh-grow">
            <span class="uh-t1">{person.name}</span>
            <span class="uh-t2">{person.online && mood.dot !== "" ? `${where} · ${mood.word}` : where}</span>
        </span>
    </button>
    {#if person.reachable}
        <button
            type="button"
            class="uh-ib"
            aria-label={words.messageTo({ name: person.name })}
            title={words.message()}
            data-testid="homePersonMessage"
            on:click={() => void writeTo(person)}
        >
            <IconMessage font-size="21" />
        </button>
        {#if person.online && person.invitable && $invitesEnabledStore}
            <button
                type="button"
                class="uh-ib"
                aria-label={words.inviteOverTo({ name: person.name })}
                title={words.inviteOver()}
                data-testid="homePersonInvite"
                on:click={() => inviteOver(person)}
            >
                <IconBellRinging font-size="21" />
            </button>
        {/if}
        {#if person.online && person.place && !here}
            <button
                type="button"
                class="uh-sec s"
                aria-label={words.goTo({ name: person.name })}
                data-testid="homePersonGo"
                on:click={() => goTo(person)}
            >
                {words.go()}
            </button>
        {/if}
    {:else}
        {#if !friendAsked}
            <button
                type="button"
                class="uh-ib"
                aria-label={words.addFriendTo({ name: person.name })}
                title={words.addFriend()}
                data-testid="homePersonAdd"
                on:click={() => addFriend(person)}
            >
                <IconUserPlus font-size="21" />
            </button>
        {/if}
        {#if asked}
            <span class="uh-mut asked">{words.asked()}</span>
        {:else}
            <button
                type="button"
                class="uh-sec s"
                aria-label={words.askToChatTo({ name: person.name })}
                data-testid="homePersonAsk"
                on:click={() => void writeTo(person)}
            >
                {words.askToChat()}
            </button>
        {/if}
    {/if}
</div>

<style>
    :global(.uh) .uh-row {
        gap: 4px;
    }
    :global(.uh) .uh-who {
        display: flex;
        flex: 1 1 auto;
        align-items: center;
        gap: 12px;
        min-width: 0;
        min-height: 44px;
        padding-inline-end: 4px;
        border-radius: 12px;
    }
    .asked {
        flex: none;
        padding: 0 10px;
        font-size: 13.5px;
    }
</style>
