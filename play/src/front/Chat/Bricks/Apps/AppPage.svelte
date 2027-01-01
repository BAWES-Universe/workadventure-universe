<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import ConfirmSheet from "../../../external-modules/bots/components/page/ConfirmSheet.svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import PageNote from "../../../external-modules/bots/components/page/PageNote.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { loadMyBricks, myBricksStore } from "../MyBricksStore";
    import BrickPicture from "../BrickPicture.svelte";
    import {
        dayOf,
        namesLine,
        parseMyAppPage,
        parsePageUses,
        THINGS,
        type Lend,
        type MyApp,
        type MyAppPage,
        type PageUse,
        type Thing,
    } from "./Apps";
    import AppBrickCard from "./AppBrickCard.svelte";
    import AppBrickScreen from "./AppBrickScreen.svelte";
    import AppLogo from "./AppLogo.svelte";
    import AppSheet from "./AppSheet.svelte";
    import type { GitHubWhere } from "./GitHub";
    import GitHubKeySheet from "./GitHubKeySheet.svelte";
    import GitHubWaitingSheet from "./GitHubWaitingSheet.svelte";
    import AppRow from "./AppRow.svelte";
    import AppSection from "./AppSection.svelte";
    import AppsShell from "./AppsShell.svelte";
    import { loadMyApps } from "./AppsStore";
    import { keySaves, replaceKey } from "./KeyForm";
    import { mayLine, thingLabel } from "./AppWords";
    import LendSheet from "./LendSheet.svelte";
    import ShareBlock from "./ShareBlock.svelte";
    import { reconnectApp } from "./Reconnect";
    import { checkApp } from "./CheckApp";
    import { appPayer } from "./AppPayer";
    import { takeAppPageBrick } from "./AppLink";
    import {
        chosenWay,
        doesLine,
        parseRouteChoices,
        sinceLine,
        wayName,
        waysInto,
        type RouteChoice,
        type RouteChoices,
    } from "./AppRoute";
    import {
        IconAlertTriangle,
        IconBrandGithub,
        IconBuilding,
        IconFileText,
        IconKey,
        IconLock,
        IconPlanet,
        IconPlus,
        IconUser,
        IconUsers,
        IconX,
    } from "@wa-icons";

    /**
     * One of the person's own apps (game #2001): who it is connected as, the Bricks that can use it (Remove, or Let it use),
     * and, for an app added with a link and a key, "Lent to": the universes where bots may use it, with what they may do and how
     * many uses a day, and a way to lend it to another. An app signed in as the person says "Only for you" and has no
     * "Lent to" at all: nothing in it is safe to hand to other people. Disconnect stops every Brick and bot at once.
     * An app with the person's own key also lists their pages that take payments through it, each with its own Stop, so one
     * page can stop without disconnecting the app from everything else (game #2330).
     * GitHub (game #2041) also says where it works: the account and organizations it was added to, the ones waiting for an
     * owner's OK, and the person's own key as the way round a wait.
     */
    export let appId: string;
    export let onBack: () => void;
    /** A card's link asked for one Brick's screen on this App: it opens once the page is read (game "Ask, Do, Ignore"). */
    export let startBrick: { botId: string; serverId: string } | undefined = undefined;
    export let onStartBrickTaken: () => void = () => undefined;
    /** Its logo, when the list the person came from knew it (Orbit's picture path) */
    export let logo: string | null = null;

    $: text = $LL.chat.brick.apps;
    let page: MyAppPage | undefined;
    let loadFailed = false;
    let busy = false;
    // The person went back: a change still on its way can only speak over another screen
    let left = false;
    // The sheet that is open over the page: lending, changing a lend, taking one back, disconnecting
    let sheet:
        | { kind: "lend" }
        | { kind: "change"; lend: Lend }
        | { kind: "takeBack"; lend: Lend }
        | { kind: "disconnect" }
        | { kind: "addBrick" }
        | { kind: "gitHubWaiting"; account: string }
        | { kind: "gitHubKey" }
        | undefined;
    let signingIn = false;
    // A Brick of the person's whose way of using this app is open (right away, asks first or off), over the page
    let brickScreen: { botId: string; botName: string; serverId: string } | undefined;

    $: app = page?.app;
    // The Brick whose Ask, Do or Ignore is shown under the list: the one the person tapped, else the first that uses the App
    let pickedBrickId: string | undefined = takeAppPageBrick();
    $: shownBrick = app ? app.bricks.find((one) => one.botId === pickedBrickId) ?? app.bricks[0] : undefined;
    // Two ways into this App on the shown Brick (own sign-in and quick connect): which one it uses is picked here
    let routes: RouteChoices | undefined;
    let routesOf: string | undefined;
    let picking = false;
    $: if (shownBrick && shownBrick.botId !== routesOf) void readRoutes(shownBrick.botId);
    $: ways = shownBrick && routesOf === shownBrick.botId ? waysInto(routes, shownBrick.serverId) : [];
    $: chosen = chosenWay(ways);
    // What the Brick may do is set on the way in use
    $: cardServerId = chosen?.serverId ?? shownBrick?.serverId;

    async function readRoutes(botId: string) {
        routesOf = botId;
        routes = undefined;
        try {
            const read = parseRouteChoices(await botApiService.getAppRoutes(botId));
            if (routesOf === botId) routes = read;
        } catch (error) {
            // Without it the page is as before: one App, one sign-in
            console.warn("Could not read the ways into the App", error);
        }
    }

    async function pickRoute(way: RouteChoice) {
        const botId = shownBrick?.botId;
        if (!botId || !routes || picking || (way.picked && way.selected)) return;
        picking = true;
        try {
            await botApiService.pickAppRoute(botId, way.serverId, routes.revision);
        } catch (error) {
            console.warn("Could not keep which way into an App", error);
            warningMessageStore.addWarningMessage($LL.chat.brick.appRoute.failed());
        }
        await readRoutes(botId);
        // eslint-disable-next-line require-atomic-updates
        picking = false;
    }
    $: if (startBrick && app) {
        const wanted = startBrick;
        const brick = app.bricks.find((one) => one.botId === wanted.botId && one.serverId === wanted.serverId);
        onStartBrickTaken();
        if (brick) brickScreen = { botId: brick.botId, botName: brick.botName, serverId: brick.serverId };
    }
    // The pictures of the person's Bricks: a Brick not in the list yet has an empty place, so nothing jumps when it comes
    $: looks = new Map(($myBricksStore ?? []).map((card) => [card.id, card.characterTextureId]));
    $: github = page?.github;
    $: gitText = $LL.chat.brick.apps.github;
    // GitHub's own page was opened to add a place: read again when the person comes back to this one
    let readOnReturn = false;

    // Each reading of the page is numbered: only the latest one is shown, so a slow older answer (one started on coming back
    // from GitHub, say) never lands over what a newer one already showed
    let reading = 0;
    let latestRead: Promise<void> = Promise.resolve();

    function load(): Promise<void> {
        latestRead = readPage();
        return latestRead;
    }

    /** The newest reading has answered: one that a later reading replaced shows nothing of its own */
    async function readSettled(): Promise<void> {
        const waited = latestRead;
        await waited;
        if (waited !== latestRead) await readSettled();
    }

    async function readPage() {
        const mine = ++reading;
        try {
            const parsed = parseMyAppPage(await botApiService.getMyApp(appId));
            if (mine !== reading) return;
            if (parsed) page = parsed;
            loadFailed = !parsed;
            // Until the pages are read again, the list from before is not shown as current
            if (!parsed) pageUsesFailed = true;
            if (parsed?.app.kind === "direct") await loadPages(mine);
        } catch (error) {
            if (mine !== reading) return;
            console.warn("Could not read the app", error);
            loadFailed = true;
            pageUsesFailed = true;
        }
    }

    /** The person's pages that take payments through this app. A failed read says so: it never reads as "no pages". */
    let pageUses: PageUse[] | undefined;
    let pageUsesFailed = false;
    async function loadPages(mine: number) {
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        try {
            const parsed = parsePageUses(await botApiService.getAppPages(appId, start.toISOString()), appId);
            if (mine !== reading) return;
            if (parsed) pageUses = parsed;
            pageUsesFailed = !parsed;
        } catch (error) {
            if (mine !== reading) return;
            console.warn("Could not read the pages that use this app", error);
            pageUsesFailed = true;
        }
    }
    // A key was saved (a replacement, from the form this page opened): the end and the mode shown under the name are read again
    let savesSeen = $keySaves;
    $: if ($keySaves !== savesSeen) {
        savesSeen = $keySaves;
        readAfterNewKey();
    }

    // Kept above the lines worked out from the list: Svelte does not run an earlier one again for what this clears
    function readAfterNewKey() {
        // What the list said about each page was about the old key
        pageUses = undefined;
        pageUsesFailed = false;
        load().catch((error) => console.error(error));
    }

    $: activePages = (pageUses ?? []).filter((one) => one.active);
    // Until the pages are read, or when the latest reading failed, the app's own count says how many are live and no old
    // titles are named
    $: listRead = !!pageUses && !pageUsesFailed && !loadFailed;
    $: listed = listRead ? activePages : [];
    $: livePages = listRead ? activePages.length : app?.pages ?? 0;
    // Pages seen on this key, stopped ones included: a checkout they opened can still finish after the last Stop
    $: hadPages = app?.kind === "direct" && (livePages > 0 || (pageUses?.length ?? 0) > 0);

    /**
     * Stop one page. The list is read again whether or not the answer came: a Stop that reached Orbit is shown as stopped,
     * and only a page still taking payments is reported as not stopped.
     */
    async function stopPage(jobId: string) {
        if (busy) return;
        busy = true;
        const stopping = {
            page: pageUses?.find((one) => one.id === jobId)?.title ?? "",
            app: page?.app.name ?? "",
        };
        try {
            let failed = false;
            try {
                await botApiService.stopAppPage(jobId);
                const wasLive = pageUses?.some((one) => one.id === jobId && one.active);
                pageUses = pageUses?.map((one) => (one.id === jobId ? { ...one, active: false } : one));
                // The app's own count drops with it, so a reading that fails next never counts the page just stopped
                if (wasLive && page?.app.pages) page = { ...page, app: { ...page.app, pages: page.app.pages - 1 } };
            } catch (error) {
                console.warn("Could not stop the page", error);
                failed = true;
            }
            await Promise.all([load(), loadMyApps(true)]).catch((error: unknown) =>
                console.warn("Could not read the page again after a change", error)
            );
            await readSettled();
            if (!failed) {
                const gone = !!pageUses && !pageUses.some((one) => one.id === jobId);
                if (!loadFailed && !pageUsesFailed && gone) await warnMoved(jobId, stopping.page);
                return;
            }
            // With no fresh list nobody can say either way. A page gone from a fresh one may have been moved to another app,
            // where it still takes payments
            const row = pageUses?.find((one) => one.id === jobId);
            // Left this screen meanwhile: the warning lands over another one, so it names the page and where to look
            if (left) {
                if (loadFailed || pageUsesFailed || row?.active)
                    warningMessageStore.addWarningMessage(text.pages.stopUnconfirmedLeft(stopping));
                else if (!row) warningMessageStore.addWarningMessage(text.pages.stopGoneLeft({ page: stopping.page }));
            } else if (loadFailed || pageUsesFailed)
                warningMessageStore.addWarningMessage(text.pages.stopUnconfirmed());
            else if (!row) warningMessageStore.addWarningMessage(text.pages.stopGone());
            else if (row.active) warningMessageStore.addWarningMessage(text.workFailed());
        } finally {
            // eslint-disable-next-line require-atomic-updates
            busy = false;
        }
    }

    /**
     * A Stop went through and the page is on this app's list no more: it moved to another app, before the Stop or after
     * it, where a Brick may have set it up again. Only a reading of every app says whether it is still stopped.
     */
    async function warnMoved(jobId: string, title: string) {
        let now: PageUse | undefined;
        try {
            now = parsePageUses(await botApiService.getAppPages())?.find((one) => one.id === jobId);
        } catch (error) {
            console.warn("Could not read the pages on every app", error);
        }
        if (now && !now.active) warningMessageStore.addWarningMessage(text.pages.stoppedElsewhere({ page: title }));
        else if (left) warningMessageStore.addWarningMessage(text.pages.stopGoneLeft({ page: title }));
        else warningMessageStore.addWarningMessage(text.pages.stopGone());
    }

    function pageLine(one: PageUse): string {
        const amount = `${one.amount} ${one.currency}`;
        // Keep the figure and its currency together, apart from a neighbouring payment count in Arabic.
        const price = $locale === "ar-SA" ? `\u2066${amount}\u2069` : amount;
        const opens = one.active && one.takesPayments;
        return [
            opens
                ? text.pages.opens({ app: app?.name ?? "", amount: price })
                : one.active
                ? text.pages.notTaking()
                : text.pages.stopped(),
            // The sentence about a checkout names the price; a page that opens none still shows it
            opens ? "" : price,
            one.active && one.takesPayments && one.waitsForPublish ? text.pages.waitsForPublish() : "",
            one.paidToday ? text.pages.paidToday({ count: one.paidToday }) : "",
            one.testPaidToday ? text.pages.testToday({ count: one.testPaidToday }) : "",
        ]
            .filter(Boolean)
            .join(" · ");
    }

    /** "2:14 PM" for today, with the day in front of it for an earlier one */
    function timeOf(at: string | null): string {
        const date = at ? new Date(at) : new Date();
        const time = date.toLocaleTimeString($locale, { hour: "numeric", minute: "2-digit" });
        return date.toDateString() === new Date().toDateString() ? time : `${dayOf(at, $locale)}, ${time}`;
    }

    /**
     * What disconnecting does, in the confirmation: who loses the app, and what happens to the pages. A checkout already
     * opened and the key itself outlast the last Stop.
     */
    function disconnectLines(
        of: MyApp,
        live: PageUse[],
        count: number,
        hadPages: boolean,
        unread: boolean
    ): { text: string; bold: string[] }[] {
        const names = losers(of);
        const who =
            names.length > 0
                ? text.directory.disconnectWho({
                      names: namesLine(names, text.and(), (count) => text.more({ count })),
                      app: of.name,
                  })
                : undefined;
        const after = [
            ...(hadPages ? [{ text: text.pages.disconnectOpen({ app: of.name }), bold: [] }] : []),
            // With no page known and the list unread, an open checkout is neither claimed nor ruled out
            ...(of.kind === "direct" && unread && !hadPages
                ? [{ text: text.pages.disconnectOpenMaybe({ app: of.name }), bold: [] }]
                : []),
            // The key itself outlasts Disconnect, pages or none. One the app already refused is not said to work
            ...(of.kind === "direct"
                ? [
                      {
                          text: of.reconnectRequired
                              ? text.pages.disconnectKeyStopped({ app: of.name })
                              : text.pages.disconnectKey({ app: of.name }),
                          bold: [],
                      },
                  ]
                : []),
        ];
        if (count === 0) {
            return [{ text: who ?? text.directory.disconnectNoOne({ app: of.name }), bold: [] }, ...after];
        }
        // Without the list there are no titles to name, only how many
        const titles = live.map((one) => one.title);
        const pages =
            count > 1
                ? text.pages.pagesCount({ count })
                : titles[0] !== undefined
                ? text.pages.namedPage({ page: titles[0] })
                : text.pages.onePage();
        const stays = titles.length
            ? text.pages.disconnectStays({
                  pages: namesLine(titles, text.and(), (more) => text.more({ count: more })),
                  count,
              })
            : text.pages.disconnectStaysUnnamed({ count });
        return [
            { text: text.pages.disconnectStop({ pages }), bold: count === 1 && titles[0] ? [titles[0]] : [] },
            // "Your Bricks" names nobody and leaves out the bots it is lent to: they are named as they always were
            ...(who ? [{ text: who, bold: [] }] : []),
            { text: stays, bold: [] },
            ...after,
        ];
    }

    /**
     * One change, then the page and the list read again. On a refusal nothing is changed and the person is told. Nothing else
     * can be changed until the reading is done, so an older answer never lands over a newer one.
     */
    async function change(work: () => Promise<unknown>): Promise<boolean> {
        if (busy) return false;
        busy = true;
        try {
            try {
                await work();
            } catch (error) {
                console.warn("An app change did not go through", error);
                warningMessageStore.addWarningMessage(text.workFailed());
                return false;
            }
            // The change is made: a read that fails afterwards is not the change failing
            await Promise.all([load(), loadMyApps(true)]).catch((error: unknown) =>
                console.warn("Could not read the page again after a change", error)
            );
            return true;
        } finally {
            // eslint-disable-next-line require-atomic-updates
            busy = false;
        }
    }

    const letUse = (botId: string) => change(() => botApiService.letBrickUseApp(appId, botId));

    /** A Brick picked in the Add a Brick sheet: only that sheet is closed, never one opened while Orbit was answering */
    async function addBrickUse(botId: string) {
        const submitting = sheet;
        if (!(await letUse(botId))) return;
        pickedBrickId = botId;
        if (sheet === submitting) sheet = undefined;
    }
    const remove = (botId: string) => change(() => botApiService.removeBrickFromApp(appId, botId));

    async function lend(choice: {
        universeId: string;
        things: Thing[] | null;
        usesPerDay: number | null;
    }): Promise<boolean> {
        const current = sheet?.kind === "change" ? sheet.lend : undefined;
        const submitting = sheet;
        const done = await change(() =>
            current
                ? botApiService.changeAppLend(appId, choice.universeId, {
                      things: choice.things,
                      usesPerDay: choice.usesPerDay,
                  })
                : botApiService.lendApp(appId, choice)
        );
        // Only its own sheet is closed: one opened since (after a cancel) keeps what is typed in it

        if (done && sheet === submitting) sheet = undefined;
        return done;
    }

    // A confirmation stays open while another change is on its way: it is not dropped without being done
    async function takeBack(lendOf: Lend) {
        if (busy) return;
        sheet = undefined;
        await change(() => botApiService.takeAppBack(appId, lendOf.universeId));
    }

    async function disconnect() {
        if (busy) return;
        sheet = undefined;
        // Not once the person has left: going back then would close the screen they moved to
        if ((await change(() => botApiService.disconnectMyApp(appId))) && !left) onBack();
    }

    let openingKey = false;
    async function replaceTheKey() {
        if (openingKey) return;
        openingKey = true;
        const opened = await replaceKey(appId);
        // eslint-disable-next-line require-atomic-updates
        openingKey = false;
        if (!opened) warningMessageStore.addWarningMessage(text.keyOpenFailed());
    }

    async function reconnect() {
        if (signingIn) return;
        signingIn = true;
        let result: Awaited<ReturnType<typeof reconnectApp>>;
        try {
            if (app?.source === "listed" || app?.source === "link") {
                const check = await checkApp({ connectionId: appId });
                result = check.status === "connected" ? "done" : check.status === "blocked" ? "blocked" : "stopped";
            } else result = await reconnectApp(appId);
        } catch (error) {
            console.warn("The sign-in did not finish", error);
            result = "blocked";
        } finally {
            // eslint-disable-next-line require-atomic-updates
            signingIn = false;
        }
        if (result === "blocked") warningMessageStore.addWarningMessage(text.reconnectFailed());
        await Promise.all([load(), loadMyApps(true)]);
    }

    /** "Your account · all repos", "All repos", "3 repos" */
    function reposOf(place: GitHubWhere["places"][number]): string {
        const repos = place.repos === "all" ? gitText.allRepos() : gitText.someRepos({ count: place.repos });
        return place.type === "User" ? gitText.yourAccount({ repos: repos.toLowerCase() }) : repos;
    }

    function openGitHubPage(url: string) {
        readOnReturn = true;
        window.open(url, "_blank", "noopener");
    }

    function cameBack() {
        if (!readOnReturn) return;
        readOnReturn = false;
        load().catch((error) => console.error(error));
    }

    async function saveKey(key: string): Promise<"saved" | "refused" | "failed"> {
        const submitting = sheet;
        try {
            await botApiService.saveGitHubKey(key);
        } catch (error) {
            const code = (error as { code?: unknown } | undefined)?.code;
            console.warn("The GitHub key was not saved", error);
            return code === "refused" ? "refused" : "failed";
        }
        // Only the sheet that saved it is closed: one opened since (after a cancel) keeps what is typed in it

        if (sheet === submitting) sheet = undefined;
        await Promise.all([load(), loadMyApps(true)]);
        return "saved";
    }

    /** A key for just one repository (the permission card), removed: the GitHub sign-in is used there again. */
    let droppingRepo: string | undefined;
    async function dropRepoKey(repo: string) {
        if (droppingRepo) return;
        droppingRepo = repo;
        try {
            await botApiService.dropGitHubRepoKey(repo);
        } catch (error) {
            console.warn("Could not remove the key for one repository", error);
            warningMessageStore.addWarningMessage(gitText.repoKeyRemoveFailed());
        }
        await load().catch((error) => console.error(error));
        // eslint-disable-next-line require-atomic-updates
        droppingRepo = undefined;
    }

    /** "Switch back to GitHub sign-in": GitHub's sign-in opens; once it is done, the pasted key is gone from Universe. */
    async function switchBack() {
        if (signingIn) return;
        signingIn = true;
        const result = await reconnectApp(appId);
        if (result === "done") {
            // The new sign-in already replaced the key; this makes sure no key is left behind
            await botApiService.dropGitHubKey().catch((error) => console.warn("Could not drop the GitHub key", error));
        }
        // eslint-disable-next-line require-atomic-updates
        signingIn = false;
        if (result === "blocked") warningMessageStore.addWarningMessage(text.reconnectFailed());
        await Promise.all([load(), loadMyApps(true)]);
    }

    function mayOf(lend: Lend): string {
        return lend.things === null
            ? text.botsMayDoAll({ count: THINGS.length })
            : text.botsMayDoSome({
                  things: lend.things.map((thing) => thingLabel($LL, thing).toLowerCase()).join(", "),
              });
    }

    /** "Signed in as you · Since 4 Nov": what the hero says after "Connected" */
    function accountLine(of: MyApp): string {
        const who = github?.login
            ? github.ownKey
                ? gitText.ownKeyAs({ login: github.login })
                : gitText.signedInAs({ login: github.login })
            : of.kind === "direct"
            ? `${of.keyLast4 ? text.keyEnds({ last4: of.keyLast4 }) : text.addedByYouCard()}${
                  of.keyMode ? ` · ${of.keyMode === "live" ? text.keyKindLive() : text.keyKindTest()}` : ""
              }`
            : of.source === "link"
            ? text.addedByYouCard()
            : text.signedInAsYou();
        return [who, of.connectedAt ? text.since({ day: dayOf(of.connectedAt, $locale) }) : ""]
            .filter(Boolean)
            .join(" · ");
    }

    /** Who loses the App when it is disconnected: the Bricks that use it and the bots it is lent to, by name */
    function losers(of: MyApp): string[] {
        const names = [
            ...of.bricks.map((brick) => brick.botName),
            ...(page?.lentTo ?? []).flatMap((lend) => lend.bots.map((bot) => bot.botName)),
        ];
        return [...new Set(names)];
    }

    onMount(() => {
        load().catch((error) => console.error(error));
        loadMyBricks().catch((error) => console.error(error));
        window.addEventListener("focus", cameBack);
    });
    onDestroy(() => window.removeEventListener("focus", cameBack));
    onDestroy(() => (left = true));
