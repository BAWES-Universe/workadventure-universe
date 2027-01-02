<script lang="ts">
    // Over an open creation that is on Discover: one tap stars it, beside what everyone sees of it. An older Orbit counts
    // no stars, so it gets no bar and the star stays in the menu.
    import { onDestroy } from "svelte";
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discover";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import type { Detail } from "../../../common/Discover";
    import { getListedArtifact, setStar, type DiscoverCard } from "./api";
    import { applyStar, onStar, starChanged } from "./model";
    import { counted } from "./count";
    import { signIn } from "./target";
    import { IconEye, IconStar, IconStarFilled } from "@wa-icons";

    export let id: string;
    export let version: number;

    // Long enough to read one line and press Undo, and then the room goes back to the page
    const NOTE_MS = 8000;
    let card: DiscoverCard | undefined;
    let place: Detail["place"];
    let busy = false;
    let failed = false;
    let prompt = false;
    let note: { private: boolean } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let turn = 0;
    $: words = discoverWords($locale);
    $: lang = $locale.startsWith("ar") ? ("ar" as const) : ("en" as const);
    $: on = !!card?.starred && !!card.starCounted;
    $: void read(id, version);

    function quiet() {
        note = undefined;
        if (timer) clearTimeout(timer);
        timer = undefined;
    }
    async function read(subject: string, shown: number) {
        const request = ++turn;
        card = undefined;
        place = undefined;
        prompt = false;
        failed = false;
        quiet();
        try {
            const detail = await getListedArtifact(subject);
            const { item } = detail;
            if (request !== turn || item.version !== shown || item.subjectId !== subject || item.kind !== "artifact")
                return;
            if (item.starCounted === undefined || item.own) return;
            card = item;
            place = detail.place;
        } catch {
            // Not on Discover, or it could not be asked: the page is shown without the bar
        }
    }
    onDestroy(
        onStar((kind, subjectId, star) => {
            if (!card || card.kind !== kind || card.subjectId !== subjectId) return;
            applyStar(card, star);
            card = card;
            // The star went through somewhere else on the screen: an earlier failure here is old
            failed = false;
            if (!star.starred) quiet();
        })
    );
    onDestroy(() => {
        turn++;
        quiet();
    });

    async function save(starred: boolean, count: boolean, undo = false) {
        if (!card || busy) return;
        prompt = !localUserStore.isLogged();
        if (prompt) return;
        busy = true;
        failed = false;
        const changed = card;
        const was = changed.starred;
        try {
            const result = await setStar(changed, starred, count);
            if (result.starred !== starred) throw new Error("Refused");
            starChanged(changed.kind, changed.subjectId, result);
            if (card !== changed) return;
            quiet();
            if (result.starCounted && !undo) {
                note = { private: was };
                timer = setTimeout(quiet, NOTE_MS);
            }
        } catch {
            if (card === changed) failed = true;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- A second tap returns until this one is answered.
            busy = false;
        }
    }
</script>

{#if card}
    <div class="open-bar ph-no-capture" dir={lang === "ar" ? "rtl" : "ltr"} data-testid="discoverOpenBar">
        <button
            type="button"
            class="star"
            class:on
            aria-pressed={on}
            disabled={busy}
            data-testid="discoverOpenStar"
            on:click={() => save(!on, !on)}
        >
            {#if on}<IconStarFilled font-size="18" />{words.starred}{:else}<IconStar font-size="18" />{words.star}{/if}
            {#if card.stars !== undefined}<b
                    aria-label={counted(words.starsCount, card.stars, $locale)}
                    title={counted(words.starsCount, card.stars, $locale)}>{card.stars.toLocaleString($locale)}</b
                >{/if}
        </button>
        <span class="say">
            {#if card.opened !== undefined}
                <strong
                    role="img"
                    aria-label={counted(words.openedCount, card.opened, $locale)}
                    title={counted(words.openedCount, card.opened, $locale)}
                    ><IconEye font-size="19" />{card.opened.toLocaleString($locale)}</strong
                >
            {/if}
            {#if place}
                <small data-testid="discoverPlace"
                    >{words.placeIn
                        .replace("{rank}", () => place?.rank.toLocaleString($locale) ?? "")
                        .replace("{category}", () => place?.label[lang] ?? "")}</small
                >
            {/if}
        </span>
    </div>
    {#if note}
        <div class="open-note" role="status" dir={lang === "ar" ? "rtl" : "ltr"} data-testid="discoverPublicNote">
            <span>{words.publicStar}</span>
            <!-- Back to what was there: a private star stays in Starred, uncounted -->
            <button type="button" disabled={busy} on:click={() => save(!!note?.private, false, true)}
                >{words.undo}</button
            >
        </div>
    {/if}
    {#if prompt}
        <div class="open-note" dir={lang === "ar" ? "rtl" : "ltr"}>
            <button type="button" data-testid="discoverSignIn" on:click={signIn}>{words.signIn}</button>
        </div>
    {:else if failed}
        <div class="open-note" role="alert" dir={lang === "ar" ? "rtl" : "ltr"}>{words.offline}</div>
    {/if}
{/if}

<style>
    .open-bar,
    .open-note {
        display: flex;
        align-items: center;
        gap: 12px;
        color: #fff;
        font-size: 14px;
        line-height: 1.35;
        border-bottom: 1px solid #ffffff1a;
    }
    .open-bar {
        gap: 10px;
        padding: 8px 14px;
        background: #14111f;
    }
    .open-note {
        justify-content: space-between;
        padding: 8px 16px;
        background: #1d1830;
        color: #e6e1f2;
        font-size: 13px;
    }
    button {
        font: inherit;
        cursor: pointer;
        margin: 0;
    }
    button:disabled {
        opacity: 0.6;
        cursor: default;
    }
    button:focus-visible {
        outline: 2px solid #dac4ff;
        outline-offset: 1px;
    }
    .star {
        display: inline-flex;
        flex: none;
        align-items: center;
        gap: 7px;
        min-height: 44px;
        padding: 0 15px;
        border-radius: 24px;
        font-weight: 650;
        color: #fff;
        background: #ffffff14;
        border: 1px solid #ffffff2e;
    }
    .star b {
        padding-inline-start: 8px;
        border-inline-start: 1px solid #ffffff33;
    }
    .star.on {
        background: #f5c5421f;
        border-color: #f5c54280;
    }
    .star.on :global(svg) {
        color: #f5c542;
    }
    .say {
        display: flex;
        flex: 1;
        flex-wrap: wrap;
        align-items: center;
        gap: 2px 10px;
        min-width: 0;
    }
    .say strong {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-weight: 650;
    }
    .say strong :global(svg) {
        color: #b9b2cc;
    }
    .say small {
        font-size: 12.5px;
        color: #d0c4ff;
    }
    .open-note button {
        flex: none;
        min-height: 32px;
        padding: 0;
        border: 0;
        background: none;
        color: #d7c7ff;
        font-weight: 650;
    }
</style>
