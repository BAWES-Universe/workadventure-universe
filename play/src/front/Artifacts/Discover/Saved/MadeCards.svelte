<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { fill } from "../../../../i18n/library";
    import { openProject } from "../../DailyPublishing/calendar";
    import { openedFromChat } from "../../../Stores/CoWebsiteStore";
    import type { CoWebsite } from "../../../WebRtc/CoWebsite/CoWebsite";
    import { accountNow, savePin } from "../../DailyPublishing/api";
    import { openSharePanel } from "../../Share/open";
    import Cover from "../Cover.svelte";
    import { openDiscover } from "../open";
    import type { Creation, Yours } from "./api";
    import { formatOf, newerNote, stateOf } from "./made";
    import Sheet from "./Sheet.svelte";
    import {
        IconChevronRight,
        IconCompass,
        IconDots,
        IconFileText,
        IconMessage,
        IconPin,
        IconPinnedOff,
        IconShare,
    } from "@wa-icons";

    /**
     * What you made, as cards: a tap on the picture opens it, the line under it says who can see it and opens Share, and
     * the dots hold the rest. Only ever shown to the person who made these.
     */
    export let items: Creation[];
    export let bricks: Yours["bricks"];
    /** Read the page again: a pin changed. */
    export let changed: () => void;

    $: w = savedWords($locale);
    let menu: { item: Creation; anchor: HTMLElement } | undefined;
    let pinning = false;
    let failed = false;

    function open(item: Creation, opened?: (coWebsite: CoWebsite) => void) {
        openProject(
            {
                artifactId: item.id,
                version: item.version,
                title: item.title,
                kind: item.kind,
                makerName: item.botName,
            },
            opened
        );
    }
    function changeWith(item: Creation, brickId: string) {
        // The creation opens beside the chat with the Brick that made it
        open(item, openedFromChat);
        void import("../../../Chat/Bricks/BrickChat")
            .then(({ openBrickChat }) => openBrickChat(brickId))
            .catch((error) => console.error(error));
    }
    async function pin(item: Creation) {
        if (pinning) return;
        pinning = true;
        failed = false;
        try {
            await savePin(
                {
                    artifactId: item.id,
                    // The page shows a pin only at the version that is on Discover
                    version: item.pin?.version ?? item.discover?.version ?? item.version,
                    title: item.title,
                    kind: item.kind,
                    makerName: item.botName,
                },
                item.pin ? null : "",
                accountNow()
            );
            menu = undefined;
            changed();
        } catch {
            failed = true;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- a second tap returns while this one is in flight
            pinning = false;
        }
    }
    const act = (action: () => void) => {
        menu = undefined;
        action();
    };
</script>

