<script lang="ts">
    import { get } from "svelte/store";
    import { tick } from "svelte";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { discoverWords } from "../../../../i18n/discover";
    import { showcaseWords } from "../../../../i18n/showcase";
    import type { DiscoverCard } from "../api";
    import Card from "../Card.svelte";
    import Cover from "../Cover.svelte";
    import { creditLine } from "../credit";
    import type { ShowcaseDestination } from "../open";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import { signIn } from "../target";
    import Mosaic from "../Saved/Mosaic.svelte";
    import Sheet from "../Saved/Sheet.svelte";
    import ShareSheet from "../Saved/ShareSheet.svelte";
    import {
        asCollection,
        changeShowcase,
        collectionEntries,
        getShowcase,
        refusal,
        seenBy,
        showcaseAddress,
        showcaseCard,
        workCount,
        type Change,
        type Refusal,
        type ShowcaseAudience,
        type ShowcaseEntry,
        type ShowcaseOffered,
        type ShowcaseView,
    } from "./api";
    import NewCollection from "./NewCollection.svelte";
    import OfferSheet from "./OfferSheet.svelte";
    import { openShowcaseWork } from "./openWork";
    import ShowcaseEdit from "./ShowcaseEdit.svelte";
    import { keepShowcase, rememberOffer, roomShowcase } from "./state";
    import {
        IconChevronLeft,
        IconChevronRight,
        IconDots,
        IconEdit,
        IconLock,
        IconPlus,
        IconShare,
        IconTrash,
        IconWorld,
        IconX,
    } from "@wa-icons";
    import "../Saved/saved.css";

    /* A universe's Showcase, or one of its collections. */
    export let at: ShowcaseDestination;
    export let visible: boolean;
    export let onOpen: (card: DiscoverCard) => void;
    export let show: (to: ShowcaseDestination) => void;
    export let close: () => void;

    const known = get(roomShowcase);
    let view: ShowcaseView | null | undefined = known?.universeId === at.universeId ? known : undefined;
    let loadFailed = false;
    let busy = false;
    let failed: Refusal | undefined;
    let openFailed = false;
    let menu = false;
    let editing = false;
    let offering = false;
    let sharing = false;
    let creating = false;
    let deleting = false;
    let turn = 0;
    let shownAt: ShowcaseDestination | undefined;
    let offeredFor: ShowcaseDestination | undefined;
    let actions: HTMLDivElement;
    let menuButton: HTMLButtonElement;

    $: w = showcaseWords($locale);
    $: sw = savedWords($locale);
    $: if (at !== shownAt) {
        shownAt = at;
        menu = editing = offering = sharing = creating = deleting = false;
        failed = undefined;
        openFailed = false;
    }
    // Read again each time it comes back into sight: what was offered or added may have changed
    $: if (visible) void load();
    $: universe = view?.universeName ?? "";
    $: name = w.name.replace("{universe}", () => universe);
    $: collection = at.collectionId ? view?.collections.find((one) => one.id === at.collectionId) : undefined;
    $: gone = view === null || (!!view && !!at.collectionId && !collection);
    $: held = !view ? [] : collection ? collectionEntries(view, collection) : at.collectionId ? [] : view.entries;
    $: entries = held.filter((entry) => !entry.unavailable);
    // Works that left Discover still hold their place: only their maker and the organisers are sent them, to take them out
    $: left = held.filter((entry) => entry.unavailable);
    $: cards = entries.map((entry) => ({ entry, card: showcaseCard(entry) }));
    $: title = collection ? collection.title : name;
    $: intro = collection ? collection.intro : view?.intro ?? "";
    $: state = collection ? collection.state : view?.introState;
    $: earlier = collection ? collection.earlier : view?.introEarlier;
    // Words that never passed, or were taken down: visitors do not get this collection, so there is no link to give
    $: hidden = !!collection?.state && !collection.earlier;
    $: audience = view ? seenBy(view, collection) : "anyone";
    $: mine = (view?.mine ?? []).filter((row) => !collection || row.collectionId === collection.id);
    $: offered = (view?.offered ?? []).filter((row) => !collection || row.collectionId === collection.id);
    $: if (at.offer && at !== offeredFor && view?.open && !gone) {
        offeredFor = at;
        offering = true;
    }

    const groupName = (id: string | null) => view?.collections.find((one) => one.id === id)?.title;
    const format = (entry: ShowcaseEntry) =>
        entry.kind === "brick_template" ? entry.kind : entry.artifactKind ?? "page";
    function by(row: ShowcaseOffered, language: string) {
        const credit = creditLine(row.item, language);
        const group = !collection && groupName(row.collectionId);
        return [
            credit && savedWords(language).byName.replace("{name}", () => credit),
            group && showcaseWords(language).forCollection.replace("{collection}", () => group),
        ]
            .filter(Boolean)
            .join(" · ");
    }

    // A members-only entry is opened through the Showcase; anything else as Discover opens it
    function open(entry: ShowcaseEntry) {
        openFailed = false;
        if (!entry.membersOnly) return onOpen(showcaseCard(entry));
        const credit = creditLine(entry, $locale);
        void openShowcaseWork(
            at.universeId,
            universe,
            entry,
            credit ? sw.byName.replace("{name}", () => credit) : ""
        ).catch(() => (openFailed = true));
    }
    function signInToSee() {
        rememberOffer(at.universeId, at.collectionId, false);
        signIn();
    }
    function accept(next: ShowcaseView | null) {
        turn++;
        view = next;
        loadFailed = false;
        keepShowcase(at.universeId, next);
    }
    async function load() {
        const request = ++turn;
        loadFailed = false;
        try {
            const next = await getShowcase({ universeId: at.universeId });
            if (request === turn) accept(next);
        } catch {
            if (request === turn) loadFailed = true;
        }
    }
    async function change(task: Change) {
        if (busy) return undefined;
        busy = true;
        failed = undefined;
        try {
            const answer = await changeShowcase(at.universeId, task);
            accept(answer.showcase);
            return answer;
        } catch (error) {
            failed = refusal(error);
            if (failed === "changed") await load();
            return undefined;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- A second tap returns while the first is at work.
            busy = false;
        }
    }
    async function create(newTitle: string, newIntro: string, forWhom: ShowcaseAudience) {
        const answer = await change({
            action: "createCollection",
            title: newTitle,
            intro: newIntro,
            audience: forWhom,
        });
        if (!answer?.createdId) return;
        creating = false;
        show({ universeId: at.universeId, collectionId: answer.createdId });
    }
    async function remove() {
        if (!collection) return;
        if (await change({ action: "deleteCollection", collectionId: collection.id }))
            show({ universeId: at.universeId });
    }
    async function close_() {
        menu = false;
        await change({ action: "close" });
    }
    function back() {
        if (at.collectionId) show({ universeId: at.universeId });
        else close();
    }
    function outside(event: Event) {
        if (menu && !(event.target as Element | null)?.closest?.("[data-menu]")) menu = false;
    }
    function escape(event: KeyboardEvent) {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        menu = false;
        menuButton?.focus();
    }
    function focusBack(node: HTMLElement) {
        void tick().then(() => node.focus({ preventScroll: true }));
    }
