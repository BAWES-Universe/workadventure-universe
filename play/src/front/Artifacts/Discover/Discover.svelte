<script lang="ts">
    import { onDestroy, tick } from "svelte";
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discover";
    import { wordsFor } from "../../../i18n/dailyPublishing";
    import { SEARCH_MAX } from "../../../common/Discover";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { getCatalog, getPage, type DiscoverCard, type Shelf, type Format, type Tag } from "./api";
    import { chipsOf, hasCategories, tagsOf, usedCategories } from "./categories";
    import CategoryGrid from "./CategoryGrid.svelte";
    import Sheet from "./Saved/Sheet.svelte";
    import { append, emptyPage, fresh, home, readPage, type Query } from "./model";
    import { openCard } from "./target";
    import Card from "./Card.svelte";
    import SavedTabs from "./Saved/SavedTabs.svelte";
    import ShowcasePage from "./Showcase/ShowcasePage.svelte";
    import ShowcaseRow from "./Showcase/ShowcaseRow.svelte";
    import { loadRoomShowcase } from "./Showcase/state";
    import type { Destination, ShowcaseDestination } from "./open";
    import { IconLayoutGrid, IconSearch, IconX } from "@wa-icons";

    export let visible: boolean;
    export let focus: Destination | undefined = undefined;

    let expanded = false;
    // A universe's Showcase page, over the home feed
    let showcase: ShowcaseDestination | undefined;
    let view: HTMLElement;
    let input = "";
    let query = fresh();
    let shelves: Shelf[] = [];
    let tags: Tag[] = [];
    // The list of categories, over the page
    let listing = false;
    let listButton: HTMLButtonElement | undefined;
    let chips: HTMLDivElement | undefined;
    let tagRow: HTMLDivElement | undefined;
    let page = emptyPage();
    let picks: DiscoverCard[] = [];
    let since = 0;
    let recorded = false;
    let loading = false;
    let error: "offline" | "gone" | undefined;
    // The card that did not open, so that Try again opens it rather than loading something else
    let failedCard: DiscoverCard | undefined;
    let pages = 1;
    let scroll = 0;
    let turn = 0;
    let wasVisible = false;
    let lastFocus: typeof focus;
    let opening = false;
    const formats = [
        ["app", "apps"],
        ["page", "pages"],
        ["brick_template", "templates"],
    ] as const;
    $: words = discoverWords($locale);
    let lang: "ar" | "en";
    $: lang = $locale.startsWith("ar") ? "ar" : "en";
    $: shelf = shelves.find((item) => item.id === query.shelf);
    $: categorised = hasCategories(shelves);
    // One tag at a time, under the category's title: those in use there, with the chosen one first
    $: tagChoices =
        !categorised || query.search || query.format || query.artifactId
            ? []
            : tagsOf(
                  [...new Set([...(query.tag ? [query.tag] : []), ...((query.shelf !== "new" && shelf?.tags) || [])])],
                  tags
              );
    $: heading = query.search
        ? words.results.replace("{query}", () => query.search)
        : query.shelf === "picks"
        ? words.picks
        : shelf?.slug === "games" && query.format === "brick_template"
        ? words.gameTemplates
        : shelf?.slug === "games" && !categorised
        ? undefined
        : query.tag && query.shelf === "new"
        ? words.all
        : shelf?.label[lang];
    $: newer = since && home(query) ? page.items.filter((card) => Date.parse(card.listedAt) > since) : [];
    // Little to show: the front page with only a few things on it, or a shelf with nothing. Say why it is quiet and offer
    // to make something. A search that found nothing says "No results" instead.
    $: quiet =
        !loading &&
        !error &&
        !query.search &&
        !page.next &&
        (home(query) ? page.items.length < 6 : page.items.length === 0);
    $: show(visible, focus);

    // Keep only the previous successful visit time in this tab. Do not label older items as new.
    function visit() {
        if (recorded || !localUserStore.isLogged()) return;
        recorded = true;
        try {
            const id = localUserStore.getLocalUser()?.uuid;
            if (!id) return;
            const key = "discover:lastVisit:" + id;
            const now = Date.now();
            const previous = Number(sessionStorage.getItem(key));
            if (previous > 0 && previous < now) since = previous;
            sessionStorage.setItem(key, String(now));
        } catch {
            // Browsing works without storage.
        }
    }
    function visitDate(date: number, language: string) {
        return new Date(date).toLocaleDateString(
            language,
            Date.now() - date < 7 * 86400000 ? { weekday: "long" } : { month: "short", day: "numeric" }
        );
    }

    let making = false;
    let makeFailed = false;
    async function makeWithBrick() {
        if (making) return;
        making = true;
        makeFailed = false;
        try {
            const { openBrickChat } = await import("../../Chat/Bricks/BrickChat");
            const { ownBrickId } = await import("../../Chat/Bricks/OwnBrick");
            const signedIn = localUserStore.isLogged();
            const opened = await openBrickChat(await ownBrickId(signedIn));
            // The guests' Brick has no chat room to hand back: it opens its own screen.
            if (signedIn && !opened) makeFailed = true;
        } catch {
            makeFailed = true;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- further taps return while this one is in flight.
            making = false;
        }
    }

    function container() {
        return view?.closest<HTMLElement>(".list") ?? view?.parentElement;
    }
    function remember() {
        scroll = container()?.scrollTop ?? 0;
    }
    function toTop(top: number) {
        void tick().then(() => {
            const list = container();
            if (list) list.scrollTop = top;
        });
    }
    function showShowcase(to: ShowcaseDestination) {
        if (!showcase) remember();
        showcase = to;
        toTop(0);
    }
    function leaveShowcase() {
        showcase = undefined;
        toTop(scroll);
    }
    function show(active: boolean, destination: typeof focus) {
        if (!active) {
            turn++;
            wasVisible = false;
            recorded = false;
            since = 0;
            return;
        }
        if (destination !== lastFocus) {
            lastFocus = destination;
            input = "";
            query = {
                ...fresh(),
                artifactId: destination?.artifactId,
                shelf: destination?.shelf ?? "new",
                tag: destination?.tag,
            };
            showcase = destination?.showcase;
            pages = 1;
            scroll = 0;
        } else if (wasVisible) return;
        wasVisible = true;
        void loadRoomShowcase();
        void read(false);
    }

    onDestroy(() => turn++);
    async function read(more: boolean) {
        const request = ++turn;
        const selected = query;
        const start = more ? page.next : undefined;
        const depth = more ? 1 : pages;
        loading = true;
        error = undefined;
        failedCard = undefined;
        if (!more) {
            page = emptyPage();
            picks = [];
        }
        try {
            const [catalog, first, chosen] = await Promise.all([
                more ? { shelves, tags } : getCatalog(),
                readPage(selected, start),
                !more && home(selected) ? getPage("picks", "").catch(() => undefined) : undefined,
            ]);
            if (request !== turn) return;
            let current = first;
            // Restore the same number of pages using fresh cursors. A withdrawn or replaced version
            // must disappear before the person sees the list again.
            for (let i = 1; i < depth && current.next; i++) {
                // eslint-disable-next-line no-await-in-loop -- Only this page contains the next cursor.
                current = append(current, await readPage(selected, current.next));
                if (request !== turn) return;
            }
            // eslint-disable-next-line require-atomic-updates -- The request generation is checked after each await.
            shelves = catalog.shelves;
            // eslint-disable-next-line require-atomic-updates -- As above.
            tags = catalog.tags ?? [];
            if (!more) picks = chosen?.items ?? [];
            if (home(selected) && !focus?.maker) visit();
            if (more) pages++;
            // eslint-disable-next-line require-atomic-updates -- A newer request invalidates this entire turn.
            page = more ? append(page, current) : current;
            await tick();
            const list = container();
            if (!more && list && request === turn) list.scrollTop = scroll;
        } catch (failure) {
            if (request === turn)
                error = (failure as { status?: number })?.status === 404 && selected.artifactId ? "gone" : "offline";
        } finally {
            if (request === turn) loading = false;
        }
    }
    function select(next: Query) {
        input = next.search;
        query = next;
        pages = 1;
        scroll = 0;
        void read(false);
    }
    function retry() {
        if (error === "gone") select(fresh());
        else if (failedCard) void open(failedCard);
        else void read(!!page.next);
    }
    function search() {
        select({ ...fresh(), search: input.trim() });
    }
    function filter(format?: Format) {
        select({ ...query, format });
    }
    // The chosen chip and the chosen tag move to the front, so the keyboard is put back on them
    async function front(row: HTMLElement | undefined, chosen: string) {
        await tick();
        if (!row) return;
        row.scrollLeft = 0;
        row.querySelector<HTMLElement>(chosen)?.focus({ preventScroll: true });
    }
    function choose(id: string) {
        select({ ...fresh(), shelf: id });
        void front(chips, '[aria-pressed="true"]');
    }
    function filterTag(slug: string) {
        select({ ...query, tag: query.tag === slug ? undefined : slug });
        void front(tagRow, `[data-tag="${slug}"]`);
    }
    function closeList() {
        listing = false;
        void tick().then(() => listButton?.focus({ preventScroll: true }));
    }
    function pickCategory({ id }: Shelf) {
        closeList();
        select({ ...fresh(), shelf: id });
        if (chips) chips.scrollLeft = 0;
    }
    async function open(card: DiscoverCard) {
        if (opening) return;
        const request = turn;
        opening = true;
        error = undefined;
        failedCard = undefined;
        remember();
        try {
            await openCard(card);
        } catch (failure) {
            if (request !== turn) return;
            if ((failure as { status?: number })?.status === 404) {
                page.items = page.items.filter((item) => item.listingId !== card.listingId);
                picks = picks.filter((item) => item.listingId !== card.listingId);
                error = "gone";
            } else {
                error = "offline";
                failedCard = card;
            }
        } finally {
            // eslint-disable-next-line require-atomic-updates -- A second tap returns until this open finishes.
            opening = false;
        }
    }
