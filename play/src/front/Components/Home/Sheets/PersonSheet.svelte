<script lang="ts">
    import type { ComponentType } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { sameRoom } from "../../../Chat/Components/Room/DirectChat/PartnerNowIn";
    import { relationshipsStore } from "../../../Chat/Stores/FriendsStore";
    import { invitesEnabledStore } from "../../../Chat/Stores/RingStore";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import type { HomePerson } from "../../../Home/People";
    import { homePeopleStore } from "../../../Home/People";
    import { acceptFriend, addFriend, goTo, inviteOver, unblockPerson, writeTo } from "../../../Home/PersonActions";
    import { acceptRequest, askedToChatStore, contactRequestsStore, ignoreRequest } from "../../../Home/Requests";
    import { whoIsHereStore } from "../../../Stores/WhoIsHereStore";
    import Face from "../Face.svelte";
    import HomeSheet from "../HomeSheet.svelte";
    import {
        IconBellRinging,
        IconCheck,
        IconDoorEnter,
        IconDots,
        IconHourglass,
        IconLockOpen,
        IconMessage,
        IconUserCheck,
        IconUserPlus,
        IconWalk,
        IconX,
    } from "@wa-icons";

    /** Someone: how you know each other, where they are, and what you may do about them. */
    export let person: HomePerson;

    interface Action {
        key: string;
        icon: ComponentType;
        title: string;
        run?: () => void;
    }

    $: words = $LL.home.people;
    // Where they are moves on while this is open.
    $: known = [...$homePeopleStore.online, ...$homePeopleStore.offline].find((other) => other.uuid === person.uuid);
    $: now = known ?? person;
    $: asked = $askedToChatStore.has(person.uuid);
    // Someone who asked you first gets your answer, before anything else.
    $: request = $contactRequestsStore.find((waiting) => waiting.person.uuid === person.uuid);
    // Where someone you don't know is, is not shown while one of you waits for the other.
    $: place = !now.known && (asked || request) ? undefined : now.place;
    $: elsewhere = now.online && place && !sameRoom(place.url, $whoIsHereStore.roomUrl);
    $: relationship = $relationshipsStore.get(person.uuid);
    $: blocked = relationship === "blocked_by_me";
    $: where = !now.online
        ? words.offline()
        : place
        ? [place.name, place.universe].filter(Boolean).join(" · ")
        : words.online();

    let offered: Action[];
    $: {
        const more: Action = {
            key: "more",
            icon: IconDots,
            title: words.more(),
            run: () => homeSheetStore.open({ kind: "personMore", person: now, said: request?.text }),
        };
        const visit: Action = now.known
            ? { key: "go", icon: IconWalk, title: words.goThere(), run: () => goTo(now) }
            : { key: "go", icon: IconDoorEnter, title: words.visit(), run: () => goTo(now) };
        const accept = () => void acceptFriend(now);
        const befriend: Action =
            relationship === "request_received"
                ? { key: "acceptFriend", icon: IconUserCheck, title: words.acceptFriend(), run: accept }
                : relationship === "request_sent"
                ? { key: "friendAsked", icon: IconUserPlus, title: words.requestSent() }
                : { key: "addFriend", icon: IconUserPlus, title: words.addFriend(), run: () => void addFriend(now) };
        if (blocked) {
            offered = [
                { key: "unblock", icon: IconLockOpen, title: words.unblock(), run: () => void unblockPerson(now) },
            ];
        } else if (request) {
            const asking = request;
            offered = [
                {
                    key: "accept",
                    icon: IconCheck,
                    title: $LL.home.requests.accept(),
                    run: () => void acceptRequest(asking),
                },
                {
                    key: "ignore",
                    icon: IconX,
                    title: $LL.home.requests.ignore(),
                    run: () => {
                        homeSheetStore.back();
                        ignoreRequest(asking);
                    },
                },
            ];
        } else if (now.reachable) {
            offered = [{ key: "message", icon: IconMessage, title: words.message(), run: () => void writeTo(now) }];
            if (now.online && now.invitable && $invitesEnabledStore) {
                offered.push({
                    key: "invite",
                    icon: IconBellRinging,
                    title: words.inviteOver(),
                    run: () => inviteOver(now),
                });
            }
            if (elsewhere) offered.push(visit);
            if (!now.friend) offered.push(befriend);
        } else {
            offered = elsewhere ? [visit, befriend] : [befriend];
            offered.push({
                key: "ask",
                icon: asked ? IconHourglass : IconMessage,
                title: asked ? words.askedToChat() : words.askToChat(),
                run: () => void writeTo(now),
            });
        }
        if (!blocked) offered.push(more);
    }
</script>

<HomeSheet label={person.name}>
    <div class="who">
        <Face person={now} size="xl" />
        <h2 class="uh-h">{person.name}</h2>
        {#if !blocked}<p class="uh-mut">{where}</p>{/if}
    </div>
    {#if request?.text && !blocked}<p class="said" dir="auto">{request.text}</p>{/if}
    <p class="uh-hint known">
        {blocked
            ? words.blockedOne()
            : request?.kind === "friend"
            ? $LL.home.requests.wantsFriend()
            : now.friend
            ? words.friend()
            : now.known
            ? words.sharedUniverse()
            : now.reachable
            ? words.writing()
            : words.stranger()}
    </p>
    <div class="uh-stat">
        {#each offered as { key, icon, title, run } (key)}
            <button type="button" class="uh-tile" disabled={!run} data-testid="person-{key}" on:click={() => run?.()}>
                <svelte:component this={icon} font-size="22" />{title}
            </button>
        {/each}
    </div>
</HomeSheet>

<style>
    .who {
        display: grid;
        justify-items: center;
        gap: 8px;
        padding: 14px 60px 4px;
        text-align: center;
    }
    .who :global(h2) {
        max-width: 100%;
    }
    .said {
        max-height: 30vh;
        margin: 0 20px 12px;
        padding: 12px 14px;
        overflow-y: auto;
        overflow-wrap: anywhere;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.05);
        font-size: 15px;
        line-height: 1.45;
    }
    .known {
        margin: 0;
        padding: 0 28px 14px;
        text-align: center;
    }
    :global(.uh) .uh-stat .uh-tile {
        min-height: 78px;
    }
    .uh-stat {
        padding-bottom: 10px;
    }
</style>