</script>

{#if brickScreen && app}
    <AppBrickScreen
        botId={brickScreen.botId}
        botName={brickScreen.botName}
        serverId={brickScreen.serverId}
        appName={app.name}
        onBack={() => {
            brickScreen = undefined;
            // What the Brick may do changed on the other screen: the lines under the Bricks are read again
            load().catch((error) => console.error(error));
        }}
    />
{:else}
    <AppsShell title="" backLabel={text.backToApps()} {onBack} testId="appPage">
        {#if !page || !app}
            {#if !loadFailed}
                <PageNote>{text.loading()}</PageNote>
            {:else}
                <p class="pg-bad" data-testid="appLoadFailed">{text.loadFailed()}</p>
                <div class="pg-pad">
                    <PageButton tall testId="appTryAgain" on:click={() => void load()}>{text.tryAgain()}</PageButton>
                </div>
            {/if}
        {:else}
            {#if loadFailed}
                <!-- A change went through but reading the page again did not: what is shown may be out of date -->
                <p class="pg-bad" data-testid="appLoadFailed">{text.loadFailed()}</p>
                <div class="pg-pad">
                    <PageButton tall testId="appTryAgain" on:click={() => void load()}>{text.tryAgain()}</PageButton>
                </div>
            {/if}
            <div class="pg-hero" data-testid="appHero">
                <AppLogo name={app.name} logo={app.logo ?? logo} size={56} />
                <div class="pg-tx">
                    <h2 class="pg-name">{app.name}</h2>
                    <span
                        class="pg-status"
                        class:bad={app.reconnectRequired}
                        data-testid={app.kind === "direct" ? "appKeyEnds" : "appStatus"}
                        >● {app.reconnectRequired
                            ? app.kind === "direct"
                                ? text.pages.keyStoppedTitle()
                                : text.reconnectEndedTitle()
                            : text.directory.connectedLine()} · {accountLine(app)}</span
                    >
                </div>
            </div>
            <p class="pg-cn" data-testid="appPayer">
                {appPayer($LL, app.name, app.kind === "direct" ? "direct" : app.source, app.keyed)}
            </p>
            {#if app.kind === "direct"}
                {#if app.reconnectRequired}
                    <div class="pg-alert" data-testid="appKeyStopped">
                        <IconAlertTriangle font-size="20" />
                        <div class="pg-tx">
                            <span class="pg-t">{text.pages.keyStoppedTitle()}</span>
                            <span class="pg-cn"
                                >{text.pages.keyStoppedLine({ app: app.name, time: timeOf(app.signInLostAt) })}</span
                            >
                        </div>
                    </div>
                {/if}
                <div class="pg-pad pg-wide">
                    <PageButton tall disabled={openingKey} testId="appReplaceKey" on:click={() => void replaceTheKey()}
                        >{text.keyReplace()}</PageButton
                    >
                </div>
            {:else if app.reconnectRequired}
                <div class="pg-alert" data-testid="appSignInEnded">
                    <IconAlertTriangle font-size="20" />
                    <div class="pg-tx">
                        <span class="pg-t">{text.reconnectEndedTitle()}</span>
                        <span class="pg-cn">{text.reconnectEndedLine({ app: app.name })}</span>
                    </div>
                </div>
                <div class="pg-pad pg-wide">
                    <PageButton tall go disabled={signingIn} testId="appReconnect" on:click={() => void reconnect()}
                        >{signingIn ? text.reconnecting() : text.reconnect({ app: app.name })}</PageButton
                    >
                </div>
            {/if}

            {#if github}
                <AppSection title={gitText.whereItWorks()} testId="gitHubWhere" />
                {#if github.ownKey}
                    <AppRow
                        title={gitText.keyEverywhere()}
                        hint={gitText.keyEverywhereLine()}
                        icon={IconKey}
                        testId="gitHubKeyEverywhere"
                    />
                    <AppRow
                        title={gitText.switchBack()}
                        hint={gitText.switchBackLine()}
                        icon={IconBrandGithub}
                        onTap={() => void switchBack()}
                        testId="gitHubSwitchBack"
                    />
                {:else}
                    {#each github.places as place (place.account)}
                        <AppRow
                            title={place.account}
                            hint={reposOf(place)}
                            icon={place.type === "User" ? IconUser : IconBuilding}
                            testId="gitHubPlace"
                        />
                    {/each}
                    {#each github.waiting as waiting (waiting.account)}
                        <AppRow
                            title={waiting.account}
                            hint={gitText.waitingForOwner()}
                            icon={waiting.type === "User" ? IconUser : IconBuilding}
                            warn
                            onTap={() => (sheet = { kind: "gitHubWaiting", account: waiting.account })}
                            testId="gitHubWaiting"
                        />
                    {/each}
                    {#if !github.known}
                        <PageNote>{gitText.notKnown()}</PageNote>
                    {:else if github.places.length === 0 && github.waiting.length === 0}
                        <PageNote>{gitText.nowhereYet()}</PageNote>
                    {/if}
                    <AppRow
                        title={gitText.addPlace()}
                        hint={gitText.opensGitHub()}
                        icon={IconPlus}
                        onTap={() => openGitHubPage(github?.addPlaceUrl ?? "")}
                        testId="gitHubAddPlace"
                    />
                {/if}
                {#each github.repoKeys as repoKey (repoKey.repo)}
                    <AppRow
                        title={gitText.repoKeyTitle({ repo: repoKey.repo })}
                        hint={repoKey.login
                            ? gitText.repoKeyLine({ login: repoKey.login })
                            : gitText.repoKeyLineNoLogin()}
                        icon={IconKey}
                        testId="gitHubRepoKey"
                    >
                        <PageButton
                            disabled={droppingRepo !== undefined}
                            testId="gitHubRepoKeyRemove"
                            on:click={() => void dropRepoKey(repoKey.repo)}>{gitText.removeRepoKey()}</PageButton
                        >
                    </AppRow>
                {/each}
            {/if}

            {#if shownBrick && ways.length > 0}
                <fieldset class="ways" data-testid="appWays">
                    <legend>{$LL.chat.brick.appRoute.question({ brick: shownBrick.botName })}</legend>
                    {#each ways as way (way.serverId)}
                        <label class="way" class:on={chosen?.serverId === way.serverId} data-testid="appWay">
                            <input
                                type="radio"
                                name="appWay"
                                checked={chosen?.serverId === way.serverId}
                                disabled={picking || (way.issue !== null && !way.canChoose)}
                                on:click|preventDefault={() => void pickRoute(way)}
                            />
                            <span class="pg-tx">
                                <span class="way-head">
                                    <b>{wayName(way.signIn, $LL)}</b>
                                    {#if way.best}<span class="way-best">{$LL.chat.brick.appRoute.best()}</span>{/if}
                                </span>
                                <span class="pg-cn">{sinceLine(way, $LL, $locale)}</span>
                                <span class="pg-cn">{doesLine(way.can, $LL, $locale)}</span>
                                {#if way.issue}<span class="pg-cn way-issue">{way.issue}</span>{/if}
                            </span>
                        </label>
                    {/each}
                </fieldset>
            {/if}
            <div class="pg-box" data-testid="appBricksBox">
                <h3>{text.directory.bricksUsing()}</h3>
                {#each app.bricks as brick (brick.botId)}
                    <div class="pg-brick" class:on={shownBrick?.botId === brick.botId} data-testid="appBrickRow">
                        <button
                            type="button"
                            class="pg-brick-open"
                            aria-pressed={shownBrick?.botId === brick.botId}
                            aria-label={text.changeWhatItMay({ name: brick.botName, app: app.name })}
                            data-testid="appRowOpen"
                            on:click={() => (pickedBrickId = brick.botId)}
                        >
                            <BrickPicture look={looks.get(brick.botId) ?? null} size={32} />
                            <span class="pg-tx">
                                <span class="pg-bname">{brick.botName}</span>
                                {#if !brick.enabled}<span class="pg-cn"
                                        >{mayLine($LL, app.name, brick.settings, brick.enabled)}</span
                                    >{/if}
                            </span>
                        </button>
                        <button
                            type="button"
                            class="pg-x"
                            disabled={busy}
                            aria-label={text.directory.removeBrick({ brick: brick.botName, app: app.name })}
                            data-testid="appBrickRemove"
                            on:click={() => void remove(brick.botId)}><IconX font-size="18" /></button
                        >
                    </div>
                {:else}
                    <p class="pg-cn pad">{text.directory.bricksUsingNone()}</p>
                {/each}
                {#if page.canLetUse.length > 0}
                    <button
                        type="button"
                        class="pg-add"
                        disabled={busy}
                        data-testid="appAddBrick"
                        on:click={() => (sheet = { kind: "addBrick" })}>+ {text.directory.addBrick()}</button
                    >
                {/if}
            </div>
            {#if shownBrick}
                {#key cardServerId}
                    <AppBrickCard
                        botId={shownBrick.botId}
                        botName={shownBrick.botName}
                        serverId={cardServerId ?? shownBrick.serverId}
                        appName={app.name}
                        onOneByOne={() => {
                            if (shownBrick)
                                brickScreen = {
                                    botId: shownBrick.botId,
                                    botName: shownBrick.botName,
                                    serverId: cardServerId ?? shownBrick.serverId,
                                };
                        }}
                    />
                {/key}
            {/if}

            {#if github}
                <PageNote
                    >{github.login
                        ? gitText.worksAsYou({ login: github.login })
                        : gitText.worksAsYouNoLogin()}</PageNote
                >
            {/if}

            {#if app.kind === "direct"}
                <!-- A list that could not be read again is not shown: its rows and Stop buttons would pass for current -->
                {#if listRead && pageUses && pageUses.length > 0}
                    <AppSection title={text.pages.title()} testId="appPages" />
                    {#each pageUses as one (one.id)}
                        <AppRow title={one.title} hint={pageLine(one)} icon={IconFileText} testId="appPageUse">
                            {#if one.active}
                                <PageButton
                                    tall
                                    disabled={busy}
                                    testId="appPageStop"
                                    on:click={() => void stopPage(one.id)}>{text.pages.stop()}</PageButton
                                >
                            {/if}
                        </AppRow>
                    {/each}
                    <PageNote>{text.pages.note({ app: app.name })}</PageNote>
                {/if}
                {#if pageUsesFailed && !loadFailed}
                    <p class="pg-bad" data-testid="appPagesFailed">{text.pages.loadFailed()}</p>
                    <div class="pg-pad">
                        <PageButton tall testId="appPagesTryAgain" on:click={() => void load()}
                            >{text.tryAgain()}</PageButton
                        >
                    </div>
                {/if}
            {/if}

            <AppSection title={text.otherPeople()} />
            {#if !app.lendable}
                <AppRow
                    title={text.onlyForYou()}
                    hint={github ? gitText.onlyForYouLine() : text.onlyForYouLine({ app: app.name })}
                    icon={IconLock}
                    testId="appOnlyForYou"
                />
            {:else}
                <!-- One block for each Brick that uses the app: "Only you" and a button, or what people can ask for (game #2006) -->
                {#each app.bricks as brick (brick.botId)}
                    <ShareBlock
                        {appId}
                        appName={app.name}
                        botId={brick.botId}
                        brickName={brick.botName}
                        look={looks.get(brick.botId) ?? null}
                    />
                {:else}
                    <AppRow title={text.onlyYou()} hint={text.onlyYouLine()} icon={IconUsers} testId="appOnlyYou" />
                {/each}
                <AppSection title={text.lentTo()} testId="appLentTo" />
                {#each page.lentTo as lend (lend.universeId)}
                    <div class="pg-lent" data-testid="appLent">
                        <div class="pg-lent-h">
                            <span class="pg-ico sm"><IconPlanet font-size="20" /></span>
                            <span class="pg-t grow">{lend.universeName}</span>
                            <button
                                type="button"
                                class="pg-x"
                                aria-label={text.takeBackLabel({ app: app.name, universe: lend.universeName })}
                                data-testid="appTakeBack"
                                on:click={() => (sheet = { kind: "takeBack", lend })}><IconX font-size="18" /></button
                            >
                        </div>
                        <div class="pg-lent-r">
                            <span class="pg-tx">
                                <span class="pg-lab">{text.botsMay()}</span>
                                <span class="pg-cn wh"
                                    >{mayOf(lend)} · {lend.usesPerDay === null
                                        ? text.noLimit()
                                        : text.usesADay({ count: lend.usesPerDay })}</span
                                >
                            </span>
                            <PageButton testId="appLendChange" on:click={() => (sheet = { kind: "change", lend })}
                                >{text.change()}</PageButton
                            >
                        </div>
                        {#if lend.bots.length === 0}
                            <p class="pg-cn pad">{text.noBotUsesIt({ app: app.name })}</p>
                        {:else}
                            {#each lend.bots as bot (bot.botId)}
                                <div class="pg-bot" data-testid="appLentBot">
                                    <span class="pg-cn wh"
                                        >{text.botUses({ name: bot.botName, count: bot.usesThisMonth })}</span
                                    >
                                </div>
                            {/each}
                            <p class="pg-cn pad">
                                {lend.usesPerDay === null
                                    ? text.todayNoLimit({ used: lend.usedToday })
                                    : text.todayOf({ used: lend.usedToday, limit: lend.usesPerDay })}
                            </p>
                        {/if}
                    </div>
                {/each}
                {#if page.lentTo.length === 0}
                    <PageNote>
                        {page.canLendTo.length > 0
                            ? text.noUniverseYet({ app: app.name })
                            : text.noUniverseToLend({ app: app.name })}
                    </PageNote>
                {/if}
                {#if page.canLendTo.length > 0}
                    <div class="pg-pad">
                        <PageButton tall testId="appLendGo" on:click={() => (sheet = { kind: "lend" })}
                            ><IconPlus font-size="18" />{text.lendTo()}</PageButton
                        >
                    </div>
                {/if}
            {/if}

            {#if github && !github.ownKey}
                <AppRow
                    title={gitText.useOwnKey()}
                    hint={gitText.useOwnKeyLine()}
                    icon={IconKey}
                    onTap={() => (sheet = { kind: "gitHubKey" })}
                    testId="gitHubUseKey"
                />
            {/if}

            <div class="pg-off">
                <PageButton
                    tall
                    danger
                    disabled={busy}
                    testId="appDisconnect"
                    on:click={() => (sheet = { kind: "disconnect" })}>{text.disconnect({ app: app.name })}</PageButton
                >
                <span class="pg-cn"
                    >{github
                        ? gitText.disconnectLine()
                        : livePages > 0
                        ? text.pages.disconnectFoot()
                        : text.disconnectLine({ app: app.name })}</span
                >
            </div>
        {/if}
    </AppsShell>
{/if}

{#if app && sheet?.kind === "lend"}
    <LendSheet app={app.name} universes={page?.canLendTo ?? []} onSubmit={lend} onClose={() => (sheet = undefined)} />
{:else if app && sheet?.kind === "change"}
    <LendSheet app={app.name} current={sheet.lend} onSubmit={lend} onClose={() => (sheet = undefined)} />
{:else if app && sheet?.kind === "takeBack"}
    {@const lendOf = sheet.lend}
    <ConfirmSheet
        title={text.takeBackTitle({ app: app.name, universe: lendOf.universeName })}
        lines={[
            {
                text:
                    lendOf.bots.length === 0
                        ? text.takeBackBotsNone({ app: app.name })
                        : lendOf.bots.length === 1
                        ? text.takeBackBots({ bots: lendOf.bots[0].botName, app: app.name })
                        : text.takeBackSeveral({
                              bots: namesLine(
                                  lendOf.bots.map((bot) => bot.botName),
                                  text.and(),
                                  (count) => text.more({ count })
                              ),
                              app: app.name,
                          }),
                bold: [text.atOnce()],
            },
            { text: text.takeBackAgain(), bold: [] },
        ]}
        note={text.takeBackNote({ app: app.name })}
        cancelLabel={text.cancel()}
        confirmLabel={text.takeBack()}
        onCancel={() => (sheet = undefined)}
        onConfirm={() => void takeBack(lendOf)}
        testId="appTakeBackSheet"
    />
{:else if github && sheet?.kind === "gitHubWaiting"}
    <GitHubWaitingSheet
        account={sheet.account}
        installUrl={github.installUrl}
        onUseKey={() => (sheet = { kind: "gitHubKey" })}
        onClose={() => (sheet = undefined)}
    />
{:else if github && sheet?.kind === "gitHubKey"}
    <GitHubKeySheet ownKeyPage={github.ownKeyPage} onSave={saveKey} onClose={() => (sheet = undefined)} />
{:else if app && page && sheet?.kind === "addBrick"}
    <AppSheet
        title={text.directory.addBrickTitle({ app: app.name })}
        sub={text.directory.addBrickSub({ app: app.name })}
        onClose={() => (sheet = undefined)}
        testId="appAddBrickSheet"
    >
        {#each page.canLetUse as brick (brick.id)}
            <button
                type="button"
                class="pg-pick"
                disabled={busy}
                data-testid="appBrickLetUse"
                on:click={() => void addBrickUse(brick.id)}
            >
                <BrickPicture look={looks.get(brick.id) ?? null} size={32} />
                <span class="pg-bname">{brick.name}</span>
            </button>
        {:else}
            <p class="pg-cn">{text.directory.addBrickNone({ app: app.name })}</p>
        {/each}
        <svelte:fragment slot="buttons">
            <PageButton tall testId="appAddBrickClose" on:click={() => (sheet = undefined)}>{text.cancel()}</PageButton>
        </svelte:fragment>
    </AppSheet>
{:else if app && sheet?.kind === "disconnect"}
    <ConfirmSheet
        title={text.disconnectTitle({ app: app.name })}
        lines={disconnectLines(app, listed, livePages, hadPages, !listRead)}
        cancelLabel={text.directory.keepIt()}
        confirmLabel={text.disconnectConfirm()}
        onCancel={() => (sheet = undefined)}
        onConfirm={() => void disconnect()}
        testId="appDisconnectSheet"
    />
{/if}

<style>
    .pg-bad {
        margin: 0;
        padding: 0 4px;
        font-size: 13px;
        color: #ff8a7a;
    }
    .pg-pad {
        padding: 0 4px;
    }
    .pg-wide :global(.bp-btn) {
        width: 100%;
        height: 48px;
        font-size: 15px;
        font-weight: 700;
    }
    .pg-hero {
        display: flex;
        align-items: center;
        gap: 14px;
        margin: 4px 4px 8px;
    }
    .pg-name {
        margin: 0;
        font-size: 21px;
        text-transform: none;
        letter-spacing: normal;
        font-weight: 700;
        line-height: 1.2;
        overflow-wrap: anywhere;
    }
    .pg-status {
        font-size: 12.5px;
        line-height: 1.35;
        color: #7ee2a8;
    }
    .pg-status.bad {
        color: #f5c451;
    }
    .pg-box {
        margin: 8px 2px;
        padding: 12px 14px;
        border-radius: 14px;
        background: #1c1925;
    }
    .pg-box h3 {
        margin: 0 0 6px;
        font-size: 14px;
        text-transform: none;
        letter-spacing: normal;
        font-weight: 700;
        line-height: 1.3;
    }
    .pg-brick {
        display: flex;
        align-items: center;
        gap: 4px;
        border-top: 1px solid #26232f;
    }
    .pg-brick:first-of-type {
        border-top: 0;
    }
    .pg-brick-open {
        display: flex;
        flex: 1;
        align-items: center;
        gap: 10px;
        min-width: 0;
        margin: 0;
        padding: 8px 0;
        border: 0;
        background: transparent;
        font: inherit;
        color: #fff;
        text-align: start;
        cursor: pointer;
    }
    .pg-brick-open:focus-visible,
    .pg-add:focus-visible,
    .pg-pick:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
        border-radius: 8px;
    }
    .pg-bname {
        font-size: 14.5px;
        font-weight: 600;
    }
    .pg-add {
        margin: 0;
        padding: 10px 0 2px;
        border: 0;
        border-top: 1px solid #26232f;
        width: 100%;
        background: transparent;
        font: inherit;
        font-size: 13.5px;
        color: #b9a6ff;
        text-align: start;
        cursor: pointer;
    }
    .pg-pick {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        margin: 0;
        padding: 8px 6px;
        border: 0;
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.04);
        font: inherit;
        color: #fff;
        text-align: start;
        cursor: pointer;
    }
    .pg-ico {
        display: grid;
        place-items: center;
        flex: none;
        width: 32px;
        height: 32px;
        color: #fff;
    }
    .pg-ico.sm {
        width: 24px;
        height: 24px;
        color: rgba(167, 139, 250, 0.95);
    }
    .pg-tx {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
    }
    .pg-t {
        font-size: 14px;
        font-weight: 600;
    }
    .pg-t.grow {
        flex: 1;
        font-size: 15px;
        overflow-wrap: anywhere;
    }
    .pg-cn {
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.64);
    }
    .pg-cn.wh {
        color: #fff;
        font-size: 13.5px;
    }
    .pad {
        margin: 0;
        padding: 0 4px;
    }
    .pg-alert {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        margin-top: 8px;
        padding: 12px;
        border-radius: 14px;
        background: rgba(245, 196, 81, 0.08);
        box-shadow: inset 0 0 0 1px rgba(245, 196, 81, 0.45);
        color: #f5c451;
    }
    .pg-alert :global(svg) {
        flex: none;
        margin-top: 1px;
    }
    .pg-alert .pg-t {
        color: #fff;
    }
    .pg-lent {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin: 0 2px;
        padding: 10px 10px 12px;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.04);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
    }
    .pg-lent-h {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .pg-x {
        display: grid;
        place-items: center;
        width: 44px;
        height: 44px;
        margin: -8px -6px -8px 0;
        padding: 0;
        border: 0;
        border-radius: 999px;
        background: transparent;
        color: #fff;
        cursor: pointer;
    }
    .pg-x:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: -2px;
    }
    .pg-lent-r {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 6px 6px 12px;
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.04);
    }
    .pg-lab {
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: rgba(244, 242, 250, 0.6);
    }
    .pg-bot {
        padding: 0 4px;
    }
    .pg-off {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 6px;
        margin-top: 8px;
        padding: 10px 4px 0;
        border-top: 1px solid rgb(255 255 255 / 0.06);
    }
    .ways {
        display: flex;
        flex-direction: column;
        gap: 10px;
        margin: 0 0 12px;
        padding: 0;
        border: 0;
    }
    .ways legend {
        margin-bottom: 10px;
        font-size: 16px;
        font-weight: 700;
    }
    .way {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        padding: 14px 16px;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.05);
        cursor: pointer;
    }
    .way.on {
        border-color: #a78bfa;
        background: rgba(134, 41, 252, 0.14);
    }
    .way input {
        width: 20px;
        height: 20px;
        flex: none;
        margin: 1px 0 0;
        color: #8b5cf6;
        accent-color: #8b5cf6;
        background-color: transparent;
        border: 2px solid rgba(255, 255, 255, 0.4);
    }
    .way input:checked {
        background-color: currentColor;
        border-color: transparent;
    }
    .way-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }
    .way-best {
        padding: 2px 10px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 700;
        background: rgba(167, 139, 250, 0.28);
    }
    .way-issue {
        color: #fca5a5;
    }
</style>