</script>

<svelte:window on:pointerdown={outside} />

<div class="saved-gallery ph-no-capture">
    <div class="stack" data-testid="showcasePage">
        {#if editing && view}
            <ShowcaseEdit
                {view}
                {collection}
                saved={(next) => {
                    editing = false;
                    accept(next);
                }}
                cancel={() => (editing = false)}
            />
        {:else}
            <div class="nav">
                <button
                    type="button"
                    class="round"
                    data-testid="showcaseBack"
                    aria-label={sw.back}
                    use:focusBack
                    on:click={back}><IconChevronLeft class="flip" font-size="22" /></button
                >
                <span class="where"><bdi>{at.collectionId ? name : sw.discover}</bdi></span>
                {#if view?.organiser && view.open && !gone}
                    <span class="menu-anchor" data-menu>
                        <button
                            type="button"
                            class="round"
                            data-testid="showcaseMore"
                            aria-label={sw.moreOptions}
                            aria-expanded={menu}
                            bind:this={menuButton}
                            on:click={() => (menu = !menu)}><IconDots font-size="22" /></button
                        >
                        {#if menu}
                            <!-- svelte-ignore a11y-no-static-element-interactions -->
                            <div class="menu" on:keydown={escape}>
                                <button
                                    type="button"
                                    data-testid="showcaseEdit"
                                    on:click={() => {
                                        menu = false;
                                        failed = undefined;
                                        editing = true;
                                    }}><IconEdit font-size="20" /><span>{w.editAndReorder}</span></button
                                >
                                {#if collection}
                                    <button
                                        type="button"
                                        class="danger-row"
                                        data-testid="showcaseDelete"
                                        on:click={() => {
                                            menu = false;
                                            failed = undefined;
                                            deleting = true;
                                        }}><IconTrash font-size="20" /><span>{sw.delete}</span></button
                                    >
                                {:else}
                                    <button
                                        type="button"
                                        data-testid="showcaseNewCollection"
                                        on:click={() => {
                                            menu = false;
                                            failed = undefined;
                                            creating = true;
                                        }}><IconPlus font-size="20" /><span>{sw.newCollection}</span></button
                                    >
                                    <button
                                        type="button"
                                        class="danger-row"
                                        data-testid="showcaseClose"
                                        disabled={busy}
                                        on:click={close_}><IconX font-size="20" /><span>{w.close}</span></button
                                    >
                                {/if}
                            </div>
                        {/if}
                    </span>
                {:else}
                    <span class="round-space" />
                {/if}
            </div>

            {#if loadFailed && !view}
                <p role="alert">{sw.failed}</p>
                <button type="button" on:click={load}>{sw.retry}</button>
            {:else if view === undefined}
                <progress aria-label={w.offer} />
            {:else if gone || !view}
                <p role="status">{w.unavailable}</p>
                <!-- A link to a members-only page reaches a member who has not signed in yet -->
                {#if !localUserStore.isLogged()}
                    <button type="button" class="pill primary" data-testid="showcaseSignInToSee" on:click={signInToSee}
                        >{discoverWords($locale).signIn}</button
                    >
                {/if}
            {:else if !view.open}
                <!-- Only an organiser gets a closed Showcase -->
                <button type="button" class="pill primary" disabled={busy} on:click={() => change({ action: "open" })}
                    >{w.startTitle.replace("{universe}", () => universe)}</button
                >
                <p><small>{w.startNote}</small></p>
                <!-- What opening it puts in front of anyone again, said before it is done -->
                {#if view.collections.some((one) => one.audience === "anyone")}
                    <div class="box" data-testid="showcaseReopenAnyone">
                        <p>{w.reopenAnyone}</p>
                        {#each view.collections.filter((one) => one.audience === "anyone") as group (group.id)}
                            <p class="by"><IconWorld font-size="16" /><bdi>{group.title}</bdi></p>
                        {/each}
                    </div>
                {/if}
            {:else}
                <div class="hero">
                    <Mosaic {entries} />
                    <div class="about">
                        <h2 dir="auto">{title}</h2>
                        <p class="by">
                            {#if collection}<bdi>{universe}</bdi> ·{/if}
                            {workCount(entries.length, $locale)}
                        </p>
                        {#if audience === "members"}
                            <p class="by" data-testid="showcaseAudience">
                                <IconLock font-size="16" />{w.membersCanSee}
                            </p>
                        {:else if hidden}
                            <p class="by"><IconLock font-size="16" />{w.onlyAdmins}</p>
                        {:else}
                            <p class="by"><IconWorld font-size="16" />{w.anyone}</p>
                        {/if}
                        {#if state}
                            <p class="by" role="status" data-testid="showcaseState">
                                {sw[state]}{#if earlier}&nbsp;· {w.earlierShown}{/if}
                            </p>
                        {/if}
                    </div>
                </div>
                {#if intro}<p class="bio" dir="auto">{intro}</p>{/if}
                <div class="actions" bind:this={actions}>
                    <button
                        type="button"
                        class="pill primary"
                        data-testid="showcaseOffer"
                        on:click={() => {
                            failed = undefined;
                            offering = true;
                        }}><IconPlus font-size="18" />{w.offer}</button
                    >
                    {#if !hidden}
                        <button type="button" class="pill" data-testid="showcaseShare" on:click={() => (sharing = true)}
                            ><IconShare font-size="18" />{sw.copy}</button
                        >
                    {/if}
                </div>
                {#if openFailed}<p role="alert">{discoverWords($locale).offline}</p>{/if}
                {#if failed && !offering && !creating && !deleting}
                    <p role="alert">{failed === "notSaved" || failed === "notListed" ? sw.notSaved : w[failed]}</p>
                {/if}

                {#each mine as row (row.entryId)}
                    <div class="box waiting" data-testid="showcaseMine">
                        {#if !row.item.unavailable}
                            <span class="thumb"><Cover compact title={row.item.title} format={format(row.item)} /></span
                            >
                        {/if}
                        <span class="words">
                            <strong><bdi>{row.item.unavailable ? sw.unavailable : row.item.title}</bdi></strong>
                            <small
                                >{(row.state === "waiting" ? w.waiting : w.declined).replace(
                                    "{universe}",
                                    () => universe
                                )}</small
                            >
                        </span>
                        <button
                            type="button"
                            class="text-action"
                            data-testid="showcaseTakeBack"
                            disabled={busy}
                            on:click={() => change({ action: "takeBack", entryId: row.entryId })}
                            >{row.state === "waiting" ? w.takeBack : w.ok}</button
                        >
                    </div>
                {/each}

                {#each left as entry (entry.entryId)}
                    <div class="box waiting" data-testid="showcaseLeft">
                        <span class="words"><strong>{sw.unavailable}</strong></span>
                        <button
                            type="button"
                            class="text-action"
                            data-testid="showcaseLeftOut"
                            disabled={busy}
                            on:click={() => change({ action: "takeOut", entryId: entry.entryId })}>{w.takeOut}</button
                        >
                    </div>
                {/each}

                {#if offered.length}
                    <div class="box stack" data-testid="showcaseOffered">
                        <h3>{w.offeredToYou.replace("{n}", offered.length.toLocaleString($locale))}</h3>
                        {#each offered as row (row.entryId)}
                            <div class="offer">
                                <button
                                    type="button"
                                    class="look"
                                    disabled={row.item.unavailable}
                                    on:click={() => open(row.item)}
                                >
                                    {#if !row.item.unavailable}
                                        <span class="thumb"
                                            ><Cover compact title={row.item.title} format={format(row.item)} /></span
                                        >
                                    {/if}
                                    <span class="words">
                                        <strong
                                            ><bdi>{row.item.unavailable ? sw.unavailable : row.item.title}</bdi></strong
                                        >
                                        <small><bdi>{by(row, $locale)}</bdi></small>
                                    </span>
                                </button>
                                <span class="answer">
                                    <button
                                        type="button"
                                        data-testid="showcaseNo"
                                        disabled={busy}
                                        on:click={() =>
                                            change({
                                                action: "answer",
                                                entryId: row.entryId,
                                                collectionId: row.collectionId,
                                                add: false,
                                            })}>{w.noThanks}</button
                                    >
                                    {#if !row.item.unavailable}
                                        <button
                                            type="button"
                                            class="primary"
                                            data-testid="showcaseAdd"
                                            disabled={busy}
                                            on:click={() =>
                                                change({
                                                    action: "answer",
                                                    entryId: row.entryId,
                                                    collectionId: row.collectionId,
                                                    add: true,
                                                })}>{w.add}</button
                                        >
                                    {/if}
                                </span>
                            </div>
                        {/each}
                    </div>
                {/if}

                {#if !collection && view.collections.length}
                    <h3>{sw.collections}</h3>
                    {#each view.collections as group (group.id)}
                        {@const inside = collectionEntries(view, group).filter((entry) => !entry.unavailable)}
                        <button
                            type="button"
                            class="row group"
                            data-testid="showcaseGroup"
                            on:click={() => show({ universeId: at.universeId, collectionId: group.id })}
                        >
                            <span class="mini"><Mosaic entries={inside} /></span>
                            <span class="words">
                                <strong><bdi>{group.title}</bdi></strong>
                                <small class="group-line">
                                    {#if group.audience === "members"}
                                        <IconLock font-size="15" />
                                    {:else if view.membersOnly}
                                        <IconWorld font-size="15" />
                                    {/if}
                                    <span
                                        >{workCount(inside.length, $locale)}{#if group.audience === "members"}
                                            &nbsp;· {w.onlyMembers}{:else if view.membersOnly}
                                            &nbsp;· {w.anyoneCanOpen}{/if}{#if group.state}
                                            &nbsp;· {sw[group.state]}{/if}</span
                                    >
                                </small>
                            </span>
                            <IconChevronRight class="flip" font-size="20" />
                        </button>
                    {/each}
                    {#if entries.length}<h3>{w.everything}</h3>{/if}
                {/if}

                {#if cards.length}
                    <div class="tiles">
                        {#each cards as { entry, card } (entry.entryId)}
                            <Card
                                {card}
                                onOpen={() => open(entry)}
                                plain={entry.membersOnly}
                                note={entry.membersOnly && !view.membersOnly ? w.onlyMembers : undefined}
                                update={entry.mine && entry.newerVersion
                                    ? () => void change({ action: "update", entryId: entry.entryId })
                                    : undefined}
                                takeOut={entry.mine
                                    ? () => void change({ action: "takeOut", entryId: entry.entryId })
                                    : undefined}
                            />
                        {/each}
                    </div>
                {:else}
                    <p>{w.emptyPage}</p>
                {/if}
            {/if}
        {/if}
    </div>

    {#if view && offering}
        <OfferSheet
            {view}
            collectionId={at.collectionId}
            done={accept}
            close={() => {
                offering = false;
            }}
        />
    {/if}
    {#if view && sharing}
        <ShareSheet
            collection={asCollection(view, title, intro, entries, at.collectionId ?? at.universeId)}
            owner={false}
            byline={view.membersOnly && audience === "anyone" ? sw.collection : universe}
            members={audience === "members" ? w.membersLink : undefined}
            address={() => showcaseAddress(at.universeId, at.collectionId)}
            anchor={actions}
            publish={() => undefined}
            close={() => (sharing = false)}
        />
    {/if}
    {#if creating && view}
        <!-- Here "too many" is the most collections there can be, which trying later does not change -->
        <NewCollection
            {create}
            universe={view.universeName}
            privateUniverse={!!view.membersOnly}
            {busy}
            error={failed && (failed === "full" || failed === "tooMany" ? w.full : sw.notSaved)}
            close={() => (creating = false)}
        />
    {/if}
    {#if collection && deleting}
        <Sheet label={sw.delete} close={() => (deleting = false)}>
            <h2>{sw.delete}</h2>
            <p>{w.confirmDeleteCollection}</p>
            {#if failed}<p role="alert">{sw.notSaved}</p>{/if}
            <button
                type="button"
                class="pill danger"
                data-testid="showcaseConfirmDelete"
                disabled={busy}
                on:click={remove}>{sw.delete}</button
            >
            <button type="button" class="pill" disabled={busy} on:click={() => (deleting = false)}>{sw.cancel}</button>
        </Sheet>
    {/if}
</div>

<style>
    .nav {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }
    .where {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: 650;
        font-size: 15px;
    }
    .round {
        display: grid;
        place-items: center;
        width: 44px;
        padding: 0 !important;
        border-radius: 50% !important;
    }
    .round-space {
        width: 44px;
    }
    .group-line {
        display: flex;
        align-items: center;
        gap: 6px;
    }
    .group-line :global(svg) {
        flex: none;
    }
    .nav :global(.flip):dir(rtl),
    .group :global(.flip):dir(rtl) {
        transform: scaleX(-1);
    }
    .menu-anchor {
        position: relative;
    }
    .menu {
        position: absolute;
        z-index: 5;
        inset-inline-end: 0;
        top: calc(100% + 6px);
        width: 250px;
        max-width: 80vw;
        padding: 6px;
        border: 1px solid #ffffff1f;
        border-radius: 18px;
        background: #211d30;
        box-shadow: 0 14px 34px #0008;
    }
    .menu button {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        text-align: start;
        background: none !important;
        border: 0 !important;
    }
    .menu .danger-row {
        color: #ff8d8d !important;
    }
    .menu button + .danger-row {
        border-top: 1px solid #ffffff1f !important;
        border-radius: 0 !important;
    }
    .hero {
        display: flex;
        align-items: center;
        gap: 14px;
    }
    .about {
        display: grid;
        gap: 4px;
        min-width: 0;
    }
    .about h2 {
        font-size: 19px;
        line-height: 1.2;
    }
    .by {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        font-size: 13.5px;
        color: #c2bed0;
    }
    .actions {
        display: flex;
        gap: 10px;
    }
    .actions button {
        display: inline-flex;
        flex: 1;
        align-items: center;
        justify-content: center;
        gap: 8px;
        min-height: 48px;
        padding-inline: 12px !important;
        white-space: nowrap;
        border-radius: 30px !important;
    }
    .words {
        display: grid;
        flex: 1;
        min-width: 0;
        text-align: start;
    }
    .words strong {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .thumb {
        flex: none;
        width: 60px;
    }
    .waiting,
    .offer,
    .look {
        display: flex;
        align-items: center;
        gap: 10px;
    }
    .offer {
        flex-wrap: wrap;
        justify-content: space-between;
    }
    .look {
        flex: 1 1 240px;
        padding: 0 !important;
        border: 0 !important;
        background: none !important;
    }
    .answer {
        display: flex;
        gap: 6px;
    }
    .group {
        min-height: 72px;
    }
    .mini {
        --size: 48px;
        display: flex;
        flex: none;
    }
    .mini :global(.mosaic) {
        border-radius: 10px;
    }
</style>
