<script lang="ts">
    import { onDestroy, tick } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { sharePanelWords } from "../../../i18n/sharePanel";
    import { discoverWords } from "../../../i18n/discoverShare";
    import { fill, libraryWords } from "../../../i18n/library";
    import SharePicture from "../SharePicture.svelte";
    import { checkCopy, codeOf, type Check } from "../Library/api";
    import { defaultTeam, libraryChanges, rememberTeam } from "../Library/state";
    import { whenWords } from "../Library/when";
    import type { ShareState } from "../Discover/shareState";
    import type { ShareActions, ShareModel } from "./model";
    import {
        accessOf,
        behind,
        causeOf,
        discoverRowOf,
        shownScopeOf,
        stopOf,
        stripOf,
        whyOf,
        type Holder,
    } from "./panel";
    import { panelTeams } from "./teams";
    import "./share.css";
    import {
        IconAlertTriangle,
        IconArrowRight,
        IconArrowUpRight,
        IconCheck,
        IconChevronDown,
        IconChevronLeft,
        IconChevronRight,
        IconClock,
        IconCompass,
        IconCompassOff,
        IconCopy,
        IconDoorExit,
        IconKey,
        IconLink,
        IconLinkOff,
        IconLoader,
        IconLock,
        IconRefresh,
        IconShare2,
        IconSparkles,
        IconUserCheck,
        IconUsers,
        IconX,
    } from "@wa-icons";

    type Page = "main" | "who" | "stop" | "discoverAdd" | "discover" | "why" | "library";

    export let model: ShareModel;
    export let actions: ShareActions;
    export let discovery: ShareState;
    /** "why": the panel was opened from "See why", and goes to the reason, never to the panel first. */
    export let start: "main" | "why" = "main";
    /** Changes each time "See why" is tapped, so an open panel goes to the reason too. */
    export let whyAsked = 0;
    export let pickingPicture = false;

    let page: Page = start;
    let stopThen: "me" | "chat" = "me";
    let stopBack: Page = "who";
    let stopping = false;
    let teamId: string | undefined;
    let check: Check | undefined;
    let checkFailed: string | undefined;
    let checkTurn = 0;
    let root: HTMLDivElement | undefined;

    const teams = panelTeams(model.id);
    onDestroy(() => checkTurn++);

    $: words = sharePanelWords($locale);
    $: gallery = discoverWords($locale);
    $: library = libraryWords($locale);
    $: language = $locale.startsWith("ar") ? ("ar" as const) : ("en" as const);
    $: rtl = language === "ar";

    // Read again when what is published changes (a Library that follows changes with it) and after any change to a Library
    $: publicationTag =
        model.publication.kind === "published"
            ? `${model.publication.version}/${model.publication.at}`
            : model.publication.kind;
    $: void reread(publicationTag, model.openScope, $libraryChanges);
    function reread(..._cause: unknown[]) {
        return teams.load();
    }

    $: known = $teams.state === "ready" ? $teams.teams : undefined;
    $: status = $discovery.status;
    $: access = accessOf({
        openScope: model.openScope,
        publication: model.publication,
        inItsChat: model.inItsChat,
        teams: known,
    });
    $: strip = stripOf({
        openScope: model.openScope,
        publication: model.publication,
        latest: model.latest,
        teams: known,
        status,
    });
    $: row = discoverRowOf({
        status,
        problem: $discovery.problem,
        delayed: $discovery.delayed,
        publication: model.publication,
        shelves: $discovery.shelves,
        language,
    });
    $: stop = stopOf({ openScope: model.openScope, publication: model.publication, status, teams: known });
    // What the choice without a link is called. Until the Libraries are read, nobody is told "Just you".
    $: offTitle = !known
        ? words.linkOff
        : stop.keeps.length === 1
        ? fill(words.onlyYouAnd, { team: stop.keeps[0].name })
        : stop.keeps.length
        ? fill(words.onlyYouAndTeams, { count: number(stop.keeps.length) })
        : words.justYou;
    $: offHelp = stop.link ? words.unpublishes : !known ? "" : stop.keeps.length ? words.noLink : words.nobodyElse;
    $: why = status ? whyOf(status) : undefined;
    // The row shows the universe the person is in; its page lets them switch
    $: rowTeam = known ? defaultTeam(known) : undefined;
    $: team = known?.find((one) => one.id === teamId) ?? rowTeam;
    $: fixable = why?.kind === "secret" || (!!why && why.kind !== "held" && why.fix);
    // A held page keeps its own button; for a refused one Orbit says whether the maker asked, and what came of it
    $: review = why && why.kind !== "held" ? status?.review : undefined;
    $: rule = why?.kind === "rule" ? why.rule : undefined;
    $: ruleText = rule
        ? {
              scam: [words.ruleScam, words.ruleScamBody, words.agreesScam],
              hate: [words.ruleHate, words.ruleHateBody, words.agreesHate],
              violence: [words.ruleViolence, words.ruleViolenceBody, words.agreesViolence],
              sexual: [words.ruleSexual, words.ruleSexualBody, words.agreesSexual],
          }[rule]
        : undefined;
    $: keptOffText = ruleText
        ? ruleText[2]
        : why?.kind === "secret"
        ? words.agreesSecret
        : status?.reason?.code === "policy"
        ? words.agreesPolicy
        : words.agrees;

    function askedLine(at: string | undefined) {
        const when = day(at ?? new Date().toISOString());
        const recent = when === library.today || when === library.yesterday;
        return fill(recent ? words.reviewAsked : words.reviewAskedOn, { when });
    }
    $: byLink = model.openScope === "link" || model.openScope === "public";
    // What is said and shown as picked: the link only once it opens something
    $: shownScope = shownScopeOf(model.openScope, model.publication);
    // A screen whose reason has gone (it was listed meanwhile, or taken off) gives way to the panel
    $: if (page === "why" && status && row.kind !== "notListed") page = "main";
    $: if (page === "discover" && status && !["on", "checking"].includes(row.kind)) {
        page = row.kind === "notListed" ? "why" : "main";
    }
    // The Libraries could not be read again after a change: the panel says so, with Try again, not an empty page
    $: if (page === "library" && $teams.state === "failed") page = "main";
    $: if (page !== "main") pickingPicture = false;
    $: if (team && page === "library" && !team.copy) void ask(team.id, model.shownVersion);

    async function ask(id: string, version: number) {
        const turn = ++checkTurn;
        check = undefined;
        checkFailed = undefined;
        try {
            const answer = await checkCopy(id, model.id, version);
            if (turn === checkTurn) check = answer;
        } catch (error) {
            if (turn === checkTurn) checkFailed = codeOf(error) ?? "failed";
        }
    }

    function reason(code: string | undefined, name: string, writing = false): string {
        if (code === "no_authority") {
            return `${library.refusedTitle}. ${fill(library.refusedBody, { team: name })} ${library.refusedTip}`;
        }
        if (code === "already_current") return fill(library.hasVersion, { team: name });
        if (code === "already_in_library" || code === "maker_only") return fill(library.inLibrary, { team: name });
        if (code === "library_full") return fill(library.full, { team: name });
        return writing ? library.actionFailed : fill(library.cantAdd, { team: name });
    }

    $: goToWhy(whyAsked);
    function goToWhy(asked: number) {
        if (asked && page !== "stop") void go("why");
    }

    async function go(to: Page) {
        page = to;
        await tick();
        root?.querySelector<HTMLElement>("[data-back]")?.focus();
    }
    function openTeam(id: string | undefined) {
        teamId = id;
        if (id) rememberTeam(id);
        void go("library");
    }
    const back = () => void go(page === "stop" ? stopBack : "main");

    function keys(event: KeyboardEvent) {
        if (event.key !== "Escape" || page === "main") return;
        event.preventDefault();
        event.stopPropagation();
        // "Stop sharing" cannot be taken back once pressed, so nothing steps away as if it could
        if (!stopping) back();
    }

    /** A choice that takes the link from someone is asked first, and only says what is true. */
    function choose(scope: "me" | "chat" | "link") {
        if (scope !== "link" && stop.ask) {
            stopThen = scope;
            stopBack = "who";
            void go("stop");
            return;
        }
        if (scope === "link" && !model.linkOpens) {
            // One tap: it publishes and copies the link. An older version on show is not what would go out, so the main
            // page asks for "Back to latest" first, as its button does
            if (model.isLatest) actions.publishAndCopy();
        }
        // Away from the chat it was made in, "Just you" is a change only from the link
        else if (scope !== "me" || model.inItsChat || byLink) actions.setAccess(scope);
        void go("main");
    }
    function stopForNow() {
        stopThen = "me";
        stopBack = "why";
        void go("stop");
    }
    function stopNow() {
        if (stopping) return;
        stopping = true;
        void actions.stop(stopThen).finally(() => {
            stopping = false;
            void go("main");
        });
    }

    // The button goes once asked, and the keyboard would fall to the page with it: it moves to the back button
    function askReview() {
        void discovery.save({ review: true });
        void go("why");
    }

    // Try again goes while it reads, and the keyboard would fall to the page with it: it moves to the back button first,
    // and stays in the panel if what was read sends the panel to the main page
    let retrying = false;
    async function readAgain() {
        root?.querySelector<HTMLElement>("[data-back]")?.focus();
        retrying = true;
        await discovery.read();
        retrying = false;
        await tick();
        if (page === "main" && document.activeElement === document.body) {
            root?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
        }
    }

    function list() {
        actions.listOnDiscover();
        void go("main");
    }
    async function takeOff() {
        await discovery.save({ on: false });
        void go("main");
    }

    async function add(to: { id: string; name: string }) {
        if (!(await teams.add(to.id, model.shownVersion))) return;
        // Loaded on use, as Discover does: the window's gallery would otherwise load with every App.
        void import("../DailyPublishing/window").then(({ showSharingResult }) =>
            showSharingResult({ destination: "team", team: to.name, open: () => actions.seeInLibrary(to.id) })
        );
    }
    async function remove(id: string) {
        if (await teams.remove(id)) void go("main");
    }
    function updateAll(holding: Holder[]) {
        const version = model.publication.kind === "published" ? model.publication.version : model.latest;
        // One at a time: one place that fails is named and asked again on its own
        void holding.reduce<Promise<unknown>>(
            (before, one) => before.then(() => teams.update(one.id, version, one.copy)),
            Promise.resolve()
        );
    }

    const places = (holding: Holder[]) =>
        holding
            .map((one) => fill(words.theLibrary, { team: one.name }))
            .reduce((all, next) => (all ? fill(words.and, { a: all, b: next }) : next), "");
    const day = (at: string) => whenWords(at, $locale, library);
    // One kind of digits in a language, as the "Published" line has
    const number = (count: number) => count.toLocaleString($locale);
    const date = (at: string) =>
        new Date(at).toLocaleDateString($locale, { day: "numeric", month: "long", calendar: "gregory" });

    function chosenShelf() {
        if (!status) return undefined;
        const choice = status.shelf.lock ?? status.shelf.maker;
        if (choice.state === "shelf") return choice.shelfId;
        // "Unanswered": the maker has said nothing, so it is picked for them
        return choice.state === "unanswered" ? status.shelf.auto ?? status.shelf.chosen : undefined;
    }
    $: selectedShelf = status ? chosenShelf() : undefined;

    function fixWords(secret: boolean) {
        const cause = causeOf(status?.reason?.code);
        return fill(secret ? words.removeWords : words.fixWords, {
            title: model.title,
            reason: cause ? words[cause] : "",
        }).replace(/\s+/g, " ");
    }
