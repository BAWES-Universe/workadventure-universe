<script lang="ts">
    import { onDestroy } from "svelte";
    import { get } from "svelte/store";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { showcaseWords } from "../../../i18n/showcase";
    import { libraryWords } from "../../../i18n/library";
    import type { ShowcaseWorkCoWebsite } from "../../WebRtc/CoWebsite/ShowcaseWorkCoWebsite";
    import { getShowcase, openShowcaseEntry, type ShowcaseOpened } from "../../Artifacts/Discover/Showcase/api";
    import TeamCopyStage from "../../Artifacts/Library/TeamCopyStage.svelte";
    import { artifactBadge } from "../../Artifacts/artifactBadge";
    import { artifactKindOf } from "../../Artifacts/artifactCard";
    import OpenHereRow from "../EmbedScreens/OpenHereRow.svelte";
    import OpenHereItemIcon from "../EmbedScreens/OpenHereItemIcon.svelte";
    import { IconAlertTriangle, IconLoader, IconLock } from "@wa-icons";

    export let actualCowebsite: ShowcaseWorkCoWebsite;
    export let visible: boolean;

    const { universeId, entryId } = actualCowebsite;
    const versionStore = actualCowebsite.version;
    const askedStore = actualCowebsite.asked;
    const summaryStore = actualCowebsite.summary;

    /** `gone`: not there for this person any more (taken out, or they are no longer a member). */
    let state: "opening" | "ready" | "closed" | "gone" | "offline" = "opening";
    let opened: ShowcaseOpened | undefined;
    let turn = 0;
    let shownVersion: number | null = null;
    let timesAsked = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    $: w = showcaseWords($locale);
    $: rtl = $locale.startsWith("ar");
    $: title = state === "gone" ? w.cantOpen : opened?.title ?? $summaryStore.title;
    $: badge = artifactBadge(artifactKindOf(opened?.kind ?? $summaryStore.kind), $LL);
    $: follow($versionStore, $askedStore);

    /** Another version than the one asked for, or the card tapped again while the work is not on screen: ask. */
    function follow(version: number, times: number) {
        const again = times !== timesAsked;
        timesAsked = times;
        if (version !== shownVersion || (again && state !== "ready" && state !== "opening")) void load(version);
    }

    function close() {
        clearTimeout(timer);
        opened = undefined;
    }

    function refuse() {
        close();
        state = "gone";
        // Nothing of the work stays on screen, its title included
        summaryStore.update((summary) => ({ ...summary, title: w.cantOpen, kind: "", maker: "" }));
    }

    async function load(version: number) {
        shownVersion = version;
        const request = ++turn;
        close();
        state = "opening";
        try {
            const result = await openShowcaseEntry(universeId, entryId);
            if (request !== turn) return;
            opened = result;
            state = "ready";
            summaryStore.update((summary) => ({ ...summary, title: result.title, kind: result.kind }));
            expire(result.urlExpiresAt);
        } catch (error) {
            if (request !== turn) return;
            const status = (error as { status?: number })?.status;
            if (status === 401 || status === 403 || status === 404) refuse();
            else state = "offline";
        }
    }

    /** An opening is for an hour, as a team copy's is: nothing of the members' stays on a screen left open. */
    function expire(at: string | undefined) {
        clearTimeout(timer);
        const left = at ? Date.parse(at) - Date.now() : 60 * 60_000;
        timer = setTimeout(() => {
            opened = opened && { ...opened, url: null, content: null };
            state = "closed";
        }, Math.max(0, left));
    }

    /** Coming back to the window: asked again without making a new address. If that cannot be asked, it comes down. */
    function recheck() {
        if (document.hidden || !visible || state !== "ready" || !opened) return;
        const request = turn;
        const shown = opened.version;
        void getShowcase({ universeId })
            .then((view) => {
                if (request !== turn) return;
                const rows = view ? [...view.entries, ...[...view.mine, ...view.offered].map((row) => row.item)] : [];
                // A work that can no longer be shown keeps a nameless place for its maker and the organisers
                const entry = rows.find((one) => one.entryId === entryId && one.membersOnly && !one.unavailable);
                if (!entry) refuse();
                // Through the store, so it is asked for once
                else if (entry.version !== shown) {
                    if (get(versionStore) === entry.version) void load(entry.version);
                    else versionStore.set(entry.version);
                }
            })
            .catch(() => {
                if (request !== turn) return;
                close();
                state = "offline";
            });
    }
    let wasVisible = visible;
    $: if (visible !== wasVisible) {
        wasVisible = visible;
        recheck();
    }
    onDestroy(() => {
        turn++;
        clearTimeout(timer);
    });
