<script lang="ts">
    import { createEventDispatcher, onDestroy, tick } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { fill, libraryWords } from "../../../i18n/library";
    import { LIBRARY_QUERY_MAX, SHELF_NAME_MAX } from "../../../common/Library";
    import { artifactBadge } from "../artifactBadge";
    import { artifactKindOf } from "../artifactCard";
    import {
        clearReports,
        codeOf,
        createShelf,
        fetchTeams,
        listItems,
        listShelves,
        listVersions,
        orderShelf,
        placeOnShelf,
        removeFromShelf,
        reportCopy,
        restoreCopy,
        withdrawCopy,
        type LibraryItem,
        type LibraryRights,
        type LibraryShelf,
        type LibraryTeam,
        type LibraryVersion,
    } from "./api";
    import { openTeamCopy } from "./open";
    import { defaultTeam, isNew, libraryChanges, libraryHeader, markSeen, rememberTeam } from "./state";
    import { whenWords } from "./when";
    import { overWindow } from "./portal";
    import LibraryCard from "./LibraryCard.svelte";
    import LibraryCover from "./LibraryCover.svelte";
    import TeamBadge from "./TeamBadge.svelte";
    import Sheet from "./Sheet.svelte";
    import { IconCheck, IconChevronDown, IconDots, IconLock, IconPlus, IconSearch, IconX } from "@wa-icons";

    export let visible: boolean;
    /** A team asked for from elsewhere ("See it there"). */
    export let teamId: string | undefined = undefined;
    /** On a universe's own page: that team and no other. */
    export let onlyThisTeam = false;

    /** How many of a shelf and of the collections the first screen shows. */
    const HOME_SHELF = 12;
    const HOME_COLLECTIONS = 4;
    /** No shelf holds more (Orbit's MAX_SHELF_ITEMS). */
    const SHELF_MOST = 200;

    const dispatch = createEventDispatcher<{ yours: undefined }>();
    type View = { kind: "home" } | { kind: "shelf"; id: string } | { kind: "collections" } | { kind: "removed" };
    type SheetState =
        | { kind: "about" | "unshelve" | "withdraw" | "collections"; item: LibraryItem }
        | { kind: "move" | "newCollection" }
        | undefined;

    let teams: LibraryTeam[] = [];
    let team: LibraryTeam | undefined;
    let rights: LibraryRights | undefined;
    let shelves: LibraryShelf[] = [];
    let start: LibraryItem[] = [];
    let shelfItems: LibraryItem[] = [];
    let recent: LibraryItem[] = [];
    let next: number | null = null;
    let view: View = { kind: "home" };
    let input = "";
    let query = "";
    let loading = false;
    let failed = false;
    let busy = false;
    let switching = false;
    let menu: { item: LibraryItem; top: number } | undefined;
    let menuBox: HTMLElement | undefined;
    let sheet: SheetState;
    let versions: LibraryVersion[] | undefined;
    let newName = "";
    let sheetError = "";
    let toast = "";
    let toastTimer: ReturnType<typeof setTimeout> | undefined;
    let turn = 0;
    let root: HTMLElement;
    let seenTick = 0;
    /** The team another part of the app asked for, until it has been shown once. */
    let asked: string | undefined;

    $: words = libraryWords($locale);
    $: rtl = $locale.startsWith("ar");
    $: startShelf = shelves.find((s) => s.kind === "start_here");
    $: collections = shelves.filter((s) => s.kind === "collection");
    $: shelf = view.kind === "shelf" ? shelves.find((s) => view.kind === "shelf" && s.id === view.id) : undefined;
    $: shown = recent.filter((item) => !item.withdrawn);
    $: removed = recent.filter((item) => item.withdrawn);
    $: empty = !loading && !failed && !query && !!rights && shown.length === 0 && next === null;
    $: libraryHeader.set(visible ? { team: team?.name } : undefined);
    $: asked = teamId;
    // Shown again, asked for another team, or a copy changed here: read it all again
    $: if (visible) refresh(teamId, $libraryChanges);
    else close();

    function refresh(_asked?: string, _changes = 0) {
        void load();
    }

    function close() {
        turn++;
        menu = undefined;
        sheet = undefined;
        switching = false;
    }
    onDestroy(() => {
        turn++;
        clearTimeout(toastTimer);
        libraryHeader.set(undefined);
    });

    function say(line: string) {
        toast = line;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => (toast = ""), 4000);
    }

    /** Coming back to the window: a team they were removed from meanwhile must not stay on show. */
    function recheck() {
        // Quietly: what is shown stays until the answer comes
        if (visible && !document.hidden) void load(undefined, true);
    }

    async function load(wanted?: string, quiet = false) {
        const request = ++turn;
        if (!quiet) loading = true;
        failed = false;
        try {
            const answer = await fetchTeams();
            if (request !== turn) return;
            teams = answer.teams;
            const chosen =
                teams.find((t) => t.id === (wanted ?? asked ?? team?.id)) ??
                (onlyThisTeam ? undefined : defaultTeam(teams));
            asked = undefined;
            if (chosen?.id !== team?.id) {
                // Nothing of the earlier team stays while the next one is read
                reset();
                rights = undefined;
                shelves = [];
                start = [];
                recent = [];
                next = null;
            }
            team = chosen;
            if (!chosen) return;
            await read(chosen.id, request);
        } catch {
            if (request === turn) {
                // What was on show is not kept: the person may no longer be in the team
                failed = true;
                reset();
                rights = undefined;
                shelves = [];
                start = [];
                recent = [];
            }
        } finally {
            if (request === turn) loading = false;
        }
    }

    function reset() {
        view = { kind: "home" };
        input = "";
        query = "";
        menu = undefined;
        sheet = undefined;
        shelfItems = [];
    }

    async function all(id: string, shelfId: string): Promise<LibraryItem[]> {
        const items: LibraryItem[] = [];
        let offset: number | null = 0;
        while (offset !== null && items.length < SHELF_MOST) {
            // eslint-disable-next-line no-await-in-loop -- Each page names where the next one starts
            const page: Awaited<ReturnType<typeof listItems>> = await listItems(id, { shelfId, offset });
            items.push(...page.items);
            offset = page.next;
        }
        return items;
    }

    async function read(id: string, request: number) {
        const [list, page] = await Promise.all([listShelves(id), listItems(id, { query: query || undefined })]);
        // Only whoever can put things back is told what was taken out
        const whole =
            list.you.manage && !query ? await listItems(id, { includeWithdrawn: true }).catch(() => page) : page;
        const first = list.shelves.find((s) => s.kind === "start_here");
        const startItems = first && first.itemCount > 0 ? await all(id, first.id) : [];
        const openShelf = view.kind === "shelf" ? view.id : undefined;
        const inShelf = openShelf && list.shelves.some((s) => s.id === openShelf) ? await all(id, openShelf) : [];
        if (request !== turn) return;
        shelves = list.shelves;
        rights = list.you;
        start = startItems;
        shelfItems = inShelf;
        recent = whole.items;
        next = whole.next;
        // eslint-disable-next-line require-atomic-updates -- A newer read took over above, by its turn
        if (openShelf && !list.shelves.some((s) => s.id === openShelf)) view = { kind: "home" };
    }

    async function loadMore() {
        if (!team || next === null || busy) return;
        const request = turn;
        busy = true;
        try {
            const page = await listItems(team.id, {
                query: query || undefined,
                offset: next,
                includeWithdrawn: rights?.manage && !query ? true : undefined,
            });
            if (request !== turn) return;
            recent = [...recent, ...page.items.filter((item) => !recent.some((old) => old.id === item.id))];
            // eslint-disable-next-line require-atomic-updates -- A newer read took over above, by its turn
            next = page.next;
        } catch {
            say(words.failed);
        } finally {
            // eslint-disable-next-line require-atomic-updates -- A second tap returns until this one finishes
            busy = false;
        }
    }

    function choose(id: string) {
        switching = false;
        if (id === team?.id) return;
        reset();
        team = teams.find((t) => t.id === id);
        rememberTeam(id);
        rights = undefined;
        shelves = [];
        start = [];
        recent = [];
        next = null;
        void load(id);
    }

    function search() {
        query = input.trim();
        view = { kind: "home" };
        void load(team?.id);
    }

    async function openShelfView(id: string) {
        if (!team) return;
        view = { kind: "shelf", id };
        shelfItems = [];
        const request = turn;
        try {
            const items = await all(team.id, id);
            if (request === turn) shelfItems = items;
        } catch {
            say(words.failed);
        }
    }

    function open(item: LibraryItem, version?: number) {
        if (!team) return;
        menu = undefined;
        sheet = undefined;
        markSeen(item);
        seenTick++;
        openTeamCopy(team.id, item.id, version, { title: version ? undefined : item.title, kind: item.kind });
    }

    async function openMenu(item: LibraryItem, event: MouseEvent) {
        const button = event.currentTarget as HTMLElement;
        const panel = root.closest<HTMLElement>(".your-artifacts") ?? root;
        const at = button.getBoundingClientRect();
        const box = panel.getBoundingClientRect();
        menu = { item, top: at.bottom - box.top + 6 };
        await tick();
        if (!menuBox || !menu) return;
        // Above the button when it would fall off the bottom of the window
        const over = menu.top + menuBox.offsetHeight - (box.height - 8);
        if (over > 0) menu = { item, top: Math.max(8, menu.top - over) };
        menuBox.querySelector<HTMLElement>("button")?.focus();
    }
    function menuKeys(event: KeyboardEvent) {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        menu = undefined;
    }

    function ask(state: SheetState) {
        menu = undefined;
        sheetError = "";
        newName = "";
        versions = undefined;
        sheet = state;
        if (state?.kind === "about" && state.item.latestVersion > 1) {
            const id = state.item.id;
            listVersions(id)
                .then((list) => {
                    if (sheet?.kind === "about" && sheet.item.id === id) versions = list;
                })
                .catch(() => undefined);
        }
    }

    /** One change to the Library, then everything is read again. Says whether it landed. */
    async function change(action: () => Promise<unknown>, done?: string): Promise<boolean> {
        if (busy || !team) return false;
        busy = true;
        sheetError = "";
        try {
            await action();
            if (done) say(done);
            await load(team.id);
            return true;
        } catch (error) {
            const code = codeOf(error);
            sheetError =
                code === "shelf_full"
                    ? words.shelfFull
                    : code === "shelf_name_taken"
                    ? words.nameTaken
                    : words.actionFailed;
            if (!sheet) say(sheetError);
            return false;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- Further taps return while this one is on its way
            busy = false;
        }
    }

    async function confirmed(action: () => Promise<unknown>) {
        if (await change(action)) sheet = undefined;
    }

    function move(index: number, by: number) {
        if (!startShelf) return;
        const order = start.map((item) => item.id);
        const [moved] = order.splice(index, 1);
        order.splice(index + by, 0, moved);
        const id = startShelf.id;
        void change(() => orderShelf(id, order));
    }

    async function toggle(item: LibraryItem, target: LibraryShelf) {
        const on = item.shelfIds.includes(target.id);
        if (!(await change(() => (on ? removeFromShelf(target.id, item.id) : placeOnShelf(target.id, item.id)))))
            return;
        if (sheet?.kind === "collections")
            sheet = {
                kind: "collections",
                item: {
                    ...item,
                    shelfIds: on ? item.shelfIds.filter((id) => id !== target.id) : [...item.shelfIds, target.id],
                },
            };
    }

    async function create() {
        const name = newName.trim();
        if (!name || !team) return;
        const id = team.id;
        const made = await change(() => createShelf(id, name));
        // What was typed while it was being made stays
        if (made && newName.trim() === name) newName = "";
    }

    /** The first things of a collection that are already on this page: its picture on the tile. */
    const coversOf = (id: string, items: LibraryItem[]) =>
        items.filter((item) => item.shelfIds.includes(id)).slice(0, 3);

    async function createAndClose() {
        const name = newName.trim();
        if (!name || !team) return;
        const id = team.id;
        if (await change(() => createShelf(id, name))) sheet = undefined;
    }

    const count = (n: number, one: string, many: string) => (n === 1 ? one : fill(many, { count: numbers.format(n) }));
    $: numbers = new Intl.NumberFormat($locale);
