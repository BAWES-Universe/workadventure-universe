<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { get } from "svelte/store";
    import { locale } from "../../../i18n/i18n-svelte";
    import { wordsFor } from "../../../i18n/dailyPublishing";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { yourArtifactsList } from "../chatArtifactsList";
    import { accountNow, loadPersonal, type Draft, type Personal, type Pin } from "./api";
    import { byDate, label, openProject, receipt, type ShareResult } from "./calendar";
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
    let error = false;
    let starting = false;
    let chatError = false;
    let ideas = false;
    let dayKey = "";
    let profile = false;
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let share: ShareResult | undefined;
    let signedIn = localUserStore.isLogged();
    // A note or a pin reason still being written. Only functions read it, so typing never reloads the view.
    let draft = false;
    // Writing left on a day when the person went to another screen.
    const drafts = new Map<string, Draft>();

    $: words = wordsFor($locale);
    $: hasTeam = signedIn && !!me?.teams.length;
    // A failed reload keeps the last good view, so only an error with nothing to show sends the person elsewhere.
    $: if (visible && tab === "library" && (!signedIn || (error && !me) || (me && !hasTeam))) tab = "yours";
    $: last = $list.artifacts[0];
    $: days = byDate(me?.days ?? []);
    $: selected = days.get(dayKey);
    $: weekly = me?.week.filter((key) => days.has(key)) ?? [];
    $: if (visible) void refresh();
    else clear();

    function clear() {
        request++;
        // Unsaved writing keeps the view it is written in, unless the person signed out.
        if (!draft || !localUserStore.isLogged()) me = undefined;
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
    }

    async function refresh() {
        clearTimeout(timer);
        const turn = ++request;
        signedIn = localUserStore.isLogged();
        error = false;
        if (!signedIn) {
            clear();
            return;
        }
        dropOtherAccount();
        const now = new Date();
        const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
        timer = setTimeout(() => {
            clear();
            if (!draft) dayKey = "";
            void refresh();
        }, midnight.getTime() - now.getTime());
        try {
            const result = await loadPersonal();
            if (turn === request) me = result;
        } catch {
            // The last good view stays, with the error beside it.
            if (turn === request) error = true;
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
    export async function shared(result: ShareResult) {
        const task = refresh();
        const turn = request;
        await task;
        if (turn === request && me) share = result;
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
</script>

<div
    class="daily"
    class:saved={savedExpanded}
    class:exclusive={tab !== "yours" || !!selected || profile || savedExpanded}
    dir={$locale.startsWith("ar") ? "rtl" : "ltr"}
>
    <nav aria-label={words.activity}>
        {#each tabs.filter((name) => (name !== "discover" || $$slots.discover) && (name !== "library" || hasTeam)) as name (name)}
            <button
                type="button"
                class:picked={tab === name}
                aria-pressed={tab === name}
                on:click={() => {
                    tab = name;
                    dayKey = "";
                    profile = false;
                    share = undefined;
                }}>{words[name]}</button
            >
        {/each}
    </nav>
    {#if share}
        {@const line = receipt(share, words)}
        <div role="status" class="receipt">
            {line.line}
            {#if line.action}<button type="button" on:click={share.open}>{line.action}</button>{/if}
        </div>
    {/if}
    {#if error && tab !== "discover"}
        <p role="alert">{words.failed} <button type="button" on:click={refresh}>{words.retry}</button></p>
    {/if}
    {#if tab === "discover"}
        <slot name="discover" />
    {:else if tab === "library"}
        {#if me && hasTeam}
            <slot name="library" />
            {#key me}<TeamActivity {me} {words} locale={$locale} {openTeamCopy} />{/key}
        {/if}
    {:else if selected && me}
        <button class="back" type="button" on:click={() => (dayKey = "")}>{words.close}</button>
        <h3>{label(selected.date, $locale, { dateStyle: "full" })}</h3>
        <DayEditor
            {words}
            day={selected}
            pins={me.pins}
            userId={me.userId}
            account={me.account}
            onNote={updateNote}
            onPins={updatePins}
            onOpen={openProject}
            onDraft={setDraft}
            kept={drafts.get(draftKey(selected.date, me.userId))}
            onKeep={keepDraft}
        />
    {:else if profile && me?.userId}
        <button class="back" type="button" on:click={() => (profile = false)}>{words.close}</button>
        <ProfilePinsPage {words} userId={me.userId} onOpen={openProject} />
    {:else}
        <slot name="saved" />
        <section class="start">
            <div class="intro">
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
                    <span>{words.recap}<b>{weekly.length.toLocaleString($locale)} {words.days}</b></span>
                </div>
            {/if}
        </section>
        {#if me}
            {#if me.days.length}
                <details class="history">
                    <summary>{words.days}</summary>
                    {#each [...me.days].reverse() as day (day.date)}
                        <button type="button" on:click={() => (dayKey = day.date)}>
                            {label(day.date, $locale, { dateStyle: "medium" })}
                            {#if day.items[0]} · <bdi>{day.items[0].title}</bdi>{/if}
                        </button>
                    {/each}
                </details>
            {/if}
            {#if me.userId && me.pins.length}
                <button class="profile" type="button" on:click={() => (profile = true)}>{words.profile}</button>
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
    .daily.saved > .start,
    .daily.saved > .history,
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
    nav {
        display: flex;
        justify-self: start;
        max-width: 100%;
        padding: 3px;
        background: #06050d;
        border: 1px solid #ffffff26;
        border-radius: 24px;
    }
    nav button {
        min-height: 32px;
        padding: 6px clamp(10px, 3vw, 18px);
        border-radius: 20px;
        background: none;
        font-weight: 600;
        color: #bbb7cb;
    }
    nav button.picked {
        background: linear-gradient(110deg, #8428ff, #4654fa);
        color: #fff;
        box-shadow: inset 0 0 0 1px #ac8aff80;
    }
    .start {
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
    .receipt {
        color: #88edc9;
    }
    .actions,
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
    .history {
        padding-inline: 12px;
        border: 1px solid #ffffff1a;
        border-radius: 16px;
        background: #ffffff08;
    }
    .history button {
        display: block;
        width: 100%;
        text-align: start;
        margin-bottom: 6px;
    }
    .back,
    .profile {
        justify-self: start;
    }
</style>