</script>

<svelte:window on:focus={recheck} />
<svelte:document on:visibilitychange={recheck} />

<div class="work ph-no-capture" class:hidden={!visible} data-testid="showcaseWorkPanel" dir={rtl ? "rtl" : "ltr"}>
    <OpenHereRow name={title} line={$summaryStore.maker ? $summaryStore.maker : undefined}>
        <span slot="icon"
            >{#if state !== "gone"}<OpenHereItemIcon {badge} />{/if}</span
        >
    </OpenHereRow>
    {#if state === "ready" || state === "closed"}
        <div class="bar" role="status">
            <IconLock font-size="16" />
            <span
                >{#if state === "closed"}{w.closedBar}{:else}<bdi>{$summaryStore.universe}</bdi> · {w.onlyMembers}{/if}</span
            >
            {#if state === "closed"}
                <button type="button" data-testid="showcaseWorkReopen" on:click={() => load($versionStore)}
                    >{libraryWords($locale).reopen}</button
                >
            {/if}
        </div>
    {/if}
    <div class="stage">
        {#if state === "ready" && opened}
            <TeamCopyStage
                kind={opened.kind}
                url={opened.url}
                content={opened.content}
                title={opened.title}
                frameTitle={$LL.chat.artifacts.frameTitle({
                    title: opened.title,
                    by: $LL.chat.artifacts.by({ maker: opened.makerName }),
                })}
            />
        {:else if state === "opening"}
            <div class="state" role="status"><IconLoader font-size="28" class="spin" /></div>
        {:else if state === "gone"}
            <div class="state" role="alert" data-testid="showcaseWorkGone">
                <IconLock font-size="34" />
                <b>{w.cantOpen}</b>
                <span>{w.takenOut}</span>
            </div>
        {:else if state === "offline"}
            <div class="state" role="alert">
                <IconAlertTriangle font-size="28" />
                <b>{$LL.chat.artifacts.cantReach()}</b>
                <button type="button" on:click={() => load($versionStore)}>{$LL.chat.artifacts.tryAgain()}</button>
            </div>
        {/if}
    </div>
</div>

<style>
    .work {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        color: #fff;
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    .hidden {
        display: none;
    }
    .bar {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
        padding: 8px 12px;
        font-size: 13px;
        background: #8629fc1f;
        border-bottom: 1px solid #ffffff1a;
    }
    .bar span {
        flex: 1;
        min-width: 0;
    }
    button {
        min-height: 36px;
        margin: 0;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        background: linear-gradient(135deg, #8629fc, #4156f6);
        color: #fff;
        font: inherit;
        font-weight: 700;
        cursor: pointer;
    }
    .stage {
        position: relative;
        flex: 1;
        min-height: 0;
        background: #0a0814;
        overflow: auto;
    }
    .state {
        height: 100%;
        min-height: 160px;
        box-sizing: border-box;
        padding: 24px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 10px;
        text-align: center;
        color: rgba(255, 255, 255, 0.75);
    }
    .state b {
        color: #fff;
        font-size: 16px;
    }
    .state span {
        max-width: 36ch;
        font-size: 14px;
    }
    .state :global(.spin) {
        animation: showcase-work-spin 1s linear infinite;
    }
    @keyframes showcase-work-spin {
        to {
            transform: rotate(360deg);
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .state :global(.spin) {
            animation: none;
        }
    }
</style>
