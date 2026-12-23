<script lang="ts">
    import { onMount, tick } from "svelte";
    import type { WokaMine } from "@workadventure/messages";
    import { LL } from "../../../i18n/i18n-svelte";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import type { WokaBodyPart, WokaData, WokaTexture } from "../Woka/WokaTypes";
    import WokaImage from "../Woka/WokaImage.svelte";
    import { fetchWokaData, fetchWokaMine, getWokaTextureUrl, texturesByPart } from "../Woka/WokaData";
    import { changeAvatar } from "./saveChange";
    import { gridKeys } from "./gridKeys";
    import YouFooter from "./YouFooter.svelte";
    import { IconCheck, IconLayoutGrid, IconPencil, IconRotate, IconShuffle } from "@wa-icons";

    export let done: () => void;
    export let phone: boolean;

    const bodyPartOrder: WokaBodyPart[] = ["body", "eyes", "hair", "clothes", "hat", "accessory"];
    /** At most this many Recent tiles (Orbit already caps, filters and orders them) */
    const maxRecent = 4;
    // Rotate turns the avatar a quarter: down, left, up, right (the sheet's rows)
    const turnOrder = [0, 1, 3, 2];

    let wokaData: WokaData | null = null;
    let recent: WokaMine["recent"] = [];
    // "ready": a ready-made avatar or one worn lately; "build": one made part by part
    let mode: "ready" | "build" = "ready";
    let collectionIndex = 0;
    let partIndex = 0;
    let selectedId = "";
    let selectedRecent: number | null = null;
    let parts: Record<string, string> = {};
    let turn = 0;
    let loading = true;
    let loadError = false;
    let saving = false;
    let error = "";

    $: direction = turnOrder[turn];
    $: collections = wokaData?.woka?.collections ?? [];
    $: part = bodyPartOrder[partIndex];
    $: tiles = tilesOf(wokaData, mode, collectionIndex, part);
    $: previewTextures = mode === "build" ? parts : ({ woka: selectedId } as Record<string, string>);
    $: previewLayers =
        mode === "ready" && selectedRecent !== null
            ? recent[selectedRecent]?.textures.map((texture) => texture.url) ?? null
            : null;
    $: chosen = chosenIds(mode, parts, selectedRecent, selectedId);

    function tilesOf(data: WokaData | null, shown: string, collection: number, bodyPart: WokaBodyPart): WokaTexture[] {
        if (shown === "ready") return data?.woka?.collections[collection]?.textures ?? [];
        return (data?.[bodyPart]?.collections ?? []).flatMap((c) => c.textures);
    }

    function chosenIds(shown: string, built: Record<string, string>, outfit: number | null, id: string): string[] {
        if (shown === "build") return bodyPartOrder.map((p) => built[p]).filter(Boolean);
        if (outfit !== null) return recent[outfit]?.textures.map((texture) => texture.id) ?? [];
        return id ? [id] : [];
    }

    // Opens on what you wear: the Recent tile marked "Now", a ready-made one, or else the parts of the one you built
    function showWorn(data: WokaData) {
        const worn = gameManager.getCharacterTextureIds() ?? [];
        const saved = texturesByPart(worn, data);
        const next: Record<string, string> = {};
        for (const p of bodyPartOrder) {
            const id = saved[p] ?? data[p]?.collections?.[0]?.textures?.[0]?.id;
            if (id) next[p] = id;
        }
        parts = next;

        const list = data.woka?.collections ?? [];
        const holding = list.findIndex((c) => c.textures.some((t) => t.id === worn[0]));
        const now = recent.findIndex((outfit) => outfit.current);
        collectionIndex = Math.max(holding, 0);
        if (now !== -1) {
            selectedRecent = now;
            selectedId = "";
        } else if (worn.length === 1 && holding !== -1) {
            selectedId = worn[0];
        } else if (bodyPartOrder.some((p) => saved[p])) {
            mode = "build";
        } else {
            selectedId = list[0]?.textures[0]?.id ?? "";
        }
    }

    async function load() {
        loading = true;
        loadError = false;
        try {
            const [data, mine] = await Promise.all([fetchWokaData({ fresh: true }), fetchWokaMine()]);
            wokaData = data;
            recent = (mine?.recent ?? []).filter((outfit) => outfit.textures.length > 0).slice(0, maxRecent);
            showWorn(data);
        } catch (e) {
            console.error("Error loading avatars:", e);
            loadError = true;
        } finally {
            loading = false;
        }
        await scrollToSelected();
    }

    onMount(() => {
        load().catch((e) => console.error(e));
    });

    async function scrollToSelected() {
        await tick();
        const id = mode === "build" ? parts[part] : selectedId;
        document.getElementById(`you-avatar-${id}`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }

    function select(id: string) {
        error = "";
        if (mode === "build") parts = { ...parts, [part]: id };
        else {
            selectedId = id;
            selectedRecent = null;
        }
    }

    function selectRecent(index: number) {
        error = "";
        mode = "ready";
        selectedRecent = index;
        selectedId = "";
    }

    // Ready-made: one from every collection, showing where it landed. Built: every part
    async function surprise() {
        const any = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)];
        if (mode === "build") {
            const next = { ...parts };
            for (const p of bodyPartOrder) {
                const all = tilesOf(wokaData, "build", 0, p);
                if (all.length > 0) next[p] = any(all).id;
            }
            parts = next;
        } else {
            const all = collections.flatMap((c, index) => c.textures.map((texture) => ({ index, texture })));
            if (all.length === 0) return;
            const pick = any(all);
            collectionIndex = pick.index;
            select(pick.texture.id);
        }
        await scrollToSelected();
    }

    function switchMode() {
        error = "";
        mode = mode === "build" ? "ready" : "build";
        if (mode === "ready" && selectedRecent === null && !selectedId) {
            selectedId = collections[collectionIndex]?.textures[0]?.id ?? "";
        }
        scrollToSelected().catch((e) => console.error(e));
    }

    function save() {
        if (saving || loading || chosen.length === 0) return;
        saving = true;
        error = "";
        changeAvatar(chosen)
            .catch((e) => {
                console.error(e);
                return "failed" as const;
            })
            .then((outcome) => {
                saving = false;
                if (outcome === "saved") done();
                else if (outcome === "notShown") error = $LL.you.notShown();
                else error = outcome === "notAllowed" ? $LL.you.avatar.notAllowed() : $LL.you.avatar.failed();
            })
            .catch((e) => console.error(e));
    }
