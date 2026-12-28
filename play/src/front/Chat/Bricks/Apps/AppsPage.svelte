<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { get } from "svelte/store";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import PageNote from "../../../external-modules/bots/components/page/PageNote.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { namesLine, parseMyUniverses, type MyApp, type MyUniverse } from "./Apps";
    import AddAppSheet from "./AddAppSheet.svelte";
    import { appIcon } from "./AppIcon";
    import AppChips from "./AppChips.svelte";
    import AppDirectoryPage from "./AppDirectoryPage.svelte";
    import AppListRow from "./AppListRow.svelte";
    import AppLogo from "./AppLogo.svelte";
    import AppPage from "./AppPage.svelte";
    import AppRow from "./AppRow.svelte";
    import AppSection from "./AppSection.svelte";
    import AppsShell from "./AppsShell.svelte";
    import AppTile from "./AppTile.svelte";
    import {
        appBrickStart,
        appKeyStart,
        appPageStart,
        takeAppBrickStart,
        takeAppKeyStart,
        takeAppPageStart,
        type AppBrickTarget,
    } from "./AppLink";
    import { appsSearchStart } from "./AppsSearch";
    import { loadMyApps, myAppsFailed, myAppsSettled, myAppsStore } from "./AppsStore";
    import { connectApp } from "./ConnectApp";
    import {
        dollars,
        isConnectedApp,
        listedTwinOf,
        matchesSearch,
        parseCatalog,
        parseInstant,
        toConnectAnother,
        type Connectable,
        type InstantApp,
    } from "./Connectable";
    import {
        badgeOf,
        chipsOf,
        formatCount,
        parseAsks,
        parseNameAsk,
        parseDirectoryGroups,
        readyAsks,
        searchWord,
        type Ask,
        type Chip,
        type DirectoryApp,
        type DirectoryGroups,
    } from "./Directory";
    import { createDirectoryFeed } from "./DirectoryFeed";
    import MissingAppPage from "./MissingAppPage.svelte";
    import TeamAppsPage from "./TeamAppsPage.svelte";
    import { IconPlanet, IconChevronRight, IconPlus, IconSearch, IconX } from "@wa-icons";

    /**
     * The Apps page (game #2001, and every App on the list): the Apps the person connected, each with the Bricks that use it, a
     * grid of the popular ones, and the whole list of Apps, searched and grouped on Orbit and read a page at a time. Under them
     * "Your universes", the universes where they manage bots. A tap on an App opens its page in place: the one of an App they
     * have, or the one that connects it.
     */
    export let onBack: () => void;

    $: text = $LL.chat.brick.apps;
    $: words = $LL.chat.brick.apps.directory;
    $: apps = $myAppsStore;
    let universes: MyUniverse[] = [];
    let openAppId: string | undefined;
    let openKey: string | undefined;
    let openRow: DirectoryApp | undefined;
    let openUniverseId: string | undefined;
    let missing = false;
    // "Add a custom App" is open over the page
    let addingOwn = false;
    $: openUniverse = universes.find((universe) => universe.id === openUniverseId);

    // The list: read a page at a time, narrowed on Orbit
    const feed = createDirectoryFeed((query) => botApiService.getAppDirectory(query));
    onDestroy(() => feed.destroy());
    let query = "";
    let group = "all";
    $: feed.setQuery(query);
    $: searching = searchWord(query) !== "";
    // A search looks through every App: the group chips are hidden while searching, so a chip picked before must not narrow it
    $: feed.setGroup(searching || group === "all" || group === "popular" ? undefined : group);

    let groups: DirectoryGroups | undefined;
    let groupsRead = 0;
    let asks: Ask[] = [];
    let asking = false;
    let askedName: string | undefined;
    let askFailed = false;

    // The Apps a super admin put on the list by hand, and Instant Apps: kept as they were
    let catalogue: Connectable[] | undefined;
    // Orbit's own list was asked for and answered (or failed): until then an App's page waits to say how Connect goes
    let catalogueSettled = false;
    // Orbit's own list is read again after a connect, and two reads can overlap: only the newest one's answer is kept
    let catalogueRead = 0;
    let instant: InstantApp[] = [];
    let instantFailed = false;
    let instantRead = 0;
    let instantPending = true;
    let connectingKey: string | undefined;
    let connectNote: "stopped" | "blocked" | "unchecked" | "failed" | undefined;
    /** The App the note is about, by name */
    let connectNoteApp = "";

    // A card in a chat that opens the Apps page with a word already in Search Apps ("calendar"): taken once
    $: if ($appsSearchStart !== undefined) {
        query = $appsSearchStart;
        appsSearchStart.set(undefined);
    }
    // "Connect Buffer" in the chat note that says an App they asked for is ready: that App's page opens, taken once
    $: if ($appKeyStart !== undefined) {
        openAppId = undefined;
        openRow = undefined;
        openKey = $appKeyStart;
        takeAppKeyStart();
    }
    // "Change the limit" in a Brick's note to the owner: that App's page opens, taken once
    $: if ($appPageStart !== undefined) {
        openKey = undefined;
        openAppId = $appPageStart;
        takeAppPageStart();
    }
    // "What {brick} may do with {app}" on a card: once the person's Apps are read, the App that Brick uses opens on its screen
    let startBrick: AppBrickTarget | undefined;
    let brickLookup: AppBrickTarget | undefined;

    async function openBrickTarget(wanted: AppBrickTarget) {
        brickLookup = wanted;
        // The list held may be from before an App was connected on another device: it is looked through only after a read
        // that started after the request
        await loadMyApps(true).catch((error) => console.error(error));
        // A newer card was tapped while this read was out: that one decides
        if (get(appBrickStart) !== wanted) return;
        const list = get(myAppsStore);
        brickLookup = undefined;
        // No list could be read: the request waits for the next one
        if (list === undefined) return;
        const found = list.find((one) =>
            one.bricks.some((brick) => brick.botId === wanted.botId && brick.serverId === wanted.serverId)
        );
        // The last read failed and the list held (from an earlier read) does not have the App: it may be there on Orbit. The
        // request stays, and the next read (another tap on a card, or the page opened again) looks again. Used up only by a
        // list that was read, or by an App the held list has.
        if (!found && get(myAppsFailed)) return;
        takeAppBrickStart();
        if (found) {
            openUniverseId = undefined;
            openKey = undefined;
            missing = false;
            startBrick = wanted;
            openAppId = found.id;
        }
    }

    function lookUpBrickTarget() {
        const wanted = get(appBrickStart);
        if (wanted !== undefined && wanted !== brickLookup)
            openBrickTarget(wanted).catch((error) => console.error(error));
    }

    onMount(() => {
        const stops = [appBrickStart.subscribe(lookUpBrickTarget), myAppsStore.subscribe(lookUpBrickTarget)];
        return () => stops.forEach((stop) => stop());
    });

    $: mine = apps ?? [];
    // Where each of the person's connections stands, for the badges on the list
    type Standing = "connected" | "reconnect" | "fix" | "off";
    const standingOf = (app: MyApp): Standing =>
        app.switchedOff ? "off" : app.reconnectRequired ? (app.kind === "direct" ? "fix" : "reconnect") : "connected";
    $: yours = mine.filter((app) => isConnectedApp(app));
    $: yoursOn = yours.filter((app) => !app.switchedOff);
    $: yoursOff = yours.filter((app) => app.switchedOff);
    $: standing = new Map(yours.map((app) => [app.id, standingOf(app)] as const));
    // Logos of the person's own Apps: Orbit sends each one with the App. The rows of the list that carry their connection fill in for an
    // Orbit that does not (GitHub's row carries it only through Orbit's own list, see connectionOfRow)
    $: logoOf = (() => {
        const map = new Map<string, string>();
        for (const row of [...$feed.apps, ...(groups?.popular ?? [])]) {
            const connectionId = connectionOfRow(row, catalogue);
            if (connectionId && row.logo) map.set(connectionId, row.logo);
        }
        for (const app of mine) if (app.logo) map.set(app.id, app.logo);
        return map;
    })();
    // An App the person asked for that is ready: its logo, when the part of the list already read has it
    $: logoByKey = new Map([...$feed.apps, ...(groups?.popular ?? [])].map((row) => [row.key, row.logo] as const));
    $: another = catalogue ? toConnectAnother(catalogue, mine) : [];
    $: shownAnother =
        group === "all" || searching ? another.filter((app) => matchesSearch(query, app.name, app.blurb)) : [];
    $: shownInstant =
        group === "all" || searching ? instant.filter((app) => matchesSearch(query, app.name, app.blurb)) : [];
    $: ready = readyAsks(asks).filter(
        (ask) => !yours.some((app) => app.name.trim().toLowerCase() === ask.name.trim().toLowerCase())
    );
    $: chips = chipsOf(groups);
    $: total = groups?.total ?? (!searching && group === "all" && $feed.settled ? $feed.total : undefined);
    $: popularRows = groups?.popular ?? [];
    $: groupName = groups?.groups.find((one) => one.key === group)?.name ?? "";
    $: groupTotal = groups?.groups.find((one) => one.key === group)?.count ?? $feed.total;
    $: anySetup = (group === "popular" ? popularRows : $feed.apps).some((one) => one.connect === "setup");
    $: nothingFound =
        searching &&
        $feed.settled &&
        !instantFailed &&
        !instantPending &&
        !$feed.loading &&
        !$feed.failed &&
        $feed.apps.length === 0 &&
        shownAnother.length === 0 &&
        shownInstant.length === 0;

    const keyOfConnectable = (app: Connectable) => `${app.kind}:${app.key}`;

    function chipName(chip: Chip): string {
        return chip.key === "all" ? words.chipAll() : chip.key === "popular" ? words.chipPopular() : chip.name ?? "";
    }

    function usedBy(names: string[]): string {
        return names.length === 0
            ? text.usedByNone()
            : text.usedBy({ names: namesLine(names, text.and(), (count) => text.more({ count })) });
    }

    /** What the row of one of the person's own Apps says under its name, and the badge at its end */
    function yourLine(app: MyApp): string {
        const stands = standingOf(app);
        const names = app.bricks.map((brick) => brick.botName);
        if (stands === "off") return words.switchedOffLine();
        if (stands === "fix") return words.keyStoppedLine();
        if (stands === "reconnect")
            return names.length > 0
                ? words.signInEndedLine({ names: namesLine(names, text.and(), (count) => text.more({ count })) })
                : words.signInEndedNoBrick();
        return [app.source === "link" ? text.addedByYou() : "", usedBy(names)].filter(Boolean).join(" · ");
    }

    function yourBadge(stands: Standing): { label: string; tone: "ok" | "warn" | "muted" } {
        if (stands === "off") return { label: words.badgeOff(), tone: "muted" };
        if (stands === "reconnect") return { label: words.badgeReconnect(), tone: "warn" };
        if (stands === "fix") return { label: words.badgeFix(), tone: "warn" };
        return { label: words.badgeConnected(), tone: "ok" };
    }

    /**
     * The badge at the end of a row of the list. The person's connection behind it and where their connections stand come in as arguments,
     * so a row learns a connection read after it (GitHub's, from Orbit's own list, can arrive after the list)
     */
    function rowBadge(
        app: DirectoryApp,
        connectionId: string | null,
        standings: ReadonlyMap<string, Standing>
    ): {
        label: string;
        tone: "plain" | "ok" | "key" | "none" | "muted" | "asked" | "warn";
    } {
        const stands = connectionId ? standings.get(connectionId) : undefined;
        if (stands && stands !== "connected") return yourBadge(stands);
        const badge = badgeOf(app, stands === "connected");
        switch (badge) {
            case "connected":
                return { label: words.badgeConnected(), tone: "ok" };
            case "signIn":
                return { label: words.badgeSignIn(), tone: "plain" };
            case "key":
                return { label: words.badgeKey(), tone: "key" };
            case "none":
                return { label: words.badgeNone(), tone: "none" };
            case "asked":
                return { label: words.badgeAsked(), tone: "asked" };
            default:
                return { label: words.badgeSetup(), tone: "muted" };
        }
    }

    /**
     * The person's connection behind a directory row: the one made from it, or else the one made through Orbit's own list when the App
     * connects that way (GitHub through Universe's own GitHub App), so a GitHub connected from "Connect an App" shows as theirs here too
     */
    function connectionOfRow(app: DirectoryApp, list: readonly Connectable[] | undefined): string | null {
        return app.connectionId ?? listedTwinOf(list, app.key)?.connectionId ?? null;
    }

    /** An App of the list: the page of an App they have, or the one that connects it */
    function openDirectoryApp(app: DirectoryApp) {
        const connectionId = connectionOfRow(app, catalogue);
        const stands = connectionId ? standing.get(connectionId) : undefined;
        if (connectionId && stands) {
            openAppId = connectionId;
            return;
        }
        openRow = app;
        openKey = app.key;
    }

    async function loadInstant() {
        const mineRead = ++instantRead;
        instantPending = true;
        try {
            // An answer that is not the list (or has a row that is not an App) is a failed read, never an empty list
            const list = parseInstant(await botApiService.getInstantApps());
            if (!list) throw new Error("The Instant Apps answer could not be read");
            if (mineRead !== instantRead) return;
            instant = list;
            instantFailed = false;
        } catch (error) {
            console.warn("Could not read the Instant Apps", error);
            if (mineRead === instantRead) instantFailed = true;
        } finally {
            if (mineRead === instantRead) instantPending = false;
        }
    }

    async function loadCatalogue() {
        const mineRead = ++catalogueRead;
        try {
            // An answer that is not the list is a failed read: a list read before is kept, never replaced by nothing
            const read = parseCatalog(await botApiService.getAppCatalog());
            if (!read) throw new Error("The Apps to connect could not be read");
            if (mineRead === catalogueRead) catalogue = read;
        } catch (error) {
            console.warn("Could not read the Apps to connect", error);
        } finally {
            // Only the newest read decides: an older one ending first never lets Connect go before the newest has answered
            if (mineRead === catalogueRead) catalogueSettled = true;
        }
    }

    async function loadGroups() {
        const mineRead = ++groupsRead;
        try {
            const read = parseDirectoryGroups(await botApiService.getAppDirectoryGroups());
            if (!read) throw new Error("The groups answer could not be read");
            if (mineRead === groupsRead) groups = read;
        } catch (error) {
            // The list still works without its chips and its Popular grid
            console.warn("Could not read the groups of Apps", error);
        }
    }

    async function loadAsks() {
        try {
            asks = parseAsks(await botApiService.getAppAsks()) ?? [];
        } catch (error) {
            console.warn("Could not read the Apps you asked for", error);
        }
    }

    /** The line under an App to connect: what it is for, who makes it and, when a use costs, from how much */
    function connectHint(app: Connectable): string | undefined {
        const price = app.paidFromMicros === undefined ? "" : words.paidFrom({ price: dollars(app.paidFromMicros) });
        return [app.blurb, app.company ?? "", price].filter(Boolean).join(" · ") || undefined;
    }

    async function connect(app: Connectable) {
        if (connectingKey) return;
        connectingKey = keyOfConnectable(app);
        connectNote = undefined;
        try {
            const result = await connectApp(app);
            if (result.status !== "connected") {
                connectNoteApp = app.name;
                connectNote = result.status;
                return;
            }
            await loadMyApps(true);
            // The list's GitHub row learns a GitHub connected here, through Universe's own GitHub App
            loadCatalogue().catch((error) => console.error(error));
            openAppId = result.appId;
        } finally {
            // eslint-disable-next-line require-atomic-updates
            connectingKey = undefined;
        }
    }

    function load() {
        loadGroups().catch((error) => console.error(error));
        loadAsks().catch((error) => console.error(error));
        loadCatalogue().catch((error) => console.error(error));
        loadInstant().catch((error) => console.error(error));
        loadMyApps().catch((error) => console.error(error));
        // "Your universes" shows only when Orbit says the person manages bots somewhere; a failed read just hides it
        botApiService
            .getMyAppUniverses()
            .then((answer) => {
                universes = parseMyUniverses(answer) ?? [];
            })
            .catch((error) => console.warn("Could not read your universes", error));
    }

    /** "Ask for “acme crm”": the name goes to Orbit, which counts it. One ask at a time, and only for the word shown. */
    async function askForName(name: string) {
        if (asking) return;
        asking = true;
        askFailed = false;
        try {
            const answer = parseNameAsk(await botApiService.askForAppName(name));
            if (!answer.asked) {
                // It is on the list already: its page opens instead of a second way to ask, unless the person has moved on to
                // another word (or another page) while Orbit was answering
                if (searchWord(query) === name && !openAppId && !openKey && !missing) {
                    openRow = undefined;
                    openKey = answer.key;
                }
                return;
            }
            askedName = name;
        } catch (error) {
            console.warn("Could not ask for an App", error);
            askFailed = true;
        } finally {
            // eslint-disable-next-line require-atomic-updates
            asking = false;
        }
    }

    function clearSearch() {
        query = "";
        askedName = undefined;
        askFailed = false;
    }

    // A new word is a new question: what was said about the last one goes
    $: if (searchWord(query) !== askedName) askFailed = false;

    /** A custom App was added and the person chose Done: its page opens, to choose which Bricks use it */
    function ownAppAdded(appId: string) {
        addingOwn = false;
        missing = false;
        openAppId = appId;
        loadMyApps(true).catch((error) => console.error(error));
    }

    /** An App was connected: everything that shows the person's Apps reads again */
    function refreshConnections() {
        loadMyApps(true).catch((error) => console.error(error));
        loadAsks().catch((error) => console.error(error));
        // The rows of the list and of Popular were read before it was connected: they learn its connection now, so going back to
        // the list shows it as theirs and a tap opens its own page, never "Sign in" again
        feed.retry();
        loadGroups().catch((error) => console.error(error));
        // Orbit's own list carries the person's GitHub connection made through Universe's own GitHub App: the GitHub row learns it too
        loadCatalogue().catch((error) => console.error(error));
    }

    function connectedHere(appId: string) {
        openKey = undefined;
        openRow = undefined;
        openAppId = appId;
        refreshConnections();
    }

    // Reads the next page when the end of the list comes into view
    function whenSeen(node: HTMLElement) {
        if (typeof IntersectionObserver === "undefined") return {};
        const watcher = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) feed.more();
            },
            { rootMargin: "240px" }
        );
        watcher.observe(node);
        return { destroy: () => watcher.disconnect() };
    }

    // Read again each time the page opens: an App connected on another device shows
    onMount(load);
