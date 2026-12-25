<script lang="ts">
    import { onDestroy } from "svelte";
    import { get, writable } from "svelte/store";
    import LL from "../../../../i18n/i18n-svelte";
    import type { DiscoverCard } from "../../../Artifacts/Discover/api";
    import Card from "../../../Artifacts/Discover/Card.svelte";
    import { openBrickChat } from "../../../Chat/Bricks/BrickChat";
    import BrickPicture from "../../../Chat/Bricks/BrickPicture.svelte";
    import { myBricksStore } from "../../../Chat/Bricks/MyBricksStore";
    import { chatSheetLayoutStore } from "../../../Chat/ChatSheetStore";
    import OneList from "../../../Chat/Components/OneList/OneList.svelte";
    import { sameRoom } from "../../../Chat/Components/Room/DirectChat/PartnerNowIn";
    import { selectedRoomStore } from "../../../Chat/Stores/SelectRoomStore";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { openHomeTab } from "../../../Home/HomeTabs";
    import { liveNowStore, quietPlace } from "../../../Home/LivePlaces";
    import type { FoundPlaces } from "../../../Home/OrbitPlaces";
    import { myPlacesStore, searchPlaces } from "../../../Home/OrbitPlaces";
    import { lookingInStore } from "../../../Home/LookIn";
    import { fromSearch, homePeopleStore, peopleNamed } from "../../../Home/People";
    import type { SearchAction } from "../../../Home/SearchActions";
    import { findActions, searchActionsStore } from "../../../Home/SearchActions";
    import { whoIsHereStore } from "../../../Stores/WhoIsHereStore";
    import HomeSheet from "../HomeSheet.svelte";
    import PersonRow from "../PersonRow.svelte";
    import RoomRow from "../RoomRow.svelte";
    import UniverseRow from "../UniverseRow.svelte";
    import { IconArrowRight, IconBolt, IconChevronRight, IconSearch } from "@wa-icons";

    /**
     * One search for everything: what one can do, people, places, what people made, chats, and a Brick to ask. What this
     * device knows shows at once; the rest follows, and the last answer stays until the next one is there.
     */
    export let view: { query: string };

    const WAIT_MS = 220;
    const LATELY_SHOWN = 3;

    const text = writable(view.query);
    let places: FoundPlaces | undefined;
    let made: DiscoverCard[] = [];
    let answeredFor = "";
    let failed = false;
    let noChats = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asks = 0;

    $: words = $LL.home.search;
    $: asked = $text.trim();
    $: ask(asked);
    // Coming back from what it found, it shows the same words.
    $: view.query = $text;

    function ask(search: string) {
        clearTimeout(timer);
        const mine = ++asks;
        if (search === "") {
            places = undefined;
            made = [];
            answeredFor = "";
            failed = false;
            return;
        }
        timer = setTimeout(() => {
            const answers = [
                searchPlaces(search).then((answer) => {
                    if (mine === asks) places = answer;
                }),
                import("../../../Artifacts/Discover/api")
                    .then(({ getPage }) => getPage("new", search))
                    .then((page) => {
                        if (mine === asks) made = page.items;
                    }),
            ];
            Promise.allSettled(answers)
                .then((results) => {
                    if (mine !== asks) return;
                    failed = results[0].status === "rejected";
                    if (failed) places = undefined;
                    if (results[1].status === "rejected") made = [];
                    answeredFor = search;
                })
                .catch((error: unknown) => console.error(error));
        }, WAIT_MS);
    }

    // A chat that is opened takes the place of the search.
    let watching = false;
    const stopWatching = selectedRoomStore.subscribe((room) => {
        if (watching && room) {
            homeSheetStore.set(undefined);
            openHomeTab("chats");
        }
    });
    watching = true;
    onDestroy(() => {
        stopWatching();
        asks++;
        clearTimeout(timer);
    });

    $: actions = findActions($searchActionsStore, asked);
    // Someone you don't know is found through Orbit, which asks them first, or in the room you are both in.
    $: known = peopleNamed($homePeopleStore, asked).filter(
        (person) => person.known || (!$lookingInStore && sameRoom(person.place?.url, $whoIsHereStore.roomUrl))
    );
    $: people = [
        ...known,
        ...(places?.people ?? [])
            .filter(({ uuid }) => !known.some((person) => person.uuid === uuid))
            .map((person) =>
                fromSearch(
                    person,
                    $homePeopleStore.online.find(({ uuid }) => uuid === person.uuid)
                )
            ),
    ];
    $: rooms = (places?.rooms ?? [])
        .map(quietPlace)
        .map((room) => $liveNowStore.places.find((place) => sameRoom(place.url, room.url)) ?? room);
    $: universes = places?.universes ?? [];
    $: lately = ($myPlacesStore.places?.recent ?? []).slice(0, LATELY_SHOWN).map(quietPlace);
    $: brick = ($myBricksStore ?? [])[0];
    $: nothing =
        asked !== "" &&
        answeredFor === asked &&
        !failed &&
        noChats &&
        actions.length + people.length + rooms.length + universes.length + made.length === 0;
    $: tries = [
        $LL.home.you.avatar(),
        $LL.home.you.yourStatus(),
        $LL.home.create.room(),
        $LL.home.you.whoSeesYou(),
        $LL.home.you.notifications(),
    ].filter((name) => $searchActionsStore.some(({ title }) => title === name));

    function run(action: SearchAction) {
        homeSheetStore.set(undefined);
        action.run();
    }
    async function askBrick() {
        if (!brick) return;
        const words = asked;
        homeSheetStore.set(undefined);
        openHomeTab("chats");
        const room = await openBrickChat(brick.id);
        room?.sendMessage(words);
    }
    async function openMade(card: DiscoverCard) {
        homeSheetStore.set(undefined);
        const { openCard } = await import("../../../Artifacts/Discover/target");
        await openCard(card).catch((error: unknown) => {
            console.error(error);
            openHomeTab("discover");
        });
    }
    function onKeydown(event: KeyboardEvent) {
        // The first Escape empties the field, the next one closes the search.
        if (event.key !== "Escape" || get(text) === "") return;
        event.stopPropagation();
        text.set("");
    }