</script>

<form class="you-tab" on:submit|preventDefault={save}>
    <div class="you-body">
        {#if loading}
            <div class="you-spinner" />
        {:else if loadError}
            <p class="u-join-error">{$LL.you.avatar.loadError()}</p>
            <button type="button" class="u-join-btn u-join-btn-sm u-cta-secondary" on:click={load}>
                {$LL.you.retry()}
            </button>
        {:else}
            <div class="flex items-center gap-3 flex-none">
                <!-- On a phone the room and your own avatar stay in view above the sheet: no second preview -->
                {#if !phone}
                    <div
                        class="u-join-spot w-[104px] h-[104px] flex-none"
                        role="img"
                        aria-label={$LL.you.avatar.yours()}
                    >
                        <span class="block leading-none youPanelPreview">
                            <WokaImage
                                selectedTextures={previewTextures}
                                layers={previewLayers}
                                {wokaData}
                                getTextureUrl={getWokaTextureUrl}
                                canvasSize={88}
                                {direction}
                                walking
                            />
                        </span>
                        <button
                            type="button"
                            class="you-rotate"
                            aria-label={$LL.you.avatar.rotate()}
                            title={$LL.you.avatar.rotate()}
                            on:click={() => (turn = (turn + 1) % turnOrder.length)}
                        >
                            <IconRotate font-size="16" />
                        </button>
                    </div>
                {/if}
                <div class="grid gap-2 flex-1 min-w-0 {phone ? 'grid-cols-[1fr_1fr_auto]' : ''}">
                    <button type="button" class="u-join-btn u-join-btn-sm u-cta-secondary !px-2" on:click={surprise}>
                        <IconShuffle font-size="16" />
                        {$LL.you.avatar.surprise()}
                    </button>
                    <button
                        type="button"
                        class="u-join-btn u-join-btn-sm u-cta-secondary !px-2 youPanelBuild"
                        on:click={switchMode}
                    >
                        {#if mode === "build"}
                            <IconLayoutGrid font-size="16" />
                            {$LL.you.avatar.readyMade()}
                        {:else}
                            <IconPencil font-size="16" />
                            {$LL.you.avatar.build()}
                        {/if}
                    </button>
                    {#if phone}
                        <button
                            type="button"
                            class="u-join-btn u-join-btn-sm u-cta-secondary !px-3"
                            aria-label={$LL.you.avatar.rotate()}
                            title={$LL.you.avatar.rotate()}
                            on:click={() => (turn = (turn + 1) % turnOrder.length)}
                        >
                            <IconRotate font-size="16" />
                        </button>
                    {/if}
                </div>
            </div>

            {#if mode === "ready" && recent.length > 0}
                <div class="flex flex-col gap-1 flex-none">
                    <p class="you-label">{$LL.you.avatar.recent()}</p>
                    <div
                        class="you-tiles {phone ? 'you-tiles-row' : 'you-tiles-grid'}"
                        role="radiogroup"
                        aria-label={$LL.you.avatar.recent()}
                        use:gridKeys={save}
                    >
                        {#each recent as outfit, index (index)}
                            <button
                                type="button"
                                role="radio"
                                class="u-join-tile you-tile"
                                aria-checked={selectedRecent === index}
                                aria-label={outfit.name ?? $LL.you.avatar.yours()}
                                on:click={() => selectRecent(index)}
                            >
                                <WokaImage
                                    selectedTextures={{}}
                                    layers={outfit.textures.map((texture) => texture.url)}
                                    getTextureUrl={getWokaTextureUrl}
                                    canvasSize={48}
                                    {direction}
                                />
                                {#if outfit.current}<span class="you-now">{$LL.you.avatar.now()}</span>{/if}
                                {#if selectedRecent === index}
                                    <span class="u-join-tile-check"><IconCheck font-size="12" /></span>
                                {/if}
                            </button>
                        {/each}
                    </div>
                </div>
            {/if}

            {#if mode === "build"}
                <div class="you-pills" role="tablist" aria-label={$LL.you.avatar.build()}>
                    {#each bodyPartOrder as bodyPart, index (bodyPart)}
                        <button
                            type="button"
                            role="tab"
                            class="u-join-pill"
                            aria-selected={index === partIndex}
                            on:click={() => {
                                partIndex = index;
                                scrollToSelected().catch((e) => console.error(e));
                            }}
                        >
                            {$LL.you.avatar.parts[bodyPart]()}
                        </button>
                    {/each}
                </div>
            {:else if collections.length > 1}
                <div class="you-pills" role="tablist" aria-label={$LL.you.avatar.collections()}>
                    {#each collections as collection, index (collection.name)}
                        <button
                            type="button"
                            role="tab"
                            class="u-join-pill"
                            aria-selected={index === collectionIndex}
                            on:click={() => (collectionIndex = index)}
                        >
                            {collection.name}
                        </button>
                    {/each}
                </div>
            {/if}

            <div
                class="you-tiles {phone ? 'you-tiles-row' : 'you-tiles-grid you-tiles-scroll'}"
                role="radiogroup"
                aria-label={$LL.you.avatar.choose()}
                use:gridKeys={save}
            >
                {#each tiles as texture (texture.id)}
                    {@const checked =
                        mode === "build"
                            ? parts[part] === texture.id
                            : selectedRecent === null && selectedId === texture.id}
                    <button
                        type="button"
                        role="radio"
                        id={`you-avatar-${texture.id}`}
                        class="u-join-tile you-tile"
                        aria-checked={checked}
                        aria-label={texture.name}
                        title={texture.name}
                        on:click={() => select(texture.id)}
                    >
                        <!-- A part is shown on your own avatar -->
                        <WokaImage
                            selectedTextures={mode === "build"
                                ? { ...parts, [part]: texture.id }
                                : { woka: texture.id }}
                            {wokaData}
                            getTextureUrl={getWokaTextureUrl}
                            canvasSize={48}
                            {direction}
                        />
                        {#if checked}<span class="u-join-tile-check"><IconCheck font-size="12" /></span>{/if}
                    </button>
                {/each}
            </div>
        {/if}
    </div>
    <YouFooter {error} {saving} disabled={loading || loadError || chosen.length === 0} />
</form>

<style lang="scss">
    .you-rotate {
        position: absolute;
        bottom: -2px;
        inset-inline-end: -2px;
        display: grid;
        place-items: center;
        width: 2rem;
        height: 2rem;
        margin: 0;
        padding: 0;
        border-radius: 50%;
        color: #fff;
        background: rgba(10, 8, 20, 0.85);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.14);
        cursor: pointer;
    }
    .you-rotate:focus-visible {
        outline: 2px solid #fff;
        outline-offset: 2px;
    }
    .you-label {
        margin: 0;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: rgba(255, 255, 255, 0.5);
    }
    /* "Now": marks the avatar you wear at the bottom of its tile */
    .you-now {
        position: absolute;
        left: 50%;
        bottom: 2px;
        transform: translateX(-50%);
        padding: 0 6px;
        border-radius: 9999px;
        background: rgba(10, 8, 20, 0.8);
        font-size: 10px;
        font-weight: 700;
        color: #c4b5fd;
    }
</style>
