<script lang="ts">
    import { onDestroy, onMount, tick } from "svelte";
    import { get } from "svelte/store";
    import { locale } from "../../../i18n/i18n-svelte";
    import { wordsFor } from "../../../i18n/dailyPublishing";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { yourArtifactsList } from "../chatArtifactsList";
    import PageBar from "../Discover/PageBar.svelte";
    import { focusWayBack, intoTop, keepPlace } from "../Discover/top";
    import { yoursRequest } from "../Discover/Saved/navigation";
    import { accountNow, loadPersonal, type Draft, type Personal, type Pin } from "./api";
    import { byDate, dayDone, label, monthGrid, moveMonth, openProject, receipt, type ShareResult } from "./calendar";
    import DayEditor from "./DayEditor.svelte";
    import TeamActivity from "./TeamActivity.svelte";
    import ProfilePinsPage from "./ProfilePinsPage.svelte";

    export let visible: boolean;
    export let openTeamCopy: ((teamId: string, copyId: string, version: number) => void) | undefined = undefined;
    const list = yourArtifactsList();
    const tabs = ["discover", "library", "yours"] as const;
    export let tab: (typeof tabs)[number] = "yours";
    export let savedExpanded = false;
    let me: Personal | undefined;
    // Library is for a team's members only. Until the server has said so for this opening it is not offered at all (a visitor, a
    // person with no team, an answer that failed or has not come yet), and it is gone once the server says they are in none.
    let access: "unknown" | "member" | "none" = "unknown";
    let error = false;
    let starting = false;
    let chatError = false;
    let ideas = false;
    let dayKey = "";
    let month = "";
    let profile = false;
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let share: { result: ShareResult; earned: boolean } | undefined;
    let signedIn = localUserStore.isLogged();
    // A note or a pin reason still being written. Only functions read it, so typing never reloads the view.
    let draft = false;
    // Writing left on a day when the person went to another screen.
    const drafts = new Map<string, Draft>();

    $: words = wordsFor($locale);
    $: last = $list.artifacts[0];
    $: days = byDate(me?.days ?? []);
    $: selected = days.get(dayKey);
    $: done = me && dayDone(me);
    $: current = month || me?.today.slice(0, 7) || "";
    $: dates = current ? monthGrid(current) : [];
    $: first = me?.days[0]?.date.slice(0, 7);
    $: weekly = me?.week.filter((key) => days.has(key)) ?? [];
    // First: closing the window forgets who the person is for Library, and the two lines after it must see that in the same turn.
    $: if (visible) void refresh();
    else clear();
    $: shown = tabs.filter(
        (name) => (name !== "discover" || $$slots.discover) && (name !== "library" || access === "member")
    );
    $: if (access === "none" && tab === "library") leaveLibrary();

    function leaveLibrary() {
        tab = "yours";
        dayKey = "";
        profile = false;
        share = undefined;
    }

    function clear() {
        request++;
        // Unsaved writing keeps the view it is written in, unless the person signed out. Library is asked about afresh.
        if (!draft || !localUserStore.isLogged()) me = undefined;
        access = "unknown";
        share = undefined;
        clearTimeout(timer);
        if (!localUserStore.isLogged()) drafts.clear();
    }
    function draftKey(date: string, owner: string | undefined) {
        return JSON.stringify([owner, date]);
    }
    function keepDraft(date: string, owner: string | undefined, value: Draft | undefined) {
        if (value && localUserStore.isLogged()) drafts.set(draftKey(date, owner), value);
        else drafts.delete(draftKey(date, owner));
    }
    function setDraft(value: boolean) {
        draft = value;
    }

    // Another tab signed in as someone else: the view in hand is not theirs to read or to save.
    function dropOtherAccount() {
        if (!me?.account || me.account === accountNow()) return;
        me = undefined;
        share = undefined;
        draft = false;
        // Nor is the Library: it comes down until the new account is answered for, then starts afresh
        access = "unknown";
    }

    // A reload keeps the last view, Library included, while it runs and if it fails: nothing half done is lost. Closing the
    // window forgets the answer, and an answer that says they are in no team takes Library away.
    async function refresh() {
        clearTimeout(timer);
        const turn = ++request;
        signedIn = localUserStore.isLogged();
        error = false;
        if (!signedIn) {
            clear();
            access = "none";
            return;
        }
        dropOtherAccount();
        const now = new Date();
        const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
        timer = setTimeout(() => {
            clear();
            if (!draft) {
                month = "";
                dayKey = "";
            }
            void refresh();
        }, midnight.getTime() - now.getTime());
        try {
            const result = await loadPersonal();
            if (turn === request) {
                me = result;
                access = result.teams.length ? "member" : "none";
            }
        } catch {
            // The last good view stays, with the error beside it. Library is not offered to someone never confirmed.
            if (turn === request) {
                error = true;
                if (access !== "member") access = "none";
            }
        }
    }
    function focus() {
        // The last answer stays while a newer one is read: the team's work is read again when it arrives.
        if (visible && !document.hidden) void refresh();
    }
    onMount(() => {
        document.addEventListener("visibilitychange", focus);
        window.addEventListener("focus", focus);
        return () => {
            document.removeEventListener("visibilitychange", focus);
            window.removeEventListener("focus", focus);
        };
    });
    onDestroy(clear);

    // Library and Discover own their destination and focusing the selected card.
    // Only a publish response for the current local day may announce completion.
    export async function shared(result: ShareResult, creditedDate?: string) {
        const task = refresh();
        const turn = request;
        await task;
        if (turn === request && me) share = { result, earned: creditedDate === me.today && dayDone(me) };
    }

    async function continueWithBrick() {
        if (starting) return;
        starting = true;
        chatError = false;
        try {
            const { openBrickChat } = await import("../../Chat/Bricks/BrickChat");
            if (!signedIn) {
                const { GUEST_BRICK_ID } = await import("../../Chat/Bricks/GuestBrick");
                await openBrickChat(GUEST_BRICK_ID);
                return;
            }
            const { loadMyBricks, myBricksStore } = await import("../../Chat/Bricks/MyBricksStore");
            if (!get(myBricksStore)) await loadMyBricks();
            const bricks = get(myBricksStore)?.filter((brick) => brick.enabled);
            const brick =
                bricks?.find((b) => b.name === last?.makerName) ?? bricks?.find((b) => b.isDefault) ?? bricks?.[0];
            if (!brick) throw new Error("No Brick");
            if (last) {
                const { fetchArtifact } = await import("../ArtifactApi");
                const { artifact } = await fetchArtifact(last.id, undefined);
                if (!visible || artifact.id !== last?.id) return;
                openProject({ artifactId: artifact.id, ...artifact });
            }
            if (!(await openBrickChat(brick.id))) chatError = true;
        } catch {
            chatError = true;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- further clicks return while this request is in flight.
            starting = false;
        }
    }
    function updateNote(date: string, note: string) {
        if (me) me.days = me.days.map((day) => (day.date === date ? { ...day, note } : day));
    }
    function updatePins(pins: Pin[]) {
        if (me) me.pins = pins;
    }
    // A day and your pinned work are pages: back returns to where they were opened from
    let root: HTMLElement;
    let place: (() => void) | undefined;
    function openPage(key: string) {
        place = keepPlace(root);
        dayKey = key;
        profile = !key;
        void tick().then(() => {
            const list = root?.closest(".list");
            if (list) list.scrollTop = 0;
        });
        focusWayBack(root);
    }
    function closePage() {
        dayKey = "";
        profile = false;
        place?.();
    }
    function showDay(key: string) {
        if (days.has(key)) openPage(key);
    }
    // "Your page" asks for the page itself, not for a day or pinned work that was open over it
    onDestroy(
        yoursRequest.subscribe((asked) => {
            if (!asked) return;
            dayKey = "";
            profile = false;
            share = undefined;
        })
    );
