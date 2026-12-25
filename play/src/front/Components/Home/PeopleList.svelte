<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { sameRoom } from "../../Chat/Components/Room/DirectChat/PartnerNowIn";
    import { friendsStore } from "../../Chat/Stores/FriendsStore";
    import { lookingInStore } from "../../Home/LookIn";
    import { homePeopleStore } from "../../Home/People";
    import { actOnFriend } from "../../Home/PersonActions";
    import { whoIsHereStore } from "../../Stores/WhoIsHereStore";
    import Face from "./Face.svelte";
    import FindPeople from "./FindPeople.svelte";
    import MeRow from "./MeRow.svelte";
    import PersonRow from "./PersonRow.svelte";
    import RoomBricks from "./RoomBricks.svelte";

    /**
     * You, everyone in the room with you, and the people you know: in other places, online with the chats alone, and away.
     * Then the requests you sent, and the people you blocked.
     */

    /** Lines shown of the long lists before "Show more". */
    const FIRST = 30;

    let more = new Set<string>();
    let busy: string | undefined;

    $: words = $LL.home.people;
    $: ({ online, offline } = $homePeopleStore);
    // Someone who only looks in is in no room, and nobody is there with them.
    $: roomUrl = $lookingInStore ? undefined : $whoIsHereStore.roomUrl;
    $: here = new Set(online.filter(({ place }) => sameRoom(place?.url, roomUrl)));
    $: groups = [
        { key: "here", title: words.here(), people: [...here] },
        {
            key: "elsewhere",
            title: words.elsewhere(),
            people: online.filter((p) => p.known && p.place && !here.has(p)),
        },
        { key: "online", title: words.online(), people: online.filter((p) => p.known && !p.place) },
        { key: "offline", title: words.offline(), people: offline },
    ].filter(({ people }) => people.length > 0);
    // You come first among the ones online, wherever that begins.
    $: first = groups.find(({ key }) => key === (roomUrl ? "here" : "online"))?.key;
    $: list = $friendsStore.status === "signedOut" ? undefined : $friendsStore.list;
    $: sent = list?.outgoing ?? [];
    $: blocked = list?.blocked ?? [];

    async function act(uuid: string, name: string, action: "cancel" | "unblock") {
        if (busy) return;
        busy = uuid;
        await actOnFriend({ uuid, name }, action).finally(() => (busy = undefined));
    }
</script>

<div data-testid="homePeople">
    {#each groups as { key, title, people } (key)}
        <section aria-label={title} data-testid="people-{key}">
            <div class="uh-sh">
                <h3>{title}</h3>
                <span class="uh-count q">{people.length + (key === first ? 1 : 0)}</span>
            </div>
            {#if key === first}<MeRow />{/if}
            {#each more.has(key) ? people : people.slice(0, FIRST) as person (person.uuid)}
                <PersonRow {person} />
            {/each}
            {#if people.length > FIRST && !more.has(key)}
                <button type="button" class="uh-row k show" on:click={() => (more = new Set([...more, key]))}>
                    {$LL.chat.showMore({ number: people.length - FIRST })}
                </button>
            {/if}
        </section>
    {/each}

    {#if !$lookingInStore}<RoomBricks />{/if}

    {#if groups.length === 0}<FindPeople />{/if}

    {#if sent.length > 0}
        <section aria-label={words.youAsked()} data-testid="people-sent">
            <div class="uh-sh"><h3>{words.youAsked()}</h3></div>
            {#each sent as { uuid, name, characterTextures } (uuid)}
                <div class="uh-row k">
                    <Face person={{ woka: characterTextures.map(({ url }) => url), online: false }} />
                    <span class="uh-grow">
                        <span class="uh-t1">{name}</span>
                        <span class="uh-t2">{words.requestSent()}</span>
                    </span>
                    <button
                        type="button"
                        class="uh-sec s"
                        disabled={busy !== undefined}
                        aria-label="{$LL.home.ask.takeBack()}: {name}"
                        on:click={() => act(uuid, name, "cancel")}
                    >
                        {$LL.home.ask.takeBack()}
                    </button>
                </div>
            {/each}
        </section>
    {/if}

    {#if blocked.length > 0}
        <section aria-label={words.blockedPeople()} data-testid="people-blocked">
            <div class="uh-sh"><h3>{words.blockedPeople()}</h3></div>
            {#each blocked as { uuid, name } (uuid)}
                <div class="uh-row k">
                    <Face person={{ woka: [], online: false }} />
                    <span class="uh-grow">
                        <span class="uh-t1">{name}</span>
                        <span class="uh-t2">{words.blockedOne()}</span>
                    </span>
                    <button
                        type="button"
                        class="uh-sec s"
                        disabled={busy !== undefined}
                        aria-label="{words.unblock()}: {name}"
                        on:click={() => act(uuid, name, "unblock")}
                    >
                        {words.unblock()}
                    </button>
                </div>
            {/each}
        </section>
    {/if}
</div>

<style>
    :global(.uh) .show {
        justify-content: center;
        color: #c4b5fd;
        font-size: 14px;
        font-weight: 600;
    }
</style>
