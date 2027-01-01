<script lang="ts">
    import { onDestroy, tick } from "svelte";
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discover";
    import { sharePanelWords } from "../../../i18n/sharePanel";
    import { SEARCH_MAX } from "../../../common/Discover";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { openSharePanel } from "../Share/open";
    import { getListedArtifact, getPage, getShelves, type DiscoverCard, type Shelf, type Format } from "./api";
    import { append, emptyPage, fresh, home, readPage, sameItem, type Query } from "./model";
    import { openCard } from "./target";
    import Card from "./Card.svelte";
    import SavedTabs from "./Saved/SavedTabs.svelte";
    import PageBar from "./PageBar.svelte";
    import { focusWayBack, keepPlace } from "./top";
    import { IconChevronLeft, IconSearch, IconX } from "@wa-icons";

    export let visible: boolean;
    export let focus: { artifactId?: string; maker?: string; yours?: boolean } | undefined = undefined;

    let expanded = false;
    let view: HTMLElement;
    let input = "";
    let query = fresh();
    let shelves: Shelf[] = [];
    let page = emptyPage();
    let picks: DiscoverCard[] = [];
    // The maker's own card, when they came from Share to see it: first on the home view, and marked for them alone
    let mine: DiscoverCard | undefined;
    $: ownId = focus?.yours ? focus.artifactId : undefined;
    $: panelWords = sharePanelWords($locale);
    $: first = mine && home(query) ? mine : undefined;
    $: fresher = first ? page.items.filter((card) => !sameItem(card, first)) : [];
    let since = 0;
    let recorded = false;
    let loading = false;
    let error: "offline" | "gone" | undefined;
    // The card that did not open, so that Try again opens it rather than loading something else
    let failedCard: DiscoverCard | undefined;
    let pages = 1;
    let scroll = 0;
    // "See all" opens a page: what was under it, for the way back
    let below: { query: Query; pages: number; scroll: number; back: () => void } | undefined;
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
    $: heading = query.search
        ? words.results.replace("{query}", () => query.search)
        : query.shelf === "picks"
        ? words.picks
        : shelf?.slug === "games"
        ? query.format === "brick_template"
            ? words.gameTemplates
            : undefined
        : shelf?.label[lang];
    $: newer = since && home(query) ? page.items.filter((card) => Date.parse(card.listedAt) > since) : [];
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

    function container() {
        return view?.closest<HTMLElement>(".list") ?? view?.parentElement;
    }
    function remember() {
        scroll = container()?.scrollTop ?? 0;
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
            // To see their own card the maker lands on the home view; any other link to one creation shows it alone
            query = { ...fresh(), artifactId: destination?.yours ? undefined : destination?.artifactId };
            mine = undefined;
            below = undefined;
            pages = 1;
            scroll = 0;
        } else if (wasVisible) return;
        wasVisible = true;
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
            mine = undefined;
        }
        try {
            const own = !more && home(selected) && focus?.yours ? focus.artifactId : undefined;
            const [rows, first, chosen, listed] = await Promise.all([
                more ? shelves : getShelves(),
                readPage(selected, start),
                !more && home(selected) ? getPage("picks", "").catch(() => undefined) : undefined,
                // No longer listed: Discover reads as it always does
                own
                    ? getListedArtifact(own)
                          .then((found) => found.item)
                          .catch(() => undefined)
                    : undefined,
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
            shelves = rows;
            if (!more) picks = chosen?.items ?? [];
            if (!more && home(selected)) mine = listed;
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
        below = undefined;
        input = next.search;
        query = next;
        pages = 1;
        scroll = 0;
        void read(false);
    }
    function openList(next: Query) {
        const kept = { query, pages, scroll: container()?.scrollTop ?? 0, back: keepPlace(view) };
        select(next);
        below = kept;
        focusWayBack(view);
    }
    function closeList() {
        const kept = below;
        if (!kept) return;
        below = undefined;
        query = kept.query;
        input = query.search;
        pages = kept.pages;
        // Where the home was, so the list read again doesn't jump to the top
        scroll = kept.scroll;
        void read(false);
        kept.back();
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
    {#if ownId}
        <button
            type="button"
            class="back"
            data-testid="discoverBackToShare"
            on:click={() => openSharePanel(ownId ?? "")}
        >
            <span class="turn" aria-hidden="true"><IconChevronLeft font-size="18" /></span>{panelWords.backToShare}
        </button>
    {/if}
    {#if below && !expanded}
        <PageBar back={closeList} name={heading ?? words.title} />
    {/if}
    {#if !expanded && !below}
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
        <div class="chips" role="group" aria-label={words.shelves}>
            {#if query.search}
                <button type="button" aria-pressed={!query.format} on:click={() => filter()}>{words.all}</button>
                {#each formats as choice (choice[0])}
                    <button type="button" aria-pressed={query.format === choice[0]} on:click={() => filter(choice[0])}
                        >{words[choice[1]]}</button
                    >
                {/each}
            {:else}
                {#each shelves as item (item.id)}
                    <button
                        type="button"
                        data-testid="discoverShelf"
                        aria-pressed={query.shelf === item.id && !query.artifactId && !query.allNew}
                        on:click={() => select({ ...fresh(), shelf: item.id })}
                        >{item.id === "new" ? words.all : item.label[lang]}</button
                    >
                {/each}
            {/if}
        </div>
    {/if}
    {#if error}
        <div class="notice" role="alert">
            {words[error]}
            <button type="button" on:click={retry}>{words.retry}</button>
        </div>
    {/if}
    <SavedTabs {visible} {focus} home={home(query) && !error} onOpen={open} bind:expanded>
        {#if first}
            <div class="title">
                <h3>{heading ?? ""}</h3>
                <button
                    type="button"
                    data-testid="discoverAllNew"
                    on:click={() => openList({ ...fresh(), allNew: true })}>{words.seeAll}</button
                >
            </div>
            <div class="grid">
                <Card card={first} yours onOpen={open} />
                {#each fresher.slice(0, 5) as card (card.listingId)}
                    <Card {card} onOpen={open} />
                {/each}
            </div>
        {:else if home(query) && picks.length}
            <div class="title">
                <h3>{words.picks}</h3>
                <small>{words.pickedBy}</small>
                <button type="button" on:click={() => openList({ ...fresh(), shelf: "picks" })}>{words.seeAll}</button>
            </div>
            <div class="rail">
                {#each picks as card (card.listingId)}
                    <Card {card} onOpen={open} />
                {/each}
            </div>
        {/if}
        {#if page.items.length && !first}
            {#if home(query)}
                <div class="title">
                    <h3>{newer.length ? words.since.replace("{date}", visitDate(since, $locale)) : heading}</h3>
                    <button
                        type="button"
                        data-testid="discoverAllNew"
                        on:click={() => openList({ ...fresh(), allNew: true })}>{words.seeAll}</button
                    >
                </div>
            {:else if heading && !below}<h3>{heading}</h3>{/if}
            <div class="grid" class:preview={home(query)}>
                {#each home(query) ? (newer.length ? newer : page.items).slice(0, 6) : page.items as card (card.listingId)}
                    <Card {card} onOpen={open} />
                {/each}
            </div>
        {:else if !loading && !error && !first}
            <p role="status">{query.search ? words.noResults : words.empty}</p>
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
                on:click={() => openList({ ...fresh(), shelf: query.shelf, format: "brick_template" })}
                ><span aria-hidden="true">＋</span> {words.gameTemplates} · <strong>{words.seeAll}</strong></button
            >
        {/if}
    </SavedTabs>
</section>

<style>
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
    .back {
        display: flex;
        align-items: center;
        gap: 4px;
        align-self: flex-start;
        min-height: 32px;
        font-size: 14px;
        font-weight: 600;
        color: #d7c7ff;
    }
    .gallery[dir="rtl"] .turn {
        transform: scaleX(-1);
    }
    .turn {
        display: inline-flex;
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