</script>

<div
    class="daily"
    class:saved={savedExpanded}
    class:exclusive={tab !== "yours" || !!selected || profile || savedExpanded}
    dir={$locale.startsWith("ar") ? "rtl" : "ltr"}
    bind:this={root}
>
    <!-- The tabs are the window's title, so they are moved into its bar -->
    <div class="tabs-home">
        <nav aria-label={words.activity} use:intoTop={"tabs"}>
            {#each shown as name (name)}
                <button
                    type="button"
                    class:picked={tab === name}
                    aria-current={tab === name ? "page" : undefined}
                    on:click={() => {
                        tab = name;
                        dayKey = "";
                        profile = false;
                        share = undefined;
                    }}>{words[name]}</button
                >
            {/each}
        </nav>
    </div>
    {#if share}
        {@const line = receipt(share.result, share.earned, words)}
        <div role="status" class="receipt">
            {line.line}
            {#if line.action}<button type="button" on:click={share.result.open}>{line.action}</button>{/if}
        </div>
    {/if}
    {#if error && tab !== "discover"}
        <p role="alert">{words.failed} <button type="button" on:click={refresh}>{words.retry}</button></p>
    {/if}
    {#if tab === "discover"}
        <slot name="discover" />
    {:else if tab === "library"}
        {#if access === "member"}
            <slot name="library" />
            {#if me}{#key me}<TeamActivity {me} {words} locale={$locale} {openTeamCopy} />{/key}{/if}
        {/if}
    {:else if selected && me}
        <PageBar
            back={closePage}
            name={label(selected.date, $locale, { weekday: "long", day: "numeric", month: "short" })}
        />
        <DayEditor
            {words}
            day={selected}
            pins={me.pins}
            account={me.account}
            onNote={updateNote}
            onPins={updatePins}
            onOpen={openProject}
            onDraft={setDraft}
            kept={drafts.get(draftKey(selected.date, me.account))}
            onKeep={keepDraft}
        />
    {:else if profile && me?.userId}
        <PageBar back={closePage} name={words.profile} />
        <ProfilePinsPage {words} userId={me.userId} onOpen={openProject} />
    {:else}
        <slot name="saved" />
        <section class="quest">
            <div class="intro">
                <strong class:earned={done} role="status">{done ? "✓ " + words.done : words.today}</strong>
                {#if last}
                    <h3 dir="auto">{last.title}</h3>
                    <p>{words.change}</p>
                {:else if ideas}<p>{words.idea}</p>{/if}
                {#if !signedIn}<p>{words.signedOut}</p>{/if}
            </div>
            <div class="actions">
                <button class="primary" type="button" disabled={starting} on:click={continueWithBrick}
                    >{last ? words.continue : words.make}</button
                >
                {#if !last}<button type="button" aria-expanded={ideas} on:click={() => (ideas = !ideas)}
                        >{words.ideas}</button
                    >{/if}
            </div>
            {#if chatError}<p role="alert">{words.brickUnavailable}</p>{/if}
            {#if me}
                <div class="recap">
                    <span
                        >{words.recap}<b
                            >{weekly.length.toLocaleString($locale)}
                            {new Intl.PluralRules($locale).select(weekly.length) === "one" ? words.day : words.days}</b
                        ></span
                    >
                    <span>{words.streak}<b>{me.streak.toLocaleString($locale)}</b></span>
                    {#if me.points !== null}<span>{words.points}<b>{me.points.toLocaleString($locale)}</b></span>{/if}
                </div>
            {/if}
        </section>
        {#if me && current}
            <details class="calendar" open={done}>
                <summary>{words.private}</summary>
                <div class="bar">
                    <button
                        type="button"
                        disabled={!first || current <= first}
                        aria-label={words.previous}
                        on:click={() => (month = moveMonth(current, -1))}>‹</button
                    >
                    <b>{label(current + "-01", $locale, { month: "long", year: "numeric" })}</b>
                    <button
                        type="button"
                        disabled={current >= me.today.slice(0, 7)}
                        aria-label={words.next}
                        on:click={() => (month = moveMonth(current, 1))}>›</button
                    >
                </div>
                <div class="grid">
                    {#each me.week as weekDay (weekDay)}
                        <span>{label(weekDay, $locale, { weekday: "narrow" })}</span>
                    {/each}
                    {#each dates as key, index (key || index)}
                        {@const day = days.get(key)}
                        {@const item = day?.items[0]}
                        {#if key}
                            <button
                                type="button"
                                class:published={!!day}
                                class:today={key === me.today}
                                class:page={item?.kind === "page"}
                                class:document={item?.kind === "markdown"}
                                class:picture={item?.kind === "svg"}
                                aria-current={key === me.today ? "date" : undefined}
                                aria-label={label(key, $locale, { dateStyle: "long" }) +
                                    (item ? " · " + item.title : "")}
                                disabled={!day}
                                on:click={() => showDay(key)}
                            >
                                {#if item}<b aria-hidden="true" dir="auto">{Array.from(item.title.trim())[0] ?? "✓"}</b
                                    >{/if}
                                <small>{Number(key.slice(-2)).toLocaleString($locale)}</small>
                            </button>
                        {:else}<span />{/if}
                    {/each}
                </div>
            </details>
            {#if me.userId && me.pins.length}
                <button class="profile" type="button" on:click={() => openPage("")}>{words.profile}</button>
            {/if}
        {/if}
    {/if}
</div>

<style>
    .daily {
        display: grid;
        gap: 10px;
        flex: none;
        color: white;
        line-height: 1.4;
        min-width: 0;
        font-size: 14px;
        overflow-wrap: anywhere;
    }
    .daily.saved > .quest,
    .daily.saved > .calendar,
    .daily.saved > .profile,
    .daily.exclusive ~ :global(*) {
        display: none;
    }
    button,
    summary {
        font: inherit;
        color: inherit;
        cursor: pointer;
    }
    button {
        background: #ffffff0d;
        border: 0;
        border-radius: 12px;
        min-height: 42px;
        padding: 8px 12px;
        margin: 0;
    }
    button:hover:not(:disabled) {
        background-color: #ffffff1a;
    }
    button:focus-visible,
    summary:focus-visible {
        outline: 2px solid #d1c2ff;
        outline-offset: 1px;
    }
    .tabs-home {
        display: contents;
    }
    nav {
        display: flex;
        flex: 1;
        gap: 26px;
        min-width: 0;
        overflow-x: auto;
        scrollbar-width: none;
    }
    nav button {
        position: relative;
        flex: none;
        height: 100%;
        padding: 0;
        border-radius: 0;
        background: none;
        font-size: 21px;
        font-weight: 700;
        letter-spacing: -0.01em;
        color: #9b95ae;
    }
    nav button:hover:not(:disabled) {
        background: none;
        color: #fff;
    }
    nav button.picked {
        color: #fff;
    }
    nav button.picked::after {
        content: "";
        position: absolute;
        inset-inline: 0;
        bottom: 0;
        height: 4px;
        border-radius: 4px 4px 0 0;
        background: linear-gradient(100deg, #9b4dff, #5a68ff);
    }
    nav button:focus-visible {
        outline-offset: -4px;
    }
    @container (max-width: 360px) {
        nav {
            gap: 18px;
        }
    }
    .quest {
        border: 1px solid #a78bfa40;
        padding: 16px;
        background: radial-gradient(ellipse at top right, #6436be42, transparent 70%), #171427;
        border-radius: 18px;
    }
    h3 {
        font-size: 17px;
        font-weight: 650;
        margin: 6px 0 0;
        line-height: 1.35;
    }
    p {
        margin: 4px 0;
        color: #c6c0d9;
        font-size: 13px;
    }
    strong {
        color: #cdbaff;
        font-size: 13px;
    }
    strong.earned,
    .receipt {
        color: #88edc9;
    }
    .actions,
    .bar,
    .receipt {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        justify-content: space-between;
    }
    .actions {
        margin-top: 12px;
        justify-content: flex-start;
    }
    .primary {
        background: linear-gradient(120deg, #802bec, #4156e7);
        font-weight: 600;
    }
    button:disabled {
        opacity: 0.44;
        cursor: default;
    }
    .recap {
        border-top: 1px solid #ffffff1a;
        margin-top: 14px;
        padding-top: 12px;
        display: flex;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        font-size: 12px;
        color: #c5c2d7;
    }
    .recap b {
        display: block;
        color: white;
        font-size: 14px;
    }
    summary {
        padding: 12px 0;
        font-weight: 600;
    }
    .calendar {
        padding-inline: 12px;
        border: 1px solid #ffffff1a;
        border-radius: 16px;
        background: #ffffff08;
    }
    .bar button {
        font-size: 23px;
        line-height: 1;
    }
    .grid {
        display: grid;
        grid-template-columns: repeat(7, minmax(0, 1fr));
        gap: 4px;
        text-align: center;
        font-size: 12px;
        margin: 8px 0 12px;
        color: #dad5ea;
    }
    .grid button {
        min-height: 32px;
        aspect-ratio: 1;
        width: 100%;
        max-height: 54px;
        padding: 0;
        border-radius: 8px;
        position: relative;
    }
    .grid button:disabled {
        opacity: 1;
        color: #978fa9;
    }
    .grid button.published {
        color: white;
        background: linear-gradient(145deg, #8e58ec, #4920a5);
    }
    .grid button.page {
        background: linear-gradient(145deg, #357df4, #2044a2);
    }
    .grid button.document {
        background: linear-gradient(145deg, #119580, #07574c);
    }
    .grid button.picture {
        background: linear-gradient(145deg, #dc497c, #882453);
    }
    .grid button.today {
        box-shadow: inset 0 0 0 2px #c8b4ff;
    }
    .grid b {
        position: absolute;
        inset-inline-start: 14%;
        top: 4%;
        font-size: 15px;
    }
    .grid b + small {
        position: absolute;
        inset-inline-end: 12%;
        bottom: 4%;
    }
    @media (prefers-reduced-motion: no-preference) {
        .grid button.today.published {
            animation: arrive 0.32s ease-out;
        }
    }
    @keyframes arrive {
        from {
            opacity: 0;
            transform: translateY(-18px) scale(1.15);
        }
        to {
            opacity: 1;
            transform: none;
        }
    }
    .profile {
        justify-self: start;
    }
</style>