</script>

<!-- svelte-ignore a11y-no-static-element-interactions -->
<div
    class="share-panel"
    class:compact={model.compact}
    dir={rtl ? "rtl" : "ltr"}
    bind:this={root}
    on:keydown={keys}
    data-testid="sharePanel"
    data-page={page}
>
    {#if model.compact && !pickingPicture}
        <span class="grab" aria-hidden="true" />
    {/if}
    {#if page === "main"}
        {#if model.compact && !pickingPicture}
            <div class="head top">
                <b>{words.share}</b>
                <button type="button" class="icon" aria-label={words.close} on:click={actions.close}>
                    <IconX font-size="21" />
                </button>
            </div>
        {/if}
        {#if strip && !pickingPicture}
            <div class="strip" data-testid="shareStrip">
                <div class="strip-row">
                    <b
                        ><span class="dot amber" />{strip.kind === "live"
                            ? $LL.chat.artifacts.liveLink()
                            : strip.kind === "retry"
                            ? fill(words.olderIn, { places: places(strip.teams) })
                            : words.newerTitle}</b
                    >
                    {#if strip.kind === "publish" || strip.kind === "live"}
                        {#if model.isLatest}
                            <button
                                type="button"
                                class="white"
                                disabled={model.busy || !!$discovery.pending}
                                data-testid="artifactDraftPublish"
                                on:click={actions.publish}
                                >{#if model.publishing}<IconLoader
                                        font-size="16"
                                        class="spin"
                                    />{/if}{words.publish}</button
                            >
                        {:else}
                            <button
                                type="button"
                                class="white"
                                data-testid="artifactDraftBackToLatest"
                                on:click={actions.backToLatest}>{$LL.chat.artifacts.backToLatest()}</button
                            >
                        {/if}
                    {:else}
                        {@const holding = strip.teams}
                        <button
                            type="button"
                            class="white"
                            disabled={!!$teams.pending}
                            data-testid="shareStripUpdate"
                            on:click={() => updateAll(holding)}
                            >{#if $teams.pending}<IconLoader font-size="16" class="spin" />{/if}{words.update}</button
                        >
                    {/if}
                </div>
                {#if strip.kind === "publish"}
                    <small data-testid="shareStripLine"
                        >{strip.teams.length
                            ? fill(words.updatesLinkAnd, { places: places(strip.teams) })
                            : words.updatesLink}
                        {strip.leavesDiscover ? words.leavesDiscover : ""}</small
                    >
                {:else if strip.kind === "update"}
                    <small data-testid="shareStripLine"
                        >{fill(words.updatesOnly, { places: places(strip.teams) })}</small
                    >
                {:else if strip.kind === "live"}
                    <small>{$LL.chat.artifacts.liveBody()} {$LL.chat.artifacts.switchHelp()}</small>
                {/if}
                {#if strip.kind !== "live"}
                    {@const asked = strip.teams}
                    {#each asked as one (one.id)}
                        {#if $teams.refused[one.id]}
                            <!-- Named where there is more than one, so each line is known for its team -->
                            <small class="bad" role="alert" data-testid="shareStripRefused"
                                >{asked.length > 1 ? fill(words.theLibrary, { team: one.name }) + ": " : ""}{reason(
                                    $teams.refused[one.id],
                                    one.name,
                                    true
                                )}</small
                            >
                        {/if}
                    {/each}
                {/if}
            </div>
        {/if}

        {#key model.id + ":" + model.pictureVersion + ":" + model.sharedChoices}
            <SharePicture
                id={model.id}
                version={model.pictureVersion}
                title={model.pictureVersion === model.shownVersion ? model.title : ""}
                credit={model.credit}
                chat={model.chat}
                bind:picking={pickingPicture}
                busy={model.busy || !!$discovery.pending}
                onSaved={actions.pictureSaved}
            />
        {/key}

        {#if !pickingPicture}
            <button
                type="button"
                class="place press"
                data-testid="shareAccess"
                data-access={access.kind}
                data-published={access.kind === "link" ? access.published : undefined}
                on:click={() => go("who")}
            >
                <span class="ico">
                    {#if access.kind === "link"}<IconLink font-size="20" />
                    {:else if access.kind === "chat" || (access.kind === "off" && access.teams?.length)}<IconUsers
                            font-size="20"
                        />
                    {:else}<IconLock font-size="20" />{/if}
                </span>
                <span class="tx">
                    {#if access.kind === "link"}
                        <b>{words.anyone}</b>
                        <small
                            >{access.published === "live"
                                ? $LL.chat.artifacts.liveLink()
                                : fill(words.published, { when: model.publishedWhen })}</small
                        >
                    {:else if access.kind === "chat"}
                        <b>{words.peopleHere}</b>
                        {#if model.peopleHere.length}<small>{model.peopleHere.join(", ")}</small>{/if}
                    {:else if access.teams?.length}
                        <b
                            >{access.teams.length === 1
                                ? fill(words.onlyYouAnd, { team: access.teams[0].name })
                                : fill(words.onlyYouAndTeams, { count: number(access.teams.length) })}</b
                        >
                        <small>{words.noLink}</small>
                    {:else if access.teams}
                        <b>{words.justYou}</b>
                        {#if shownScope !== "chat"}<small>{words.nobodyElse}</small>
                        {:else if model.justYouHelp}<small>{model.justYouHelp}</small>{/if}
                    {:else}
                        <!-- Which Libraries hold it is not known yet, so nobody is told "Just you" -->
                        <b>{words.linkOff}</b>
                    {/if}
                </span>
                <IconChevronDown font-size="20" />
            </button>

            <div class="buttons">
                {#if model.linkOpens && model.link}
                    <button type="button" class="go" data-testid="artifactCopyLink" on:click={actions.copyLink}>
                        {#if model.copied === "yes"}<IconCheck font-size="18" /><span data-testid="artifactLinkCopied"
                                >{$LL.chat.artifacts.linkCopied()}</span
                            >{:else}<IconCopy font-size="18" />{$LL.chat.artifacts.copyLink()}{/if}
                    </button>
                    {#if model.canShare}
                        <button
                            type="button"
                            class="round"
                            aria-label={words.share}
                            data-testid="artifactShareLink"
                            on:click={actions.shareLink}><IconShare2 font-size="19" /></button
                        >
                    {/if}
                {:else if !model.isLatest}
                    <button type="button" class="go" data-testid="sharePublishLatest" on:click={actions.backToLatest}
                        >{$LL.chat.artifacts.backToLatest()}</button
                    >
                {:else}
                    <button
                        type="button"
                        class="go"
                        disabled={model.busy || !!$discovery.pending}
                        data-testid="artifactPublish"
                        on:click={actions.publishAndCopy}
                        >{#if model.publishing}<IconLoader font-size="18" class="spin" />{:else}<IconCopy
                                font-size="18"
                            />{/if}{$LL.chat.artifacts.publishAndCopy()}</button
                    >
                {/if}
            </div>
            {#if !model.linkOpens && model.isLatest}
                <p class="note center">{words.willOpen}</p>
            {/if}
            {#if model.copied === "failed" && model.link}
                <p class="note" role="alert">{$LL.chat.artifacts.copyFailed()}</p>
                <code class="link-text" data-testid="artifactLinkText">{model.link}</code>
            {/if}
            {#if model.failed}
                <p class="note bad" role="alert" data-testid="shareFailed">
                    {model.failed === "publish"
                        ? $LL.chat.artifacts.publishFailed()
                        : model.failed === "unpublish"
                        ? $LL.chat.artifacts.unpublishFailed()
                        : $LL.chat.artifacts.shareFailed()}
                </p>
            {/if}

            <div class="label">{words.also}</div>
            <div class="place" data-testid="shareDiscover" data-state={row.kind}>
                <div class="line">
                    <button
                        type="button"
                        class="press inner"
                        disabled={row.kind === "loading" || row.kind === "unknown"}
                        on:click={() =>
                            go(row.kind === "off" ? "discoverAdd" : row.kind === "notListed" ? "why" : "discover")}
                    >
                        <span class="ico"><IconCompass font-size="21" /></span>
                        <span class="tx">
                            <b>{words.discover}</b>
                            {#if row.kind === "off"}<small>{words.everyoneFind}</small>
                            {:else if row.kind === "checking"}<small class="blue"
                                    ><span class="dot" />{row.slow ? words.checkingLong : words.checkingLink}</small
                                >
                            {:else if row.kind === "on"}<small class="green"
                                    ><span class="dot" />{words.onDiscover}{row.shelf ? " · " + row.shelf : ""}</small
                                >
                            {:else if row.kind === "notListed"}<small class="amber"
                                    ><span class="dot" />{words.notListed}</small
                                >
                            {:else if row.kind === "unknown"}<small>{words.unknown}</small>
                            {:else}<small><IconLoader font-size="14" class="spin" /></small>{/if}
                        </span>
                        {#if row.kind !== "off" && row.kind !== "unknown" && row.kind !== "loading"}
                            <span class="turn"><IconChevronRight font-size="20" /></span>
                        {/if}
                    </button>
                    {#if row.kind === "off"}
                        <button
                            type="button"
                            class="pill"
                            disabled={model.busy || !!$discovery.pending}
                            data-testid="shareDiscoverAdd"
                            on:click={() => go("discoverAdd")}>{words.add}</button
                        >
                    {:else if row.kind === "unknown"}
                        <button type="button" class="pill" on:click={discovery.read}>{words.retry}</button>
                    {/if}
                </div>
                {#if row.kind === "on"}
                    <button type="button" class="foot" data-testid="shareSeeDiscover" on:click={actions.seeOnDiscover}
                        >{words.seeIt}<span class="turn"><IconArrowUpRight font-size="17" /></span></button
                    >
                {:else if row.kind === "notListed"}
                    <button type="button" class="foot" data-testid="shareSeeWhy" on:click={() => go("why")}
                        >{words.seeWhy}<span class="turn"><IconArrowRight font-size="17" /></span></button
                    >
                {/if}
            </div>
            {#if $discovery.problem && row.kind !== "unknown" && !$discovery.delayed}
                <p class="note bad" role="alert">{$discovery.problem}</p>
            {/if}
            <!-- The Showcase's row goes here, only where the universe has one -->

            {#if rowTeam}
                {@const copy = rowTeam.copy}
                {@const shownTeam = rowTeam}
                <div class="place" data-testid="shareLibrary">
                    <div class="line">
                        <button type="button" class="press inner" on:click={() => openTeam(shownTeam.id)}>
                            <span class="ico letter" aria-hidden="true"
                                >{[...shownTeam.name][0]?.toUpperCase() ?? ""}</span
                            >
                            <span class="tx">
                                <b><bdi>{fill(words.library, { team: shownTeam.name })}</bdi></b>
                                {#if !copy}<small>{words.membersOnly}</small>
                                {:else if behind({ ...shownTeam, copy }, model.publication, model.latest)}<small
                                        class="amber"><span class="dot" />{words.olderVersion}</small
                                    >
                                {:else}<small class="green"><span class="dot" />{words.inLibrary}</small>{/if}
                            </span>
                            {#if copy}<span class="turn"><IconChevronRight font-size="20" /></span>{/if}
                        </button>
                        {#if !copy}
                            <button
                                type="button"
                                class="pill"
                                data-testid="shareLibraryAdd"
                                on:click={() => openTeam(shownTeam.id)}>{words.add}</button
                            >
                        {/if}
                    </div>
                </div>
            {:else if $teams.state === "failed"}
                <!-- Not read is not "none": the row says so instead of going away -->
                <div class="place" data-testid="shareLibraryUnknown">
                    <div class="line bare">
                        <span class="ico"><IconUsers font-size="21" /></span>
                        <span class="tx"><b>{words.libraries}</b><small>{words.unknown}</small></span>
                        <button type="button" class="pill" on:click={teams.load}>{words.retry}</button>
                    </div>
                    <!-- What is already known to have failed stays said while the rest is unknown -->
                    {#each Object.entries($teams.refused) as [id, code] (id)}
                        <small class="bad" role="alert" data-testid="shareLibraryRefused"
                            >{fill(words.theLibrary, { team: $teams.names[id] })}: {reason(
                                code,
                                $teams.names[id],
                                true
                            )}</small
                        >
                    {/each}
                </div>
            {/if}
        {/if}
    {:else}
        <div class="head">
            {#if page !== "stop"}
                <button type="button" class="icon turn" data-back aria-label={words.back} on:click={back}>
                    <IconChevronLeft font-size="22" />
                </button>
                <b>
                    {#if page === "who"}{words.whoTitle}
                    {:else if page === "discoverAdd"}{words.addTitle}
                    {:else if page === "library" && team}<bdi
                            >{fill(team.copy ? words.library : words.addTo, { team: team.name })}</bdi
                        >
                    {:else}{words.discover}{/if}
                </b>
            {/if}
        </div>

        {#if page === "who"}
            <div class="choices" role="radiogroup" aria-label={words.whoTitle}>
                {#if model.inItsChat}
                    <button
                        type="button"
                        role="radio"
                        class="option"
                        aria-checked={shownScope === "me"}
                        disabled={model.busy}
                        data-testid="artifactOpenMe"
                        on:click={() => choose("me")}
                    >
                        <span class="tx"
                            ><b>{offTitle}</b>{#if offHelp}<small>{offHelp}</small>{/if}</span
                        >
                        <i class="radio" />
                    </button>
                    <button
                        type="button"
                        role="radio"
                        class="option"
                        aria-checked={shownScope === "chat"}
                        disabled={model.busy}
                        data-testid="artifactOpenChat"
                        on:click={() => choose("chat")}
                    >
                        <span class="tx"
                            ><b>{words.peopleHere}</b>{#if model.peopleHere.length}<small
                                    data-testid="artifactOpenChatPeople">{model.peopleHere.join(", ")}</small
                                >{/if}</span
                        >
                        <i class="radio" />
                    </button>
                {:else}
                    <button
                        type="button"
                        role="radio"
                        class="option"
                        aria-checked={shownScope !== "link" && shownScope !== "public"}
                        disabled={model.busy}
                        data-testid="artifactOpenChat"
                        on:click={() => choose("me")}
                    >
                        <span class="tx" data-testid="artifactOpenJustYou">
                            <b>{offTitle}</b>
                            {#if !stop.link && !stop.keeps.length && shownScope === "chat"}
                                <!-- Kept with its chat, not only to its owner: only said where it stays -->
                                {#if model.justYouHelp}<small>{model.justYouHelp}</small>{/if}
                            {:else if offHelp}<small>{offHelp}</small>{/if}
                        </span>
                        <i class="radio" />
                    </button>
                {/if}
                <button
                    type="button"
                    role="radio"
                    class="option"
                    aria-checked={shownScope === "link" || shownScope === "public"}
                    disabled={model.busy || (!model.linkOpens && !!$discovery.pending)}
                    data-testid="artifactOpenLink"
                    on:click={() => choose("link")}
                >
                    <span class="tx"
                        ><b>{words.anyone}</b><small>{model.linkOpens ? words.noSignIn : words.publishes}</small></span
                    >
                    <i class="radio" />
                </button>
            </div>
            {#if row.kind === "off"}
                <p class="calm"><IconCompass font-size="18" /><span>{words.findHint}</span></p>
            {/if}
        {:else if page === "stop"}
            <div class="ask" role="alertdialog" aria-label={fill(words.stopTitle, { title: model.title })}>
                <b class="question"><bdi>{fill(words.stopTitle, { title: model.title })}</bdi></b>
                <ul data-testid="shareStopList">
                    {#if stop.link}<li><IconLinkOff font-size="18" /><span>{words.stopLink}</span></li>{/if}
                    {#if stop.discover}<li><IconCompassOff font-size="18" /><span>{words.stopDiscover}</span></li>{/if}
                    {#each stop.keeps as keeper (keeper.id)}
                        <li><IconUsers font-size="18" /><span>{fill(words.stopKeeps, { team: keeper.name })}</span></li>
                    {/each}
                    {#if $teams.state === "failed"}
                        <!-- Not read is not "none" -->
                        <li><IconUsers font-size="18" /><span>{words.stopMayKeep}</span></li>
                    {/if}
                </ul>
                <!-- Not before the Libraries have answered, also after a write to one: what stays is part of what is being
                     agreed to. Nor while a Discover choice is still saving, which could not be turned off until it had landed -->
                <button
                    type="button"
                    class="go full"
                    disabled={stopping || $teams.state === "loading" || !!$teams.pending || !!$discovery.pending}
                    data-testid="shareStopYes"
                    on:click={stopNow}
                    >{#if stopping || $teams.state === "loading" || $teams.pending || $discovery.pending}<IconLoader
                            font-size="18"
                            class="spin"
                        />{/if}{words.stopSharing}</button
                >
                <button
                    type="button"
                    class="quiet"
                    data-back
                    disabled={stopping}
                    data-testid="shareStopKeep"
                    on:click={back}>{words.keepSharing}</button
                >
            </div>
        {:else if page === "discoverAdd"}
            <!-- The picture Discover will really use: one a person uploaded is not used there -->
            {#key model.id + ":" + model.pictureVersion + ":" + model.sharedChoices}
                <SharePicture
                    id={model.id}
                    version={model.pictureVersion}
                    title={model.pictureVersion === model.shownVersion ? model.title : ""}
                    credit={model.credit}
                    chat={model.chat}
                    forDiscover
                    onSaved={actions.pictureSaved}
                />
            {/key}
            <p class="note">{words.addExplain}</p>
            {#if model.publication.kind !== "published"}
                <p class="note">{words.alsoPublishes}</p>
            {/if}
            {#if model.publication.kind !== "published" && !model.isLatest}
                <button type="button" class="go full" on:click={actions.backToLatest}
                    >{$LL.chat.artifacts.backToLatest()}</button
                >
            {:else}
                <button
                    type="button"
                    class="go full"
                    disabled={model.busy || !status || !!$discovery.pending}
                    data-testid="discoverConfirm"
                    on:click={list}>{words.showIt}</button
                >
            {/if}
        {:else if page === "discover" && status}
            {#if row.kind === "on"}
                <p class="calm good">
                    <IconCheck font-size="18" /><span
                        >{status.listedAt
                            ? fill(words.onSince, { when: day(status.listedAt) })
                            : words.onDiscover}</span
                    >
                </p>
                <button type="button" class="go full" data-testid="shareSeeDiscoverBig" on:click={actions.seeOnDiscover}
                    >{words.seeIt}<span class="turn"><IconArrowUpRight font-size="18" /></span></button
                >
            {:else if row.kind === "checking"}
                <p class="calm blue">
                    <span class="dot" /><span>{row.slow ? words.checkingLong : words.checkingLink}</span>
                </p>
            {/if}
            {#if $discovery.shelves.length}
                <div class="label">
                    {status.shelf.lock || status.shelf.maker.state === "shelf" ? words.categoryYours : words.category}
                </div>
                <div class="chips" role="radiogroup" aria-label={words.categoryYours}>
                    {#each $discovery.shelves.filter((shelf) => shelf.id !== "new") as shelf (shelf.id)}
                        <button
                            type="button"
                            role="radio"
                            class="chip"
                            aria-checked={selectedShelf === shelf.id}
                            disabled={!!status.shelf.lock || !!$discovery.pending || model.busy}
                            data-testid="shareShelf-{shelf.id}"
                            on:click={() => discovery.save({ shelf: shelf.id })}
                        >
                            {#if selectedShelf === shelf.id}<IconCheck font-size="16" />{/if}{shelf.label[language]}
                        </button>
                    {/each}
                </div>
                {#if status.shelf.lock}<p class="note">{gallery.locked}</p>{/if}
            {:else if $discovery.shelvesFailed}
                <button type="button" class="quiet" on:click={discovery.shelves}>{gallery.retryShelves}</button>
            {/if}
            {#if $discovery.problem}<p class="note bad" role="alert">{$discovery.problem}</p>{/if}
            <button
                type="button"
                class="quiet red"
                disabled={!!$discovery.pending || model.busy}
                data-testid="discoverRemove"
                on:click={takeOff}>{words.takeOff}</button
            >
        {:else if page === "why" && !status}
            <!-- "See why" opens straight here, so this page says for itself that it is reading, or could not -->
            {#if row.kind === "unknown" && !retrying}
                <p class="note bad" role="alert">{words.unknown}</p>
                <button type="button" class="quiet" data-testid="shareWhyRetry" on:click={readAgain}
                    >{words.retry}</button
                >
            {:else}
                <p class="note" data-testid="shareWhyLoading"><IconLoader font-size="18" class="spin" /></p>
            {/if}
        {:else if page === "why" && status && why}
            <div class="why" data-testid="shareWhy" data-why={why.kind} data-review={review?.state}>
                {#if review?.state === "asked"}
                    <b class="why-title"><IconClock font-size="20" />{words.reviewTitle}</b>
                    <p>{askedLine(review.at)}</p>
                {:else if review?.state === "kept_off"}
                    <b class="why-title"><IconUserCheck font-size="20" />{words.staysOff}</b>
                    <p>{keptOffText}</p>
                {:else if ruleText}
                    <b class="why-title"><IconAlertTriangle font-size="20" />{ruleText[0]}</b>
                    <p>{ruleText[1]}</p>
                {:else if why.kind === "secret"}
                    <b class="why-title"><IconKey font-size="20" />{words.secretTitle}</b>
                    <p>{words.secretBody}</p>
                {:else if why.kind === "held"}
                    <b class="why-title"><IconLock font-size="20" />{gallery.restricted}</b>
                    <p>{status.reason?.[language] ?? ""}</p>
                {:else}
                    <b class="why-title"
                        ><IconAlertTriangle font-size="20" />{status.state === "needs_changes"
                            ? gallery.needs
                            : words.notListed}</b
                    >
                    {#if status.reason}<p>{status.reason[language]}</p>{/if}
                {/if}
            </div>
            {#if review?.state === "asked"}
                <p class="calm"><IconRefresh font-size="18" /><span>{words.noNeedToWait}</span></p>
            {/if}
            {#if model.linkOpens && why.kind !== "secret"}
                <p class="calm"><IconLink font-size="18" /><span>{words.works}</span></p>
            {/if}
            {#if why.kind === "held"}
                {#if status.itemId}
                    <button
                        type="button"
                        class="go full"
                        disabled={!!$discovery.pending || $discovery.requested || model.busy}
                        data-testid="shareReview"
                        on:click={askReview}>{$discovery.requested ? gallery.requested : gallery.review}</button
                    >
                {/if}
            {:else if actions.askBrick && fixable}
                {@const ask = actions.askBrick}
                {@const secret = why.kind === "secret"}
                <button
                    type="button"
                    class="go full"
                    data-testid="shareAskBrick"
                    on:click={() => ask(fixWords(secret))}
                >
                    <IconSparkles font-size="18" />{fill(secret ? words.askRemove : words.askFix, {
                        maker: model.makerName,
                    })}
                </button>
            {/if}
            {#if why.kind === "secret" && byLink}
                <button type="button" class="quiet" data-testid="shareStopForNow" on:click={stopForNow}
                    >{words.stopForNow}</button
                >
            {/if}
            {#if why.kind !== "held"}
                <div class="links">
                    {#if review?.state === "open" && status.itemId}
                        <button
                            type="button"
                            class="quiet"
                            disabled={!!$discovery.pending || model.busy}
                            data-testid="shareReview"
                            on:click={askReview}>{words.askReview}</button
                        >
                    {/if}
                    <!-- The way to stop asking for Discover without giving up the link -->
                    <button
                        type="button"
                        class="quiet"
                        disabled={!!$discovery.pending || model.busy}
                        data-testid="shareDontShow"
                        on:click={takeOff}>{words.dontShow}</button
                    >
                </div>
            {/if}
            {#if $discovery.problem}<p class="note bad" role="alert">{$discovery.problem}</p>{/if}
        {:else if page === "library" && team}
            {#if known && known.length > 1}
                <div class="chips" role="radiogroup" aria-label={words.team}>
                    {#each known as option (option.id)}
                        <button
                            type="button"
                            role="radio"
                            class="chip"
                            aria-checked={team.id === option.id}
                            disabled={!!$teams.pending}
                            on:click={() => openTeam(option.id)}><bdi>{option.name}</bdi></button
                        >
                    {/each}
                </div>
            {/if}
            {#if !team.copy}
                {#key model.id + ":" + model.shownVersion + ":" + model.sharedChoices}
                    <SharePicture
                        id={model.id}
                        version={model.shownVersion}
                        title={model.title}
                        credit={model.credit}
                        chat={model.chat}
                        still
                        onSaved={actions.pictureSaved}
                    />
                {/key}
                <div class="facts">
                    <div><IconUsers font-size="19" /><span>{fill(words.onlyMembers, { team: team.name })}</span></div>
                    <!-- An Orbit from before the panel does not update a Library with Publish: nothing says it does -->
                    {#if $teams.modern}
                        <div><IconRefresh font-size="19" /><span>{words.updatesToo}</span></div>
                    {/if}
                    <div><IconDoorExit font-size="19" /><span>{fill(words.keepsLast, { team: team.name })}</span></div>
                </div>
                {@const target = team}
                {#if $teams.refused[team.id]}
                    <p class="note bad" role="alert">{reason($teams.refused[team.id], team.name, true)}</p>
                {/if}
                {#if checkFailed}
                    <p class="note bad" role="alert">{reason(checkFailed, team.name)}</p>
                {:else if check && check.action !== "add"}
                    <p class="note" data-testid="teamCopyRefused">{reason(check.reason, team.name)}</p>
                {:else}
                    <button
                        type="button"
                        class="go full"
                        disabled={!check || !!$teams.pending}
                        data-testid="teamCopyAdd"
                        on:click={() => add(target)}
                        >{#if $teams.pending}<IconLoader font-size="18" class="spin" />{/if}{words.add}</button
                    >
                {/if}
            {:else}
                {@const copy = team.copy}
                {@const older = behind({ ...team, copy }, model.publication, model.latest)}
                {@const target = team}
                <p class="calm" class:good={!older} class:amber={older}>
                    <IconCheck font-size="18" /><span
                        >{older
                            ? words.olderVersion
                            : copy.addedAt
                            ? fill(words.inSince, { when: day(copy.addedAt) })
                            : words.inNow}</span
                    >
                </p>
                <button
                    type="button"
                    class="go full"
                    data-testid="shareSeeLibrary"
                    on:click={() => actions.seeInLibrary(target.id)}
                    >{words.seeInLibrary}<span class="turn"><IconArrowUpRight font-size="18" /></span></button
                >
                {#if $teams.modern && copy.mine && copy.follows === false}
                    <div class="keep" data-testid="shareKeep">
                        <p class="note">
                            {fill(words.hasVersionFrom, { team: team.name, when: date(copy.updatedAt) })}
                        </p>
                        <button
                            type="button"
                            class="pill wide"
                            disabled={!!$teams.pending}
                            data-testid="shareKeepUpdated"
                            on:click={() => teams.keepUpdated(target.id)}
                            >{#if $teams.pending}<IconLoader
                                    font-size="16"
                                    class="spin"
                                />{/if}{words.keepUpdated}</button
                        >
                        <small>{!byLink ? words.bringsLatest : older ? words.bringsPublished : words.bringsNext}</small>
                    </div>
                {/if}
                {#if $teams.refused[team.id]}
                    <p class="note bad" role="alert">{reason($teams.refused[team.id], team.name, true)}</p>
                {/if}
                {#if $teams.modern && copy.mine}
                    <button
                        type="button"
                        class="quiet red"
                        disabled={!!$teams.pending}
                        data-testid="shareLibraryRemove"
                        on:click={() => remove(target.id)}>{words.removeFromLibrary}</button
                    >
                {/if}
            {/if}
        {/if}
    {/if}
</div>