<div class="made">
    {#each items as item (item.id)}
        {@const state = stateOf(item, $locale)}
        {@const newer = newerNote(item, $locale)}
        <article data-testid="madeCard">
            <div class="pic">
                <button type="button" class="open" aria-label={item.title} on:click={() => open(item)}>
                    <span class="stand" aria-hidden="true"><IconFileText font-size="30" /></span>
                    <Cover item={{ subjectId: item.id, version: item.version }} format={formatOf(item.kind)} />
                </button>
                <button
                    type="button"
                    class="more"
                    aria-label={w.moreOptions}
                    aria-haspopup="dialog"
                    data-testid="madeMore"
                    on:click={(event) => {
                        failed = false;
                        menu = { item, anchor: event.currentTarget };
                    }}><IconDots font-size="18" /></button
                >
            </div>
            <bdi class="title">{item.title}</bdi>
            <button
                type="button"
                class="state {state.tone}"
                data-testid="madeState"
                on:click={() => openSharePanel(item.id, item.title)}
            >
                <i aria-hidden="true" /><span>{state.text}</span>
                <span class="chev" aria-hidden="true"><IconChevronRight font-size="13" /></span>
            </button>
            {#if newer}<small class="newer" data-testid="madeNewer">{newer}</small>{/if}
        </article>
    {/each}
</div>

{#if menu}
    {@const item = menu.item}
    {@const state = stateOf(item, $locale)}
    {@const brick = bricks.find((one) => one.id === item.botId)}
    <Sheet label={item.title} anchor={menu.anchor} close={() => (menu = undefined)}>
        <div class="top">
            <span class="thumb">
                <Cover compact item={{ subjectId: item.id, version: item.version }} format={formatOf(item.kind)} />
            </span>
            <span class="words">
                <b><bdi>{item.title}</bdi></b>
                <small class="state {state.tone}"><i aria-hidden="true" /><span>{state.text}</span></small>
                {#if item.newer}<small class="newer">{newerNote(item, $locale)}</small>{/if}
            </span>
        </div>
        <div class="rows">
            {#if item.discover?.state === "on_discover"}
                <button type="button" on:click={() => act(() => openDiscover(item.id, undefined, true))}>
                    <IconCompass font-size="20" />{w.seeOnDiscover}
                </button>
            {/if}
            {#if brick}
                <button type="button" on:click={() => act(() => changeWith(item, brick.id))}>
                    <IconMessage font-size="20" /><span dir="auto">{fill(w.changeWith, { brick: brick.name })}</span>
                </button>
            {/if}
            <button type="button" on:click={() => act(() => openSharePanel(item.id, item.title))}>
                <IconShare font-size="20" />{w.copy}
            </button>
            {#if item.pin}
                <button type="button" disabled={pinning} on:click={() => pin(item)}>
                    <IconPinnedOff font-size="20" />{w.unpin}
                </button>
            {:else if item.discover?.state === "on_discover"}
                <button type="button" disabled={pinning} on:click={() => pin(item)}>
                    <IconPin font-size="20" />{w.pinTop}
                </button>
            {/if}
        </div>
        {#if failed}<p role="alert">{w.notSaved}</p>{/if}
    </Sheet>
{/if}

<style>
    .made {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(150px, 100%), 1fr));
        gap: 15px 11px;
    }
    article {
        min-width: 0;
        display: grid;
        align-content: start;
        grid-template-columns: minmax(0, 1fr);
    }
    .pic {
        position: relative;
    }
    button.open {
        display: block;
        position: relative;
        width: 100%;
        padding: 0;
        border: 0;
        border-radius: 14px;
        overflow: hidden;
        background: linear-gradient(135deg, #3a3357, #29243c);
    }
    .stand {
        position: absolute;
        inset: 0;
        display: grid;
        place-items: center;
        color: #c7b9ff;
    }
    button.more {
        position: absolute;
        inset-block-start: 6px;
        inset-inline-end: 6px;
        width: 34px;
        height: 34px;
        min-height: 34px;
        display: grid;
        place-items: center;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: #0f0d15c4;
        color: #fff;
    }
    .title {
        margin-top: 8px;
        font-size: 14.5px;
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    button.state {
        justify-self: start;
        min-height: 32px;
        padding: 2px 0;
        border: 0;
        background: transparent;
        font-weight: 500;
        text-align: start;
    }
    .state {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        max-width: 100%;
        font-size: 13px;
        /* "On Discover · Games" fits under a phone's half-width card */
        letter-spacing: -0.2px;
    }
    .state span:not(.chev) {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .state i {
        flex: none;
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #8b8798;
    }
    .state.plain,
    .words small.state.plain {
        color: #b8b5c3;
    }
    .state.on,
    .words small.state.on {
        color: #86efac;
    }
    .on i {
        background: #4ade80;
    }
    .state.attention,
    .words small.state.attention {
        color: #fcd34d;
    }
    .attention i {
        background: #fbbf24;
    }
    .state.checking,
    .words small.state.checking {
        color: #93c5fd;
    }
    .checking i {
        background: #60a5fa;
    }
    .chev {
        display: flex;
        flex: none;
        justify-content: center;
        width: 12px;
        opacity: 0.75;
    }
    :global([dir="rtl"]) .chev {
        transform: rotate(180deg);
    }
    .newer {
        font-size: 12.5px;
        color: #b8b5c3;
    }
    .top {
        display: flex;
        align-items: center;
        gap: 12px;
    }
    .thumb {
        flex: none;
        width: 78px;
    }
    .words {
        display: grid;
        min-width: 0;
    }
    .rows {
        display: grid;
    }
    .rows button {
        display: flex;
        align-items: center;
        gap: 13px;
        width: 100%;
        min-height: 54px;
        padding: 6px 4px;
        border: 0;
        border-top: 1px solid #ffffff12;
        border-radius: 0;
        background: transparent;
        text-align: start;
        font-weight: 500;
        font-size: 15px;
    }
</style>