</script>

<section class="gallery ph-no-capture" bind:this={view} dir={lang === "ar" ? "rtl" : "ltr"} aria-label={words.title}>
    {#if !expanded && !showcase}
        <form role="search" on:submit|preventDefault={search}>
            <button type="submit" aria-label={words.search}><IconSearch font-size="17" /></button>
            <input
                data-testid="discoverSearch"
                aria-label={words.search}
                placeholder={words.search}
                maxlength={SEARCH_MAX}
                autocomplete="off"
                bind:value={input}
            />
            {#if input || query.search}<button type="button" aria-label={words.cancel} on:click={() => select(fresh())}
                    ><IconX font-size="16" /></button
                >{/if}
        </form>
        <div class="chips" role="group" aria-label={words.shelves} bind:this={chips}>
            {#if query.search}
                <button type="button" aria-pressed={!query.format} on:click={() => filter()}>{words.all}</button>
                {#each formats as choice (choice[0])}
                    <button type="button" aria-pressed={query.format === choice[0]} on:click={() => filter(choice[0])}
                        >{words[choice[1]]}</button
                    >
                {/each}
            {:else}
                {#if categorised && usedCategories(shelves).length}
                    <button
                        type="button"
                        class="categories-button"
                        data-testid="discoverCategories"
                        aria-haspopup="dialog"
                        bind:this={listButton}
                        on:click={() => (listing = true)}><IconLayoutGrid font-size="16" />{words.categories}</button
                    >
                {/if}
                {#each chipsOf(shelves, query.shelf) as item (item.id)}
                    <button
                        type="button"
                        data-testid="discoverShelf"
                        aria-pressed={query.shelf === item.id && !query.artifactId && !query.allNew}
                        on:click={() => choose(item.id)}>{item.id === "new" ? words.all : item.label[lang]}</button
                    >
                {/each}
            {/if}
        </div>
    {/if}
    {#if listing && visible}
        <!-- On a computer it opens inside the panel, under the chips; a phone keeps the bottom sheet -->
        <Sheet label={words.categories} close={closeList} anchor={chips}>
            <h3>{words.categories}</h3>
            <CategoryGrid categories={usedCategories(shelves)} language={lang} onPick={pickCategory} />
        </Sheet>
    {/if}
    {#if error}
        <div class="notice" role="alert">
            {words[error]}
            <button type="button" on:click={retry}>{words.retry}</button>
        </div>
    {/if}
    {#if showcase}
        <!-- Kept while a maker's page covers it, so that its way back leads here -->
        <div class="showcase" hidden={expanded}>
            <!-- Another universe's Showcase is another page: nothing of the last one may stay -->
            {#key showcase.universeId}
                <ShowcasePage at={showcase} {visible} onOpen={open} show={showShowcase} close={leaveShowcase} />
            {/key}
        </div>
    {:else if home(query) && !error && !expanded}
        <ShowcaseRow onOpen={open} show={showShowcase} />
    {/if}
    <div class="browse" hidden={!!showcase && !expanded}>
        <SavedTabs {visible} {focus} home={home(query) && !error} onOpen={open} bind:expanded>
            {#if home(query) && picks.length}
                <div class="title">
                    <h3>{words.picks}</h3>
                    <small>{words.pickedBy}</small>
                    <button type="button" on:click={() => select({ ...fresh(), shelf: "picks" })}>{words.seeAll}</button
                    >
                </div>
                <div class="rail">
                    {#each picks as card (card.listingId)}
                        <Card {card} onOpen={open} />
                    {/each}
                </div>
            {/if}
            {#if !home(query) && heading && (page.items.length || tagChoices.length)}<h3>{heading}</h3>{/if}
            {#if tagChoices.length}
                <div class="tags" role="group" aria-label={words.tags} bind:this={tagRow}>
                    {#each tagChoices as tag (tag.slug)}
                        <button
                            type="button"
                            data-testid="discoverTag"
                            data-tag={tag.slug}
                            aria-pressed={query.tag === tag.slug}
                            on:click={() => filterTag(tag.slug)}
                            >{tag.label[lang]}{#if query.tag === tag.slug}<IconX font-size="14" />{/if}</button
                        >
                    {/each}
                </div>
            {/if}
            {#if page.items.length}
                {#if home(query)}
                    <div class="title">
                        <h3>{newer.length ? words.since.replace("{date}", visitDate(since, $locale)) : heading}</h3>
                        <button
                            type="button"
                            data-testid="discoverAllNew"
                            on:click={() => select({ ...fresh(), allNew: true })}>{words.seeAll}</button
                        >
                    </div>
                {/if}
                <div class="grid" class:preview={home(query)}>
                    {#each home(query) ? (newer.length ? newer : page.items).slice(0, 6) : page.items as card (card.listingId)}
                        <Card {card} onOpen={open} />
                    {/each}
                </div>
            {:else if !loading && !error && query.search}
                <p role="status">{words.noResults}</p>
            {/if}
            {#if quiet}
                <div class="new-here" data-testid="discoverQuiet">
                    <p role="status">{words.newHere}</p>
                    <button type="button" data-testid="discoverMake" disabled={making} on:click={makeWithBrick}
                        >{words.makeWithBrick}</button
                    >
                    {#if makeFailed}<p role="alert">{wordsFor($locale).brickUnavailable}</p>{/if}
                </div>
            {/if}
            {#if loading}
                <div class="loading" role="status" aria-busy="true" />
            {:else if page.next && !error && !home(query)}
                <button type="button" class="more" on:click={() => read(true)}>{words.more}</button>
            {/if}
            {#if shelf?.slug === "games" && !query.search && !query.format}
                <!-- The shelf itself, narrowed to templates. Tapping the shelf's chip shows everything on it again. -->
                <button
                    type="button"
                    class="games"
                    on:click={() => select({ ...fresh(), shelf: query.shelf, format: "brick_template" })}
                    ><span aria-hidden="true">＋</span> {words.gameTemplates} · <strong>{words.seeAll}</strong></button
                >
            {/if}
        </SavedTabs>
    </div>
</section>

<style>
    .browse:not([hidden]),
    .showcase:not([hidden]) {
        display: contents;
    }
    .new-here {
        display: flex;
        flex-direction: column;
        gap: 12px;
        /* Room to scroll it clear of the chat button that floats over a phone's sheet. */
        margin-bottom: 84px;
        padding: 16px;
        border-radius: 16px;
        background: #ffffff0d;
        border: 1px solid #ffffff14;
    }
    .new-here p {
        margin: 0;
        font-size: 14px;
        color: #d9d4e6;
    }
    .new-here button {
        min-height: 44px;
        padding: 0 18px;
        border-radius: 24px;
        font-weight: 700;
        font-size: 15px;
        background: linear-gradient(110deg, #8428ff, #4654fa);
    }
    .gallery {
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 0;
        color: #fff;
        container-type: inline-size;
    }
    button,
    input {
        font: inherit;
        color: inherit;
        margin: 0;
        padding: 0;
        min-width: 0;
        border: 0;
        background: none;
    }
    button {
        cursor: pointer;
    }
    button:focus-visible,
    form:focus-within {
        outline: 2px solid #c5b2ff;
        outline-offset: 1px;
    }
    form {
        display: flex;
        align-items: center;
        width: 100%;
        background: #17151f;
        border: 1px solid #ffffff26;
        border-radius: 24px;
        color: #bbb6ca;
    }
    form button {
        width: 38px;
        height: 38px;
        display: grid;
        place-items: center;
        flex: none;
    }
    input {
        flex: 1;
        color: white;
        outline: none;
        font-size: 14px;
    }
    input::placeholder {
        color: #b7b2c4;
    }
    .chips .categories-button {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: #dccfff;
        border-color: #a984ff80;
        font-weight: 600;
    }
    .tags {
        display: flex;
        gap: 7px;
        overflow-x: auto;
        scrollbar-width: none;
        padding: 3px 2px;
    }
    .tags button {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        flex: none;
        min-height: 34px;
        padding: 0 12px;
        border-radius: 10px;
        font-size: 13px;
        white-space: nowrap;
        background: #ffffff12;
        color: #ddd7ea;
    }
    .tags button[aria-pressed="true"] {
        background: #4b2a86;
        color: #fff;
        font-weight: 600;
    }
    .chips,
    .rail {
        display: flex;
        gap: 7px;
        overflow-x: auto;
        scrollbar-width: thin;
        scrollbar-color: #665a88 transparent;
        padding: 3px 2px;
    }
    .chips button,
    .more {
        border-radius: 24px;
        background: #17151f;
        border: 1px solid #ffffff26;
        padding: 6px 13px;
        font-size: 13px;
        min-height: 32px;
        white-space: nowrap;
        flex: none;
    }
    .chips button[aria-pressed="true"] {
        background: #fff;
        color: #100c1b;
        font-weight: 600;
    }
    .title,
    .notice {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
    }
    .gallery h3 {
        font-family: inherit;
        text-transform: none;
        margin: 4px 0 0;
        font-weight: 700;
        font-size: 16px;
        line-height: 1.3;
    }
    small,
    p {
        font-size: 13px;
        color: #b9b3ca;
    }
    .title button,
    .notice button {
        font-size: 13px;
        font-weight: 600;
        color: #d7c7ff;
        margin-inline-start: auto;
    }
    .rail {
        gap: 10px;
    }
    .rail :global(article) {
        flex: 0 0 clamp(132px, 42%, 168px);
    }
    .grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 16px 10px;
    }
    .games {
        text-align: start;
        padding: 10px;
        border-radius: 12px;
        color: #c8c2da;
        border: 1px dashed #ffffff30;
        background: #ffffff08;
        font-size: 13px;
    }
    .games strong {
        color: #d7c7ff;
    }
    .preview :global(article:nth-child(n + 3)) {
        display: none;
    }
    @container (min-width:456px) {
        .preview :global(article:nth-child(3)) {
            display: flex;
        }
    }
    @container (min-width:600px) {
        .preview :global(article:nth-child(4)) {
            display: flex;
        }
    }
    @container (min-width:748px) {
        .preview :global(article:nth-child(5)) {
            display: flex;
        }
    }
    @container (min-width:896px) {
        .preview :global(article:nth-child(6)) {
            display: flex;
        }
    }
    @container (min-width:456px) {
        .grid {
            grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
        }
    }
    .loading {
        height: 3px;
        border-radius: 3px;
        background: linear-gradient(90deg, transparent, #b698ff, transparent);
    }
</style>
