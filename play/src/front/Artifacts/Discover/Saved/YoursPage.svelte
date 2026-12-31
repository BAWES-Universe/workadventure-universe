<script lang="ts">
    import { onDestroy } from "svelte";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { fill } from "../../../../i18n/library";
    import { modalVisibilityStore } from "../../../Stores/ModalStore";
    import { creationCount, webAddress, yoursPage, type Yours } from "./api";
    import BrickChips from "./BrickChips.svelte";
    import MadeCards from "./MadeCards.svelte";
    import ShareAddress from "./ShareAddress.svelte";
    import { IconEye, IconMessage, IconPencil } from "@wa-icons";

    /**
     * Yours is your page: you as others see you, your Bricks, and what you made. Name, words, links and the page's
     * address are your Orbit profile, so Edit opens that, and the page is read again when Orbit closes.
     */
    export let preview: () => void;
    export let seeAll: () => void;

    // Six cards: two rows on a phone, then "See all"
    const SHOWN = 6;

    $: w = savedWords($locale);
    let me: Yours | undefined;
    let failed = false;
    let turn = 0;

    async function load() {
        const request = ++turn;
        failed = false;
        try {
            const next = await yoursPage({ limit: SHOWN });
            if (request === turn) me = next;
        } catch {
            if (request === turn) failed = true;
        }
    }

    // It is mounted again each time Yours comes back, so what changed meanwhile shows
    void load();

    // The module that opens Orbit reaches much of the game, so it is loaded only here
    const orbit = () => import("../../../external-modules/admin-api/index");
    let canEdit = false;
    void orbit().then((module) => (canEdit = module.canOpenOrbit()));
    async function edit() {
        const [{ openOrbitPage }, { EDIT_VISIT_CARD_PAGE }] = await Promise.all([
            orbit(),
            import("../../../Chat/Components/UserList/PersonNavigation"),
        ]);
        openOrbitPage(EDIT_VISIT_CARD_PAGE);
    }
    let covered = false;
    onDestroy(
        modalVisibilityStore.subscribe((open) => {
            if (covered && !open) void load();
            covered = open;
        })
    );
    onDestroy(() => turn++);

    function openOwnBrick(brick: { id: string }) {
        void import("../../../Chat/Bricks/Templates/OpenBrick").then(({ openBrickPage }) => openBrickPage(brick.id));
    }
    function makeWith(brickId: string) {
        void import("../../../Chat/Bricks/BrickChat")
            .then(({ openBrickChat }) => openBrickChat(brickId))
            .catch((error) => console.error(error));
    }
</script>