</script>

<svelte:window on:focus={recheck} />
<svelte:document on:visibilitychange={recheck} />

<section
    class="library ph-no-capture"
    class:on-universe={onlyThisTeam}
    bind:this={root}
    dir={rtl ? "rtl" : "ltr"}
    aria-label={words.title}
>
    {#if team}
        <div class="bar">
            {#if !onlyThisTeam}
                <button
                    type="button"
                    class="team"
                    class:open={switching}
                    aria-expanded={switching}
                    data-testid="libraryTeam"
                    on:click={() => (switching = !switching)}
                >
                    <TeamBadge name={team.name} />
                    <bdi>{team.name}</bdi>
                    <IconChevronDown font-size="14" />
                </button>
            {/if}
            <form role="search" on:submit|preventDefault={search}>
                <button type="submit" aria-label={fill(words.search, { team: team.name })}
                    ><IconSearch font-size="16" /></button
                >
                <input
                    data-testid="librarySearch"
                    aria-label={fill(words.search, { team: team.name })}
                    placeholder={onlyThisTeam
                        ? $LL.home.space.searchLibrary()
                        : fill(words.search, { team: team.name })}
                    maxlength={LIBRARY_QUERY_MAX}
                    autocomplete="off"
                    bind:value={input}
                />
                {#if input || query}<button
                        type="button"
                        aria-label={words.cancel}
                        on:click={() => {
                            input = "";
                            search();
                        }}><IconX font-size="14" /></button
                    >{/if}
            </form>
            {#if onlyThisTeam}
                <button
                    type="button"
                    class="add"
                    aria-label={$LL.home.space.addToLibrary()}
                    title={$LL.home.space.addToLibrary()}
                    data-testid="libraryAdd"
                    on:click={() => dispatch("yours")}><IconPlus font-size="20" /></button
                >
            {/if}
        </div>
        {#if onlyThisTeam && !empty}
            <p class="members-only"><IconLock font-size="14" aria-hidden="true" />{$LL.home.space.onlyMembersOpen()}</p>
        {/if}
        {#if switching}
            <div class="pop teams">
                <p class="head">{words.yourTeams}</p>
                {#each teams as one (one.id)}
                    <button
                        type="button"
                        class="item"
                        aria-pressed={one.id === team.id}
                        on:click={() => choose(one.id)}
                    >
                        <TeamBadge name={one.name} />
                        <span
                            ><bdi>{one.name}</bdi><small>{count(one.members, words.member, words.members)}</small></span
                        >
                        {#if one.id === team.id}<span class="check"><IconCheck font-size="18" /></span>{/if}
                    </button>
                {/each}
                <p class="note">{words.switchNote}</p>
            </div>
        {/if}
    {/if}

    {#if failed}
        <p role="alert">
            {words.failed} <button type="button" class="link" on:click={() => load()}>{words.retry}</button>
        </p>
    {:else if loading && !rights}
        <div class="loading" role="status" aria-busy="true" />
    {:else if team && rights}
        {#if view.kind !== "home"}
            <div class="title">
                <button type="button" class="link" on:click={() => (view = { kind: "home" })}>{words.back}</button>
                <h3>
                    {view.kind === "collections"
                        ? words.collections
                        : view.kind === "removed"
                        ? words.removed
                        : shelf?.kind === "start_here"
                        ? words.startHere
                        : shelf?.name ?? ""}
                </h3>
            </div>
        {/if}

        {#if view.kind === "home" && query}
            {#if !shown.length && !loading}<p role="status">{fill(words.noResults, { team: team.name })}</p>{/if}
        {:else if view.kind === "home" && empty}
            <div class="empty">
                <span class="books" aria-hidden="true"><i /><i /><i /><i /></span>
                <b>{fill(words.emptyTitle, { team: team.name })}</b>
                <p>{words.emptyBody}</p>
                <button type="button" class="go" on:click={() => dispatch("yours")}>{words.emptyGo}</button>
                <small>{fill(words.emptyNote, { team: team.name })}</small>
            </div>
        {:else if view.kind === "home"}
            {#if start.length}
                <div class="title">
                    <h3>{words.startHere}</h3>
                    {#if !onlyThisTeam}<small>{words.startHelp}</small>{/if}
                    {#if onlyThisTeam && rights.organize && start.length > 1}<button
                            type="button"
                            class="link"
                            data-testid="libraryArrange"
                            on:click={() => ask({ kind: "move" })}>{$LL.home.space.arrange()}</button
                        >{/if}
                    {#if startShelf && (!onlyThisTeam || start.length > HOME_SHELF || !rights.organize)}<button
                            type="button"
                            class="link"
                            on:click={() => openShelfView(startShelf?.id ?? "")}>{words.seeAll}</button
                        >{/if}
                </div>
                <div class="rail">
                    {#each start.slice(0, HOME_SHELF) as item, index (item.id)}
                        <LibraryCard
                            {item}
                            place={numbers.format(index + 1)}
                            {words}
                            {seenTick}
                            on:open={() => open(item)}
                            on:menu={({ detail }) => openMenu(item, detail)}
                        />
                    {/each}
                </div>
            {/if}
            {#if collections.length}
                <div class="title">
                    <h3>{words.collections}</h3>
                    {#if collections.length > HOME_COLLECTIONS}<button
                            type="button"
                            class="link"
                            on:click={() => (view = { kind: "collections" })}>{words.seeAll}</button
                        >{/if}
                    {#if onlyThisTeam && rights.organize}<button
                            type="button"
                            class="link"
                            data-testid="libraryNewCollection"
                            aria-label={words.newCollection}
                            on:click={() => ask({ kind: "newCollection" })}>{$LL.home.space.newCollection()}</button
                        >{/if}
                </div>
                <div class="tiles" class:shelf={onlyThisTeam}>
                    {#each collections.slice(0, HOME_COLLECTIONS) as one (one.id)}
                        {@const inside = onlyThisTeam ? coversOf(one.id, shown) : []}
                        <button type="button" class="tile" on:click={() => openShelfView(one.id)}>
                            {#if inside.length > 0}
                                <span class="stack" aria-hidden="true"
                                    >{#each inside as item (item.id)}<LibraryCover
                                            title={item.title}
                                            kind={item.kind}
                                            small
                                        />{/each}</span
                                >
                            {:else}
                                <span class="mosaic" aria-hidden="true"><i /><i /><i /><i /></span>
                            {/if}
                            <span
                                ><b dir="auto">{one.name}</b><small
                                    >{count(one.itemCount, words.item, words.items)}</small
                                ></span
                            >
                        </button>
                    {/each}
                </div>
            {/if}
        {/if}

        {#if view.kind === "collections"}
            <div class="tiles">
                {#each collections as one (one.id)}
                    <button type="button" class="tile" on:click={() => openShelfView(one.id)}>
                        <span class="mosaic" aria-hidden="true"><i /><i /><i /><i /></span>
                        <span
                            ><b dir="auto">{one.name}</b><small>{count(one.itemCount, words.item, words.items)}</small
                            ></span
                        >
                    </button>
                {/each}
            </div>
        {:else if view.kind === "shelf" || view.kind === "removed" || (view.kind === "home" && !empty)}
            {@const rows = view.kind === "shelf" ? shelfItems : view.kind === "removed" ? removed : shown}
            {#if view.kind === "home" && !query && rows.length}
                <div class="title"><h3>{words.recent}</h3></div>
            {/if}
            {#if rows.length && onlyThisTeam && view.kind !== "removed"}
                <div class="grid">
                    {#each rows as item (item.id)}
                        <LibraryCard
                            {item}
                            {words}
                            {seenTick}
                            on:open={() => open(item)}
                            on:menu={({ detail }) => openMenu(item, detail)}
                        />
                    {/each}
                </div>
            {:else if rows.length}
                <ul class="rows">
                    {#each rows as item (item.id)}
                        {@const badge = artifactBadge(artifactKindOf(item.kind), $LL)}
                        <li>
                            {#if view.kind === "removed"}
                                <span class="row">
                                    <span class="kind" style="background:{badge.color}">{badge.label}</span>
                                    <span class="text"
                                        ><b dir="auto">{item.title}</b><small>{item.addedByName}</small></span
                                    >
                                </span>
                                <button
                                    type="button"
                                    class="link"
                                    disabled={busy}
                                    on:click={() => change(() => restoreCopy(item.id))}>{words.putBack}</button
                                >
                            {:else}
                                <button type="button" class="row" data-testid="libraryRow" on:click={() => open(item)}>
                                    <span class="kind" style="background:{badge.color}">{badge.label}</span>
                                    <span class="text">
                                        <b dir="auto">{item.title}</b>
                                        <small>
                                            <TeamBadge name={item.addedByName} round size={16} />
                                            <bdi>{item.addedByName}</bdi> · {fill(words.added, {
                                                when: whenWords(item.createdAt, $locale, words),
                                            })}
                                            {#if item.reports}<em
                                                    >{fill(words.reports, { count: numbers.format(item.reports) })}</em
                                                >{/if}
                                        </small>
                                    </span>
                                    {#if seenTick >= 0 && isNew(item)}<span class="dot" title={words.newForYou} />{/if}
                                </button>
                                <button
                                    type="button"
                                    class="dots plain"
                                    data-testid="libraryMore"
                                    aria-label="{words.more}: {item.title}"
                                    on:click={(event) => openMenu(item, event)}><IconDots font-size="16" /></button
                                >
                            {/if}
                        </li>
                    {/each}
                </ul>
            {:else if view.kind === "shelf" && shelf && !shelf.itemCount}
                <p role="status">{words.emptyShelf}</p>
            {/if}
            {#if view.kind !== "shelf" && next !== null}
                <button type="button" class="more" disabled={busy} on:click={loadMore}>{words.showMore}</button>
            {/if}
        {/if}
        {#if view.kind === "home" && !query && removed.length}
            <button type="button" class="link start" on:click={() => (view = { kind: "removed" })}
                >{words.removed} ({numbers.format(removed.length)})</button
            >
        {/if}
    {/if}
</section>

{#if menu && team && rights}
    {@const item = menu.item}
    {@const onStart = !!startShelf && item.shelfIds.includes(startShelf.id)}
    <div class="menu-over" use:overWindow dir={rtl ? "rtl" : "ltr"}>
        <button type="button" class="away" tabindex="-1" aria-hidden="true" on:click={() => (menu = undefined)} />
        <!-- svelte-ignore a11y-no-static-element-interactions -->
        <div class="pop ph-no-capture" style="top:{menu.top}px" bind:this={menuBox} on:keydown={menuKeys}>
            <p class="head" dir="auto">{item.title}</p>
            <button type="button" class="item" on:click={() => open(item)}>{words.open}</button>
            <button type="button" class="item" on:click={() => ask({ kind: "about", item })}>{words.about}</button>
            {#if rights.organize && startShelf}
                {#if onStart}
                    <button type="button" class="item" on:click={() => ask({ kind: "move" })}>{words.move}</button>
                {:else}
                    <button
                        type="button"
                        class="item"
                        on:click={() => {
                            const id = startShelf?.id ?? "";
                            menu = undefined;
                            void change(() => placeOnShelf(id, item.id));
                        }}>{words.addStart}</button
                    >
                {/if}
                <button type="button" class="item" on:click={() => ask({ kind: "collections", item })}
                    >{words.addCollection}</button
                >
            {/if}
            {#if (rights.organize || rights.manage) && item.reports}
                <button
                    type="button"
                    class="item"
                    on:click={() => {
                        menu = undefined;
                        void change(() => clearReports(item.id));
                    }}>{words.clearReports}</button
                >
            {/if}
            {#if (rights.organize && onStart) || rights.manage}<hr />{/if}
            {#if rights.organize && onStart}
                <button type="button" class="item" on:click={() => ask({ kind: "unshelve", item })}
                    ><span>{words.unshelve}<small>{words.unshelveHelp}</small></span></button
                >
            {/if}
            {#if rights.manage}
                <button type="button" class="item danger" on:click={() => ask({ kind: "withdraw", item })}
                    ><span>{words.withdraw}<small>{words.withdrawHelp}</small></span></button
                >
            {/if}
            <hr />
            <button
                type="button"
                class="item"
                on:click={() => {
                    menu = undefined;
                    void change(() => reportCopy(item.id), words.reported);
                }}>{words.report}</button
            >
        </div>
    </div>
{/if}

{#if sheet?.kind === "about" && team}
    {@const item = sheet.item}
    <Sheet title={words.aboutTitle} {rtl} on:close={() => (sheet = undefined)}>
        <div class="thumb">
            <LibraryCover title={item.title} kind={item.kind} small />
            <span
                ><b dir="auto">{item.title}</b><small
                    >{fill(words.version, { number: numbers.format(item.latestVersion) })}</small
                ></span
            >
        </div>
        <div class="fact">
            <span
                ><TeamBadge name={item.addedByName} round size={22} />{fill(words.addedBy, {
                    name: item.addedByName,
                    when: whenWords(item.createdAt, $locale, words, true),
                })}</span
            >
        </div>
        <div class="fact"><span>{fill(words.madeWith, { maker: item.makerName })}</span></div>
        <div class="good">{fill(words.keeps, { team: team.name, name: item.addedByName })}</div>
        <p class="quiet">{fill(words.everyone, { team: team.name })}</p>
        {#if versions && versions.length > 1}
            <div class="fact">
                <small>{words.history}</small>
                {#each versions as one (one.number)}
                    <button type="button" class="link start" on:click={() => open(item, one.number)}
                        >{fill(words.version, { number: numbers.format(one.number) })} · {whenWords(
                            one.createdAt,
                            $locale,
                            words,
                            true
                        )}</button
                    >
                {/each}
            </div>
        {/if}
        <div class="acts">
            <button type="button" on:click={() => (sheet = undefined)}>{words.back}</button>
            <button type="button" class="go" on:click={() => open(item)}>{words.open}</button>
        </div>
    </Sheet>
{:else if sheet?.kind === "unshelve" && startShelf}
    {@const item = sheet.item}
    <Sheet title={words.unshelveTitle} {rtl} on:close={() => (sheet = undefined)}>
        <p>{fill(words.unshelveBody, { title: item.title })}</p>
        {#if sheetError}<p role="alert">{sheetError}</p>{/if}
        <div class="acts">
            <button type="button" on:click={() => (sheet = undefined)}>{words.cancel}</button>
            <button
                type="button"
                class="go"
                disabled={busy}
                on:click={() => confirmed(() => removeFromShelf(startShelf?.id ?? "", item.id))}
                >{words.unshelve}</button
            >
        </div>
    </Sheet>
{:else if sheet?.kind === "withdraw" && team}
    {@const item = sheet.item}
    <Sheet title={words.withdrawTitle} {rtl} on:close={() => (sheet = undefined)}>
        <p>{fill(words.withdrawBody, { team: team.name, title: item.title })}</p>
        <div class="warn">{fill(words.withdrawNote, { name: item.addedByName })}</div>
        {#if sheetError}<p role="alert">{sheetError}</p>{/if}
        <div class="acts">
            <button type="button" on:click={() => (sheet = undefined)}>{words.cancel}</button>
            <button type="button" class="red" disabled={busy} on:click={() => confirmed(() => withdrawCopy(item.id))}
                >{words.withdraw}</button
            >
        </div>
    </Sheet>
{:else if sheet?.kind === "move"}
    <Sheet title={words.moveTitle} {rtl} on:close={() => (sheet = undefined)}>
        {#each start as item, index (item.id)}
            <div class="fact order">
                <span>
                    <b>{numbers.format(index + 1)}</b>
                    <bdi>{item.title}</bdi>
                    <button
                        type="button"
                        disabled={busy || index === 0}
                        aria-label={fill(words.moveUp, { title: item.title })}
                        on:click={() => move(index, -1)}>↑</button
                    >
                    <button
                        type="button"
                        disabled={busy || index === start.length - 1}
                        aria-label={fill(words.moveDown, { title: item.title })}
                        on:click={() => move(index, 1)}>↓</button
                    >
                </span>
            </div>
        {/each}
        {#if sheetError}<p role="alert">{sheetError}</p>{/if}
        <div class="acts">
            <button type="button" class="go" on:click={() => (sheet = undefined)}>{words.done}</button>
        </div>
    </Sheet>
{:else if sheet?.kind === "newCollection"}
    <Sheet title={words.newCollection} {rtl} on:close={() => (sheet = undefined)}>
        <form class="new-shelf" on:submit|preventDefault={createAndClose}>
            <label class="fact">
                <small>{words.collectionName}</small>
                <input
                    aria-label={words.collectionName}
                    maxlength={SHELF_NAME_MAX}
                    data-testid="libraryCollectionName"
                    bind:value={newName}
                />
            </label>
            {#if sheetError}<p role="alert">{sheetError}</p>{/if}
            <div class="acts">
                <button type="button" on:click={() => (sheet = undefined)}>{words.cancel}</button>
                <button type="submit" class="go" disabled={busy || !newName.trim()}>{words.create}</button>
            </div>
        </form>
    </Sheet>
{:else if sheet?.kind === "collections"}
    {@const item = sheet.item}
    <Sheet title={words.collectionsTitle} {rtl} on:close={() => (sheet = undefined)}>
        {#each collections as one (one.id)}
            <label class="fact check-row">
                <span>
                    <input
                        type="checkbox"
                        checked={item.shelfIds.includes(one.id)}
                        disabled={busy}
                        on:change={() => toggle(item, one)}
                    />
                    <bdi>{one.name}</bdi>
                </span>
            </label>
        {/each}
        <form class="fact" on:submit|preventDefault={create}>
            <small>{words.newCollection}</small>
            <input aria-label={words.collectionName} maxlength={SHELF_NAME_MAX} bind:value={newName} />
            <button type="submit" class="link start" disabled={busy || !newName.trim()}>{words.create}</button>
        </form>
        {#if sheetError}<p role="alert">{sheetError}</p>{/if}
        <div class="acts">
            <button type="button" class="go" on:click={() => (sheet = undefined)}>{words.done}</button>
        </div>
    </Sheet>
{/if}

{#if toast}
    <div class="toast" role="status" use:overWindow dir={rtl ? "rtl" : "ltr"}>
        <IconCheck font-size="16" />{toast}
    </div>
{/if}

<style>
    .library {
        display: flex;
        flex-direction: column;
        gap: 12px;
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
        text-align: start;
    }
    button:disabled {
        opacity: 0.45;
        cursor: default;
    }
    button:focus-visible,
    form:focus-within {
        outline: 2px solid #c5b2ff;
        outline-offset: 1px;
    }
    .bar {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .team {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        max-width: 55%;
        padding: 6px 10px 6px 6px;
        border-radius: 999px;
        background: #ffffff14;
        border: 1px solid #ffffff29;
        font-weight: 600;
        font-size: 13px;
    }
    [dir="rtl"] .team {
        padding: 6px 6px 6px 10px;
    }
    .team.open {
        border-color: #a78bfacc;
        background: #8629fc2e;
    }
    .team bdi {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }
    .bar form {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 8px 12px;
        border-radius: 999px;
        background: #ffffff0f;
        border: 1px solid #ffffff1a;
        color: #ffffff80;
    }
    .bar input {
        flex: 1;
        outline: none;
        color: #fff;
        font-size: 13px;
    }
    .pop {
        display: flex;
        flex-direction: column;
        gap: 2px;
        width: min(330px, calc(100% - 24px));
        box-sizing: border-box;
        padding: 8px;
        border-radius: 16px;
        background: #1a1726;
        border: 1px solid #ffffff24;
        box-shadow: 0 18px 50px #0000008c;
        color: #fff;
    }
    .menu-over {
        position: absolute;
        inset: 0;
        z-index: 29;
    }
    .menu-over .away {
        position: absolute;
        inset: 0;
        width: 100%;
    }
    .menu-over .pop {
        position: absolute;
        inset-inline-start: 12px;
        max-height: calc(100% - 16px);
        overflow-y: auto;
    }
    .pop .head {
        margin: 0;
        padding: 6px 8px 4px;
        font-size: 11.5px;
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: #ffffff8c;
    }
    .pop .item {
        display: flex;
        align-items: center;
        gap: 10px;
        flex: none;
        padding: 9px 8px;
        border-radius: 10px;
        font-size: 14px;
    }
    .pop .item:hover,
    .pop .item[aria-pressed="true"] {
        background: #8629fc33;
    }
    .pop .item small {
        display: block;
        font-size: 12px;
        color: #ffffff8c;
    }
    .pop .check {
        margin-inline-start: auto;
        color: #c4b5fd;
    }
    .pop .danger {
        color: #fca5a5;
    }
    .pop hr {
        width: calc(100% - 12px);
        margin: 4px 6px;
        border: 0;
        border-top: 1px solid #ffffff1a;
    }
    .pop .note {
        margin: 0;
        padding: 6px 8px;
        font-size: 12px;
        color: #ffffff8c;
    }
    .title {
        display: flex;
        align-items: baseline;
        gap: 8px;
        flex-wrap: wrap;
        margin-bottom: -4px;
    }
    .library h3 {
        margin: 2px 0 0;
        font-family: inherit;
        font-size: 15px;
        font-weight: 700;
        text-transform: none;
        letter-spacing: 0;
    }
    .title small {
        font-size: 12px;
        color: #ffffff80;
    }
    .title > .link:last-child {
        margin-inline-start: auto;
    }
    .link {
        font-size: 12px;
        font-weight: 600;
        color: #c4b5fd;
    }
    .start {
        align-self: flex-start;
    }
    .rail {
        display: flex;
        gap: 10px;
        overflow-x: auto;
        padding: 6px 6px 4px;
        margin: -6px -6px 0;
        scrollbar-width: thin;
        scrollbar-color: #665a88 transparent;
    }
    .rail > :global(.lib-card) {
        flex: 0 0 clamp(132px, 42%, 168px);
    }
    .dot {
        width: 8px;
        height: 8px;
        flex: none;
        border-radius: 50%;
        background: #a78bfa;
        margin-inline-start: auto;
    }
    .dots {
        display: grid;
        place-items: center;
        width: 28px;
        height: 28px;
        flex: none;
        border-radius: 50%;
        background: #0a0814bf;
        border: 1px solid #ffffff33;
    }
    .dots.plain {
        background: none;
        border: 0;
        color: #ffffff99;
    }
    .tiles {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
    }
    @container (min-width:600px) {
        .tiles {
            grid-template-columns: repeat(3, minmax(0, 1fr));
        }
    }
    .tile {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px;
        border-radius: 12px;
        background: #ffffff0d;
        border: 1px solid #ffffff14;
    }
    .tile > span:last-child {
        min-width: 0;
    }
    .tile b {
        display: block;
        font-size: 13px;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }
    .tile small {
        font-size: 11.5px;
        color: #ffffff8c;
    }
    .mosaic {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 2px;
        width: 40px;
        height: 40px;
        flex: none;
        border-radius: 8px;
        overflow: hidden;
    }
    .mosaic i {
        background: #2f5bea;
    }
    .mosaic i:nth-child(2) {
        background: #f6f3ee;
    }
    .mosaic i:nth-child(3) {
        background: #7c3aed;
    }
    .mosaic i:nth-child(4) {
        background: #f97316;
    }
    .rows {
        list-style: none;
        margin: 0;
        padding: 4px;
        display: flex;
        flex-direction: column;
        gap: 2px;
        border-radius: 14px;
        background: #ffffff0d;
        border: 1px solid #ffffff14;
    }
    .rows li {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 0 4px;
    }
    .rows .row {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 8px 4px;
    }
    .kind {
        width: 36px;
        height: 36px;
        flex: none;
        display: grid;
        place-items: center;
        border-radius: 10px;
        font-weight: 800;
        font-size: 9.5px;
        text-transform: uppercase;
        color: #fff;
    }
    .text {
        flex: 1;
        min-width: 0;
    }
    .text b {
        display: block;
        font-size: 14px;
        font-weight: 500;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }
    .text small {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 5px;
        font-size: 12px;
        color: #ffffff8c;
    }
    .text em {
        font-style: normal;
        color: #fca5a5;
    }
    p {
        margin: 0;
        font-size: 13px;
        color: #b9b3ca;
    }
    .more {
        align-self: center;
        text-align: center;
        padding: 6px 13px;
        border-radius: 24px;
        background: #17151f;
        border: 1px solid #ffffff26;
        font-size: 13px;
    }
    .empty {
        display: grid;
        justify-items: center;
        text-align: center;
        gap: 10px;
        padding: 30px 14px;
        border-radius: 16px;
        border: 1px dashed #ffffff2e;
        background: #ffffff08;
    }
    .empty b {
        font-size: 16px;
    }
    .empty p {
        line-height: 1.45;
    }
    .empty .go {
        min-height: 40px;
        padding: 0 18px;
        border-radius: 999px;
        background: linear-gradient(135deg, #8629fc, #4156f6);
        font-weight: 700;
        font-size: 14px;
    }
    .empty small {
        font-size: 12px;
        color: #ffffff80;
    }
    .books {
        display: flex;
        align-items: flex-end;
        gap: 4px;
        height: 46px;
    }
    .books i {
        width: 12px;
        height: 30px;
        border-radius: 3px;
        background: #6a8cff;
    }
    .books i:nth-child(2) {
        height: 42px;
        background: #a78bfa;
    }
    .books i:nth-child(3) {
        height: 24px;
        background: #f97316;
    }
    .books i:nth-child(4) {
        height: 36px;
        background: #22c55e;
    }
    .loading {
        height: 3px;
        border-radius: 3px;
        background: linear-gradient(90deg, transparent, #b698ff, transparent);
    }
    .order span b {
        width: 18px;
        flex: none;
    }
    .order bdi {
        flex: 1;
        min-width: 0;
    }
    .order button {
        width: 36px;
        height: 36px;
        flex: none;
        text-align: center;
        border-radius: 10px;
        background: #ffffff14;
    }
    .grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
        gap: 16px 12px;
    }
    .members-only {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-top: -4px;
        padding: 0 2px;
    }
    /* On its universe's own page: the look of every other page of the home, its shelves running to the edges. */
    .on-universe {
        gap: 12px;
        padding: 0 16px 20px;
        font-size: 15px;
    }
    .on-universe .bar form > button :global(svg) {
        width: 19px;
        height: 19px;
    }
    .on-universe .bar form > button {
        display: grid;
        place-items: center;
    }
    .on-universe .bar form {
        height: 44px;
        box-sizing: border-box;
        padding: 0 14px;
        background: #ffffff12;
        color: var(--uh-mut);
    }
    /* Under 16px an iPhone zooms the page in when the keyboard opens. */
    .on-universe .bar input {
        height: 100%;
        font-size: 16px;
    }
    .on-universe .bar input::placeholder {
        color: var(--uh-mut);
        font-size: 15px;
        opacity: 1;
    }
    .on-universe .add {
        display: grid;
        flex: none;
        place-items: center;
        width: 44px;
        height: 44px;
        border-radius: 22px;
        background: #ffffff14;
    }
    .on-universe .members-only {
        color: var(--uh-mut);
    }
    .on-universe .title {
        margin: 10px 0 -2px;
    }
    .library.on-universe h3 {
        margin: 0;
        font-size: 16px;
        font-weight: 600;
    }
    .on-universe .title .link {
        min-height: 32px;
        font-size: 13.5px;
    }
    .on-universe .rail {
        gap: 12px;
        margin: 0 -16px;
        padding: 0 16px 4px;
        scroll-padding: 16px;
        scrollbar-width: none;
    }
    .on-universe .rail > :global(.lib-card) {
        flex-basis: 152px;
    }
    .on-universe :global(.lib-card .name) {
        margin-top: 6px;
        font-size: 14.5px;
    }
    .on-universe :global(.lib-card .by) {
        font-size: 13px;
    }
    .on-universe :global(.lib-card .dots) {
        width: 34px;
        height: 34px;
        border: 0;
        background: #14121ed1;
    }
    .on-universe :global(.lib-card .dots::before) {
        content: "";
        position: absolute;
        inset: -5px;
    }
    .on-universe :global(.lib-card .new) {
        top: 12px;
        inset-inline-end: 46px;
    }
    .on-universe :global(.lib-card .num) {
        top: 8px;
        inset-inline-start: 8px;
        width: 26px;
        height: 26px;
        background: #14121ed9;
        color: #fff;
        font-size: 13px;
    }
    /* The place in the shelf is told where the kind is told elsewhere. */
    .on-universe :global(.lib-card:has(.num) .kind) {
        display: none;
    }
    .on-universe .tile {
        min-height: 60px;
        padding: 10px 12px;
        border-radius: 18px;
    }
    .on-universe .tile b {
        font-size: 14.5px;
    }
    .on-universe .tile small {
        font-size: 12.5px;
        color: var(--uh-mut);
    }
    .on-universe .tiles.shelf {
        display: flex;
        gap: 12px;
        margin: 0 -16px;
        padding: 0 16px 4px;
        overflow-x: auto;
        scroll-padding: 16px;
        scrollbar-width: none;
    }
    .on-universe .tiles.shelf .tile {
        flex: none;
        flex-direction: column;
        align-items: flex-start;
        gap: 14px;
        width: 150px;
        padding: 13px;
    }
    .on-universe .tiles.shelf .tile > span:last-child {
        max-width: 100%;
    }
    .stack {
        display: flex;
        height: 34px;
        pointer-events: none;
    }
    .stack > :global(.cover) {
        width: 50px;
        height: 34px;
        aspect-ratio: auto;
        padding: 5px;
        border-radius: 8px;
    }
    .stack > :global(.cover + .cover) {
        margin-inline-start: -14px;
        box-shadow: 0 0 0 2px #1d1a2b;
    }
    .stack > :global(.cover .kind) {
        display: none;
    }
    .stack > :global(.cover bdi) {
        max-height: 1.2em;
        font-size: 7px;
        white-space: nowrap;
    }
    .stack > :global(.cover .days) {
        gap: 1px;
    }
    .stack > :global(.cover .days i) {
        height: 4px;
        border-radius: 1px;
    }
    .stack > :global(.cover .bars),
    .stack > :global(.cover .list) {
        gap: 3px;
    }
    .stack > :global(.cover .bars i),
    .stack > :global(.cover .list i),
    .stack > :global(.cover .list i::before) {
        height: 4px;
    }
    .new-shelf {
        display: contents;
    }
    .check-row input {
        width: 18px;
        height: 18px;
        flex: none;
    }
    .toast {
        position: absolute;
        inset-inline: 12px;
        bottom: 16px;
        z-index: 31;
        margin-inline: auto;
        width: fit-content;
        max-width: calc(100% - 24px);
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 10px 16px;
        border-radius: 999px;
        background: #2a2640f7;
        border: 1px solid #4ade8073;
        color: #fff;
        font-size: 13px;
        font-weight: 500;
    }
</style>
