<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import { yourArtifactsList } from "../../Artifacts/chatArtifactsList";
    import { openYourArtifacts } from "../../Artifacts/openYourArtifacts";
    import BrickPicture from "../../Chat/Bricks/BrickPicture.svelte";
    import { openTemplateList, openTemplateSheet } from "../../Chat/Bricks/Templates/OpenTemplates";
    import type { TemplateCard, TemplateLists } from "../../Chat/Bricks/Templates/Template";
    import { readTemplateLists, templateStarChanges } from "../../Chat/Bricks/Templates/Templates";
    import ArtifactRow from "../../Chat/Components/Room/Details/ArtifactRow.svelte";
    import { canOpenOrbit, openOrbitPage } from "../../external-modules/admin-api/index";
    import { adminDashboardActivatedStore } from "../../Stores/MenuStore";
    import HomeRow from "./HomeRow.svelte";
    import HomeSection from "./HomeSection.svelte";
    import { IconTelescope } from "@wa-icons";

    /** What there is to use and to make: the pages and apps your Bricks made, Bricks to start from, and rooms to visit. */

    const ARTIFACTS_SHOWN = 4;

    const artifacts = yourArtifactsList();
    $: t = $LL.chat.brick.templates;

    let lists: TemplateLists = { starred: [], picks: [], met: [] };
    let phase: "loading" | "ready" | "failed" = "loading";
    let gone = false;
    let reads = 0;
    onDestroy(() => (gone = true));

    async function readTemplates() {
        const mine = ++reads;
        const read = await readTemplateLists();
        if (gone || mine !== reads) return;
        if (read.ok) {
            lists = read.value;
            phase = "ready";
        } else if (phase !== "ready") {
            phase = "failed";
        }
    }

    onMount(() => {
        artifacts.refresh().catch((error: unknown) => console.error(error));
        // Read at once, and again when a star is given or taken back.
        return templateStarChanges.subscribe(() => {
            readTemplates().catch((error: unknown) => console.error(error));
        });
    });

    $: shelves = [
        { key: "picks", title: t.picks(), cards: lists.picks },
        { key: "starred", title: t.starredList(), cards: lists.starred },
        { key: "met", title: t.met(), cards: lists.met },
    ].filter((shelf) => shelf.cards.length > 0);

    function by(card: TemplateCard): string {
        if (card.mine) return t.byYou();
        return card.makerName ? t.by({ maker: card.makerName }) : "";
    }

    $: orbit = $adminDashboardActivatedStore && canOpenOrbit();
</script>

<div data-testid="discoverTab">
    <h2 class="home-panel-title">{$LL.home.tabs.discover()}</h2>

    {#if orbit}
        <HomeRow
            title={$LL.home.discover.rooms()}
            line={$LL.home.discover.roomsHint()}
            testId="discoverRooms"
            on:click={() => openOrbitPage("/admin/discover/rooms")}
        >
            <IconTelescope slot="picture" font-size="22" />
        </HomeRow>
    {/if}

    {#each shelves as shelf (shelf.key)}
        <HomeSection title={shelf.title} testId="discoverShelf">
            <div class="shelf">
                {#each shelf.cards as card (card.id)}
                    <button
                        type="button"
                        class="template"
                        data-testid="discoverTemplate"
                        on:click={() => openTemplateSheet(card.id)}
                    >
                        <span class="template-look"><BrickPicture look={card.look} size={64} /></span>
                        <span class="template-name">{card.name}</span>
                        <span class="template-line">{by(card)}</span>
                    </button>
                {/each}
            </div>
        </HomeSection>
    {/each}

    {#if phase === "failed" || (phase === "ready" && shelves.length === 0)}
        <HomeSection title={$LL.home.discover.templates()}>
            {#if phase === "failed"}
                <HomeRow title={$LL.chat.brick.tryAgain()} line={t.listFailed()} on:click={openTemplateList}>
                    <BrickPicture slot="picture" look={null} size={32} />
                </HomeRow>
            {:else}
                <p class="note">{$LL.home.discover.noTemplates()}</p>
            {/if}
        </HomeSection>
    {/if}

    <HomeSection
        title={$LL.home.discover.latest()}
        action={$artifacts.artifacts.length > 0 ? $LL.home.discover.openAll() : undefined}
        onAction={openYourArtifacts}
        testId="discoverYours"
    >
        {#if $artifacts.artifacts.length > 0}
            <div class="shared-group yours">
                {#each $artifacts.artifacts.slice(0, ARTIFACTS_SHOWN) as artifact (artifact.id)}
                    <ArtifactRow {artifact} showMaker />
                {/each}
            </div>
        {:else if $artifacts.loaded || $artifacts.failed}
            <p class="note">{$LL.home.discover.latestHint()}</p>
        {/if}
    </HomeSection>
</div>

<style>
    .home-panel-title {
        margin: 0;
        padding: 6px 16px 8px;
        font-family: inherit;
        font-size: 22px;
        font-weight: 700;
        line-height: 28px;
        text-transform: none;
        letter-spacing: -0.01em;
        color: #fff;
    }
    .shelf {
        display: flex;
        gap: 10px;
        overflow-x: auto;
        padding: 6px 16px 4px;
        scroll-snap-type: x proximity;
        scroll-padding: 16px;
        scrollbar-width: none;
    }
    .shelf::-webkit-scrollbar {
        display: none;
    }
    .template {
        display: flex;
        flex: none;
        flex-direction: column;
        gap: 2px;
        width: 140px;
        margin: 0;
        padding: 0;
        border-radius: 16px;
        background: transparent;
        color: #fff;
        text-align: start;
        cursor: pointer;
        scroll-snap-align: start;
    }
    .template-look {
        display: flex;
        align-items: center;
        justify-content: center;
        height: 100px;
        margin-bottom: 6px;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.07);
    }
    .template-name,
    .template-line {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .template-name {
        font-size: 14px;
        font-weight: 600;
        line-height: 18px;
    }
    .template-line {
        font-size: 12.5px;
        line-height: 16px;
        color: rgba(255, 255, 255, 0.62);
    }
    .template:focus-visible {
        outline: none;
        box-shadow: 0 0 0 2px #fff;
    }
    @media (hover: hover) {
        .template:hover .template-look {
            background: rgba(255, 255, 255, 0.12);
        }
    }
    .yours {
        margin: 4px 12px 0;
    }
    .note {
        margin: 0;
        padding: 4px 16px;
        font-size: 13.5px;
        line-height: 19px;
        color: rgba(255, 255, 255, 0.62);
    }
</style>