</script>

{#if openAppId}
    <!-- A new App is a new page: it reads that App and takes its Brick screen request -->
    {#key openAppId}
        <AppPage
            appId={openAppId}
            logo={logoOf.get(openAppId) ?? null}
            {startBrick}
            onStartBrickTaken={() => (startBrick = undefined)}
            onBack={() => (openAppId = undefined)}
        />
    {/key}
{:else if openKey}
    {#key openKey}
        <AppDirectoryPage
            appKey={openKey}
            row={openRow}
            connectAs={listedTwinOf(catalogue, openKey)}
            connectReady={catalogueSettled}
            listRead={catalogue !== undefined}
            onReadListAgain={loadCatalogue}
            groups={groups?.groups ?? []}
            onBack={() => {
                openKey = undefined;
                openRow = undefined;
                loadAsks().catch((error) => console.error(error));
                feed.retry();
            }}
            onConnected={connectedHere}
            onConnectedQuietly={refreshConnections}
        />
    {/key}
{:else if missing}
    <MissingAppPage
        onBack={() => (missing = false)}
        onAddCustom={() => (addingOwn = true)}
        onOpenApp={(key) => {
            missing = false;
            openRow = undefined;
            openKey = key;
        }}
    />
{:else if openUniverse}
    <TeamAppsPage universe={openUniverse} onBack={() => (openUniverseId = undefined)} />
{:else}
    <AppsShell title={text.title()} backLabel={text.backToBricks()} {onBack} testId="appsPage">
        <div class="ap-wrap">
            <p class="ap-lead">{text.lead()}</p>
            <div class="ap-top">
                <label class="ap-search" data-testid="appsSearch">
                    <IconSearch font-size="18" />
                    <input
                        type="search"
                        bind:value={query}
                        placeholder={total !== undefined
                            ? words.searchCount({ count: formatCount(total, $locale) })
                            : words.search()}
                        aria-label={words.search()}
                        data-testid="appsSearchInput"
                    />
                    {#if query !== ""}
                        <button
                            type="button"
                            class="ap-clear"
                            aria-label={words.clearSearch()}
                            data-testid="appsSearchClear"
                            on:click={clearSearch}><IconX font-size="16" /></button
                        >
                    {/if}
                </label>
                <button type="button" class="ap-own" data-testid="appsAddOwnTop" on:click={() => (addingOwn = true)}>
                    <span class="ap-own-ico"><IconPlus font-size="18" /></span>
                    <span class="ap-own-tx">
                        <span class="ap-own-t">{words.addCustomRow()}</span>
                        <span class="ap-own-m">{words.addCustomRowHint()}</span>
                    </span>
                    <span class="ap-own-chev"><IconChevronRight font-size="18" /></span>
                </button>
            </div>
            {#if !searching && chips.length > 2}
                <AppChips
                    {chips}
                    selected={group}
                    label={words.groups()}
                    nameOf={chipName}
                    onPick={(key) => (group = key)}
                />
            {/if}
            {#if $myAppsFailed && apps !== undefined}
                <p class="ap-bad" data-testid="appsStale">{text.loadFailed()}</p>
            {/if}

            {#if !searching && group === "all"}
                {#if apps === undefined}
                    {#if $myAppsSettled}
                        <p class="ap-bad" data-testid="appsLoadFailed">{text.loadFailed()}</p>
                        <div class="ap-try">
                            <PageButton tall testId="appsTryAgain" on:click={load}>{text.tryAgain()}</PageButton>
                        </div>
                    {/if}
                {/if}
                {#each ready as ask (ask.key)}
                    <div class="ap-ready" data-testid="appsReady">
                        <AppLogo name={ask.name} logo={logoByKey.get(ask.key) ?? null} size={38} />
                        <span class="ap-ready-tx">
                            <span class="ap-ready-t">{words.readyTitle({ app: ask.name })}</span>
                            <span class="ap-ready-m">{words.readyLine()}</span>
                        </span>
                        <PageButton
                            testId="appsReadyConnect"
                            on:click={() => {
                                openRow = undefined;
                                openKey = ask.key;
                            }}>{text.connect()}</PageButton
                        >
                    </div>
                {/each}
                {#if yoursOn.length > 0}
                    <AppSection title={words.yourApps({ count: yoursOn.length })} testId="appsConnected" />
                    {#each yoursOn as app (app.id)}
                        <AppListRow
                            name={app.name}
                            logo={logoOf.get(app.id) ?? null}
                            hint={yourLine(app)}
                            warn={standingOf(app) !== "connected"}
                            badge={yourBadge(standingOf(app))}
                            testId="appsRow"
                            onTap={() => (openAppId = app.id)}
                        />
                    {/each}
                {/if}
                {#if yoursOff.length > 0}
                    <AppSection title={words.switchedOff()} testId="appsSwitchedOff" />
                    {#each yoursOff as app (app.id)}
                        <AppListRow
                            name={app.name}
                            logo={logoOf.get(app.id) ?? null}
                            hint={yourLine(app)}
                            badge={yourBadge("off")}
                            testId="appsRow"
                            onTap={() => (openAppId = app.id)}
                        />
                    {/each}
                {/if}
                {#if popularRows.length > 0}
                    <div class="ap-sec">
                        <AppSection title={words.popular()} testId="appsPopular" />
                        <button
                            type="button"
                            class="ap-link"
                            data-testid="appsPopularAll"
                            on:click={() => (group = "popular")}>{words.seeAll()}</button
                        >
                    </div>
                    <div class="ap-grid" data-testid="appsPopularGrid">
                        {#each popularRows.slice(0, 8) as app (app.key)}
                            <AppTile name={app.name} logo={app.logo} onTap={() => openDirectoryApp(app)} />
                        {/each}
                    </div>
                {/if}
            {/if}

            {#if searching}
                {#if (instantPending || $feed.loading) && $feed.apps.length === 0}
                    <PageNote>{text.loading()}</PageNote>
                {:else if !$feed.failed && !instantFailed}
                    <AppSection
                        title={words.found({ count: $feed.total + shownInstant.length + shownAnother.length })}
                        testId="appsFound"
                    />
                {/if}
            {:else if group === "all"}
                {#if shownInstant.length > 0}
                    <AppSection title={text.readyToUse()} testId="appsInstant" />
                {/if}
            {/if}

            {#each shownInstant as app (app.key)}
                <AppRow
                    title={app.name}
                    hint={app.blurb || undefined}
                    icon={appIcon(app.name)}
                    testId="appsInstantRow"
                />
            {/each}
            {#if shownAnother.length > 0 && !searching}
                <AppSection
                    title={yours.length > 0 ? text.connectAnother() : text.connectAnApp()}
                    testId="appsAnother"
                />
            {/if}
            {#each shownAnother as app (keyOfConnectable(app))}
                <AppRow title={app.name} hint={connectHint(app)} icon={appIcon(app.name)} testId="appsConnectRow">
                    <PageButton
                        disabled={connectingKey !== undefined}
                        testId="appsConnect"
                        on:click={() => void connect(app)}
                        >{connectingKey === keyOfConnectable(app) ? text.connecting() : text.connect()}</PageButton
                    >
                </AppRow>
            {/each}
            {#if connectNote}
                <p class="ap-bad" data-testid="appsConnectNote">
                    {connectNote === "blocked"
                        ? text.connectBlocked()
                        : connectNote === "unchecked"
                        ? text.connectUnchecked()
                        : connectNote === "failed"
                        ? words.connectFailed({ app: connectNoteApp })
                        : text.connectStopped()}
                </p>
            {/if}
            {#if searching && instantFailed}
                <p class="ap-bad" data-testid="appsInstantFailed">{text.instantListFailed()}</p>
                <div class="ap-try">
                    <PageButton tall testId="appsInstantTryAgain" on:click={() => void loadInstant()}
                        >{text.tryAgain()}</PageButton
                    >
                </div>
            {/if}

            <!-- The list reads more as it scrolls, so nothing sits under it: what used to be under it comes first -->
            {#if universes.length > 0 && !searching && group === "all"}
                <AppSection title={text.yourUniverses()} testId="appsUniverses" />
                {#each universes as universe (universe.id)}
                    <AppRow
                        title={universe.name}
                        icon={IconPlanet}
                        hint={universe.apps > 0 ? text.universeApps({ count: universe.apps }) : text.universeNoApps()}
                        testId="appsUniverseRow"
                        onTap={() => (openUniverseId = universe.id)}
                    />
                {/each}
            {/if}
            {#if !searching}
                <div class="ap-foot">
                    <AppRow
                        title={words.dontSee()}
                        hint={words.dontSeeHint()}
                        icon={IconPlus}
                        testId="appsDontSee"
                        onTap={() => (missing = true)}
                    />
                </div>
            {/if}

            {#if group === "popular" && !searching}
                <AppSection title={words.popular()} testId="appsListTitle" />
                {#if anySetup}
                    <p class="ap-note" data-testid="appsSetupNote"><span>{words.setupNote()}</span></p>
                {/if}
                {#each popularRows as app (app.key)}
                    <AppListRow
                        name={app.name}
                        logo={app.logo}
                        hint={app.blurb || undefined}
                        badge={rowBadge(app, connectionOfRow(app, catalogue), standing)}
                        testId="appsListRow"
                        onTap={() => openDirectoryApp(app)}
                    />
                {/each}
            {:else}
                {#if $feed.failed}
                    <div class="ap-card warn" data-testid="appsListFailed">
                        <b>{words.listFailedTitle()}</b>
                        <span>{words.listFailedLine()}</span>
                        <div>
                            <PageButton tall testId="appsListTryAgain" on:click={() => feed.retry()}
                                >{text.tryAgain()}</PageButton
                            >
                        </div>
                    </div>
                {:else if !searching}
                    <AppSection
                        title={group === "all"
                            ? words.allApps({ count: formatCount($feed.total, $locale) })
                            : words.groupApps({ group: groupName, count: formatCount(groupTotal, $locale) })}
                        testId="appsListTitle"
                    />
                {/if}
                <!-- Over the rows it explains, even those kept from before a read that failed -->
                {#if anySetup}
                    <p class="ap-note" data-testid="appsSetupNote"><span>{words.setupNote()}</span></p>
                {/if}
                {#each $feed.apps as app (app.key)}
                    <AppListRow
                        name={app.name}
                        logo={app.logo}
                        hint={app.blurb || undefined}
                        badge={rowBadge(app, connectionOfRow(app, catalogue), standing)}
                        testId="appsListRow"
                        onTap={() => openDirectoryApp(app)}
                    />
                {/each}
                {#if $feed.loading && !$feed.failed}
                    <div class="ap-skel" data-testid="appsListLoading" aria-busy="true">
                        <span class="sr">{words.loadingList()}</span>
                        <div class="skel" />
                        <div class="skel" />
                        <div class="skel" />
                    </div>
                {/if}
                {#if $feed.nextCursor && !$feed.failed}
                    <div class="ap-more" use:whenSeen>
                        <PageButton tall disabled={$feed.loadingMore} testId="appsShowMore" on:click={() => feed.more()}
                            >{$feed.loadingMore ? words.showingMore() : words.showMore()}</PageButton
                        >
                    </div>
                {/if}
                {#if $feed.failedMore}
                    <p class="ap-bad" data-testid="appsMoreFailed">{words.moreFailed()}</p>
                {/if}
            {/if}

            {#if nothingFound}
                <p class="ap-none" data-testid="appsNoMatch">{words.noAppCalled({ query: searchWord(query) })}</p>
                {#if askedName === searchWord(query)}
                    <p class="ap-ok" data-testid="appsAsked">{words.askSent({ query: searchWord(query) })}</p>
                {:else}
                    <AppRow
                        title={words.askFor({ query: searchWord(query) })}
                        hint={words.askForHint()}
                        icon={IconPlus}
                        testId="appsAskFor"
                        onTap={() => void askForName(searchWord(query))}
                    />
                    {#if askFailed}<p class="ap-bad" data-testid="appsAskFailed">{words.askFailed()}</p>{/if}
                {/if}
                <AppRow
                    title={words.addCustomRow()}
                    hint={words.addCustomRowHint()}
                    icon={IconPlus}
                    testId="appsAddOwn"
                    onTap={() => (addingOwn = true)}
                />
            {:else if searching}
                <div class="ap-foot">
                    <AppRow
                        title={words.dontSee()}
                        hint={words.dontSeeHint()}
                        icon={IconPlus}
                        testId="appsDontSee"
                        onTap={() => (missing = true)}
                    />
                </div>
            {/if}
        </div>
    </AppsShell>
{/if}

{#if addingOwn}
    <AddAppSheet
        onClose={() => {
            addingOwn = false;
            loadMyApps(true).catch((error) => console.error(error));
        }}
        onDone={ownAppAdded}
        onOpenListed={(listed) => {
            addingOwn = false;
            missing = false;
            openRow = undefined;
            openKey = listed.key;
        }}
    />
{/if}

<style>
    .ap-wrap {
        display: flex;
        flex-direction: column;
        gap: 6px;
        container-type: inline-size;
    }
    .ap-lead {
        margin: 0 4px 6px;
        font-size: 14px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.78);
    }
    .ap-bad {
        margin: 0;
        padding: 0 4px;
        font-size: 13px;
        color: #ff8a7a;
    }
    .ap-ok {
        margin: 0;
        padding: 6px 8px;
        font-size: 14px;
        color: #7ee2a8;
    }
    .ap-try {
        padding: 0 4px;
    }
    .ap-none {
        margin: 0;
        padding: 6px 8px;
        font-size: 14px;
        color: rgba(244, 242, 250, 0.78);
    }
    .ap-note {
        display: flex;
        gap: 8px;
        margin: 8px 6px 0;
        font-size: 12.5px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.6);
    }
    .ap-foot {
        margin-top: 6px;
        padding-top: 6px;
        border-top: 1px solid #24212d;
    }
    .ap-sec {
        position: relative;
    }
    .ap-link {
        position: absolute;
        inset-inline-end: 8px;
        top: 50%;
        transform: translateY(-50%);
        margin: 0;
        padding: 4px;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 13px;
        color: #b9a6ff;
        cursor: pointer;
    }
    .ap-grid {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 8px;
        margin: 0 2px;
    }
    @container (min-width: 640px) {
        .ap-grid {
            grid-template-columns: repeat(8, 1fr);
        }
    }
    .ap-ready {
        display: flex;
        align-items: center;
        gap: 12px;
        margin: 2px 2px 4px;
        padding: 10px 10px 10px 12px;
        border-radius: 14px;
        background: #1a2a22;
    }
    .ap-ready-tx {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
    }
    .ap-ready-t {
        font-size: 14.5px;
        font-weight: 600;
    }
    .ap-ready-m {
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.7);
    }
    .ap-card {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin: 6px 2px;
        padding: 12px 14px;
        border-radius: 14px;
        background: #1c1925;
        font-size: 13.5px;
        line-height: 1.45;
        color: rgba(244, 242, 250, 0.8);
    }
    .ap-card.warn {
        background: #2b2416;
    }
    .ap-card.warn b {
        font-size: 14px;
        color: #f0c97a;
    }
    .ap-skel .skel {
        height: 56px;
        margin: 6px 2px;
        border-radius: 12px;
        background: linear-gradient(90deg, #1b1824, #221f2c, #1b1824);
        background-size: 200% 100%;
        animation: ap-shimmer 1.4s ease-in-out infinite;
    }
    @keyframes ap-shimmer {
        from {
            background-position: 100% 0;
        }
        to {
            background-position: -100% 0;
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .ap-skel .skel {
            animation: none;
        }
    }
    .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
    }
    .ap-more {
        padding: 4px;
    }
    /* Search, and the way to add a custom App: under it on a phone, beside it where there is room */
    .ap-top {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-bottom: 6px;
    }
    .ap-own {
        display: flex;
        align-items: center;
        gap: 12px;
        min-height: 56px;
        margin: 0 2px;
        padding: 8px 12px;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.04);
        font: inherit;
        color: #fff;
        text-align: start;
        cursor: pointer;
    }
    .ap-own:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    @media (hover: hover) {
        .ap-own:hover {
            background: rgba(255, 255, 255, 0.08);
        }
    }
    .ap-own-ico {
        display: grid;
        place-items: center;
        flex: none;
        width: 32px;
        height: 32px;
        border-radius: 999px;
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .ap-own-tx {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
    }
    .ap-own-t {
        font-size: 14.5px;
        font-weight: 700;
    }
    .ap-own-m {
        font-size: 13px;
        color: rgba(244, 242, 250, 0.64);
    }
    .ap-own-chev {
        display: grid;
        flex: none;
        color: rgba(244, 242, 250, 0.56);
    }
    :global([dir="rtl"]) .ap-own-chev {
        transform: scaleX(-1);
    }
    .ap-search {
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 44px;
        margin: 0 2px;
        padding: 0 12px;
        border-radius: 12px;
        background: #0a0814;
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.25);
        color: rgba(244, 242, 250, 0.64);
    }
    .ap-search:focus-within {
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.7);
    }
    .ap-search input {
        flex: 1;
        min-width: 0;
        height: 42px;
        margin: 0;
        padding: 0;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 15px;
        color: #fff;
        outline: none;
        box-shadow: none;
    }
    .ap-search input::-webkit-search-cancel-button {
        display: none;
    }
    .ap-clear {
        display: grid;
        place-items: center;
        width: 32px;
        height: 32px;
        margin: 0;
        padding: 0;
        border: 0;
        border-radius: 999px;
        background: transparent;
        color: inherit;
        cursor: pointer;
    }
</style>