</script>

<HomeSheet label={words.placeholder()} page ownTop>
    <div class="uh-find top" class:upright={$chatSheetLayoutStore} role="search">
        <label class="uh-sb">
            <IconSearch font-size="19" aria-hidden="true" />
            <!-- svelte-ignore a11y-autofocus -->
            <input
                type="search"
                autocomplete="off"
                enterkeyhint="search"
                placeholder={words.placeholder()}
                aria-label={words.placeholder()}
                data-testid="homeSearchField"
                autofocus
                bind:value={$text}
                on:keydown={onKeydown}
            />
        </label>
        <button
            type="button"
            class="uh-sec"
            data-testid="homeSearchClose"
            on:click={() => homeSheetStore.set(undefined)}
        >
            {$LL.home.close()}
        </button>
    </div>
    <div class="uh-scroll" data-testid="homeSearchResults" aria-live="polite">
        {#if asked === ""}
            <div class="uh-sh"><h3>{words.try()}</h3></div>
            <div class="tries">
                {#each tries as name (name)}
                    <button type="button" class="uh-chip" on:click={() => text.set(name)}>{name}</button>
                {/each}
            </div>
            {#if lately.length > 0}
                <div class="uh-sh"><h3>{words.recent()}</h3></div>
                {#each lately as place (place.url)}<RoomRow {place} />{/each}
            {/if}
        {:else}
            {#if nothing}
                <div class="uh-none" data-testid="homeSearchNothing">
                    <IconSearch font-size="34" aria-hidden="true" />
                    <h3 class="uh-h">{words.nothing({ query: asked })}</h3>
                    <p>{brick ? words.nothingHint() : words.nothingHintAlone()}</p>
                </div>
            {/if}
            {#if actions.length > 0}
                <div class="uh-sh"><h3>{words.doIt()}</h3></div>
                {#each actions as action (action.id)}
                    <button
                        type="button"
                        class="uh-row k"
                        data-testid="searchAction-{action.id}"
                        on:click={() => run(action)}
                    >
                        <span class="bolt" aria-hidden="true"><IconBolt font-size="22" /></span>
                        <span class="uh-grow">
                            <span class="uh-t1">{action.title}</span>
                            <span class="uh-t2">{action.hint}</span>
                        </span>
                        <IconChevronRight font-size="18" class="rtl:-scale-x-100" aria-hidden="true" />
                    </button>
                {/each}
            {/if}
            {#if people.length > 0}
                <div class="uh-sh"><h3>{words.people()}</h3></div>
                {#each people as person (person.uuid)}<PersonRow {person} />{/each}
            {/if}
            {#if universes.length + rooms.length > 0}
                <div class="uh-sh"><h3>{words.places()}</h3></div>
                {#each universes as universe (universe.id)}<UniverseRow {universe} sayKind />{/each}
                {#each rooms as place (place.url)}<RoomRow {place} />{/each}
            {/if}
            {#if made.length > 0}
                <div class="uh-sh"><h3>{words.made()}</h3></div>
                <div class="uh-shelf made">
                    {#each made as card (`${card.kind}:${card.subjectId}`)}<Card {card} onOpen={openMade} />{/each}
                </div>
            {/if}
            <section class="uh-chats" aria-label={words.chats()} hidden={noChats}>
                <div class="uh-sh"><h3>{words.chats()}</h3></div>
                <OneList search={text} showEmpty={false} bind:hasNone={noChats} />
            </section>
            {#if failed}
                <div class="uh-none" role="status">
                    <p>{words.failed()}</p>
                    <button type="button" class="uh-sec" on:click={() => ask(asked)}>{$LL.home.space.retry()}</button>
                </div>
            {:else if answeredFor === ""}
                {#each [0, 1, 2] as row (row)}
                    <div class="uh-row" aria-hidden="true">
                        <span class="uh-sk uh-pic" />
                        <span class="uh-grow"><span class="uh-sk line" /><span class="uh-sk line short" /></span>
                    </div>
                {/each}
            {/if}
            {#if brick}
                {#if !nothing}<div class="uh-sh"><h3>{words.or()}</h3></div>{/if}
                <button type="button" class="uh-row" data-testid="searchAskBrick" on:click={askBrick}>
                    <BrickPicture look={brick.characterTextureId} size={40} />
                    <span class="uh-grow">
                        <span class="uh-t1">{words.askBrick()}</span>
                        <span class="uh-t2">{words.query({ query: asked })}</span>
                    </span>
                    <IconArrowRight font-size="22" class="rtl:-scale-x-100" aria-hidden="true" />
                </button>
            {/if}
        {/if}
        <div class="end" />
    </div>
</HomeSheet>

<style>
    .top {
        padding-top: 12px;
    }
    .top.upright {
        padding-top: calc(12px + env(safe-area-inset-top, 0px));
    }
    .tries {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        padding: 0 16px;
    }
    .bolt {
        display: flex;
        flex: none;
        color: #a78bfa;
    }
    .made :global(.discover-card) {
        flex: 0 0 156px;
    }
    .line {
        display: block;
        width: 60%;
        height: 14px;
    }
    .line.short {
        width: 36%;
        height: 11px;
        margin-top: 7px;
    }
    .end {
        height: 30px;
    }
</style>