{#if failed}
    <p role="alert">{w.failed}</p>
    <button type="button" on:click={load}>{w.retry}</button>
{/if}
{#if me}
    {@const page = me}
    <div class="stack mine" data-testid="yoursPage">
        <div class="person">
            <span class="avatar" aria-hidden="true">
                {#each page.picture as layer, position (position)}
                    {@const src = webAddress(layer)}
                    {#if src}<img {src} alt="" draggable="false" referrerpolicy="no-referrer" />{/if}
                {:else}
                    {page.name.slice(0, 1)}
                {/each}
            </span>
            <div class="who">
                <h2><bdi>{page.name}</bdi></h2>
                {#if page.bio}
                    <p class="bio" dir="auto">{page.bio}</p>
                {:else if canEdit}
                    <button type="button" class="text-action" data-testid="addAboutYou" on:click={edit}
                        >{w.aboutYou}</button
                    >
                {/if}
                {#if page.links.length}
                    <div class="links">
                        {#each page.links as link, position (position)}
                            {@const href = webAddress(link.url)}
                            {#if href}
                                <a {href} target="_blank" rel="noopener noreferrer nofollow ugc" dir="auto"
                                    >{link.label}</a
                                >
                            {/if}
                        {/each}
                    </div>
                {/if}
                <!-- The page's stars line goes here when stars ship -->
            </div>
        </div>
        <div class="buttons actions">
            {#if canEdit}
                <button type="button" class="pill" data-testid="editMyPage" on:click={edit}>
                    <IconPencil font-size="16" />{w.edit}
                </button>
            {/if}
            <button type="button" class="pill wide" data-testid="seeAsOthers" on:click={preview}>
                <IconEye font-size="17" />{w.seeOthers}
            </button>
            {#if page.open}<ShareAddress resource={{ maker: page }} icon />{/if}
        </div>
        {#if !page.open}<p class="quiet" data-testid="holdShare">{w.holdShare}</p>{/if}
        {#if page.nameOff}<p class="quiet" data-testid="nameOff">{w.nameOff}</p>{/if}

        {#if page.bricks.length}
            <h3 class="part">{w.yourBricks}</h3>
            <BrickChips
                bricks={page.bricks.map((brick) => ({
                    ...brick,
                    line: brick.made ? creationCount(brick.made, $locale) : brick.line,
                }))}
                open={openOwnBrick}
            />
        {/if}

        <div class="between part">
            <h3>{w.youMade}</h3>
            {#if page.total}
                <button type="button" class="text-action" data-testid="seeAllMade" on:click={seeAll}
                    >{fill(w.seeAllOf, { n: page.total.toLocaleString($locale + "-u-nu-latn") })}</button
                >
            {/if}
        </div>
        {#if page.total}
            <p class="quiet">{w.othersSee}</p>
            <MadeCards items={page.items} bricks={page.bricks} changed={load} />
        {:else}
            <div class="nothing" data-testid="nothingMade">
                <p>{w.nothingMade}</p>
                {#if page.bricks.length}
                    <button type="button" class="primary pill" on:click={() => makeWith(page.bricks[0].id)}>
                        <IconMessage font-size="17" /><span dir="auto"
                            >{fill(w.makeWith, { brick: page.bricks[0].name })}</span
                        >
                    </button>
                {/if}
            </div>
        {/if}
    </div>
{:else if !failed}
    <progress aria-label={w.yourPage} />
{/if}

<style>
    /* Your page sits in its own panel, apart from your stars, collections and today's post below it */
    .mine {
        padding: 16px;
        border: 1px solid #ffffff14;
        border-radius: 20px;
        background: #16141f;
    }
    .person {
        display: flex;
        align-items: center;
        gap: 14px;
    }
    .who {
        display: grid;
        justify-items: start;
        min-width: 0;
    }
    .who h2 {
        font-size: 21px;
    }
    .links {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 14px;
        margin-top: 4px;
    }
    .links a {
        color: #c6b9ff;
        font-weight: 600;
        font-size: 13px;
        text-decoration: none;
    }
    .links a:hover,
    .links a:focus-visible {
        text-decoration: underline;
    }
    .avatar {
        width: 64px;
        height: 64px;
        display: grid;
        place-items: center;
        border-radius: 50%;
        border: 2px solid #ffffff2e;
        position: relative;
        background: #4b3a86;
        overflow: hidden;
        flex: none;
        font-size: 24px;
    }
    .avatar img {
        position: absolute;
        width: 300%;
        height: 400%;
        max-width: none;
        inset-block-start: 0;
        left: -100%;
        image-rendering: pixelated;
    }
    .actions button.pill {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 7px;
        padding-inline: 12px;
        font-size: 13.5px;
    }
    .actions button.wide {
        flex-grow: 2;
    }
    .quiet {
        color: var(--mute);
        font-size: 13px;
    }
    h3.part,
    .part h3 {
        color: #c7b9ff;
        font-size: 13.5px;
    }
    .part {
        margin-top: 10px;
    }
    .nothing {
        display: grid;
        justify-items: center;
        gap: 14px;
        padding: 20px 18px;
        border: 1px dashed #ffffff26;
        border-radius: 18px;
        color: var(--mute);
        text-align: center;
    }
    .nothing button {
        display: inline-flex;
        align-items: center;
        gap: 7px;
    }
</style>
