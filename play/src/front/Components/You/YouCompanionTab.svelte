<script lang="ts">
    import { onMount, tick } from "svelte";
    import type { CompanionTexture, CompanionTextureCollection } from "@workadventure/messages";
    import { LL } from "../../../i18n/i18n-svelte";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { analyticsClient } from "../../Administration/AnalyticsClient";
    import { fetchCompanionList, getWokaTextureUrl } from "../Woka/WokaData";
    import SheetSprite from "../Join/SheetSprite.svelte";
    import { changeCompanion } from "./saveChange";
    import { gridKeys } from "./gridKeys";
    import YouFooter from "./YouFooter.svelte";
    import { IconBan, IconCheck } from "@wa-icons";

    export let done: () => void;
    export let phone: boolean;

    let collections: CompanionTextureCollection[] = [];
    let collectionIndex = 0;
    let selected: string | null = null;
    let loading = true;
    let loadError = false;
    let saving = false;
    let error = "";

    $: textures = collections[collectionIndex]?.textures ?? ([] as CompanionTexture[]);

    async function load() {
        loading = true;
        loadError = false;
        try {
            collections = await fetchCompanionList();
            // Opens on the companion you have, or None
            const current = localUserStore.getCompanionTextureId();
            const index = collections.findIndex((collection) =>
                collection.textures.some((texture) => texture.id === current)
            );
            collectionIndex = Math.max(index, 0);
            selected = index === -1 ? null : current;
        } catch (e) {
            console.error("Error loading companions:", e);
            loadError = true;
        } finally {
            loading = false;
        }
        await tick();
        document.getElementById(`you-companion-${selected ?? "none"}`)?.scrollIntoView({
            block: "nearest",
            inline: "nearest",
        });
    }

    onMount(() => {
        load().catch((e) => console.error(e));
    });

    function save() {
        if (saving || loading || loadError) return;
        saving = true;
        error = "";
        if (selected) analyticsClient.selectCompanion();
        changeCompanion(selected)
            .catch((e) => {
                console.error(e);
                return "failed" as const;
            })
            .then((outcome) => {
                saving = false;
                if (outcome === "saved") done();
                else if (outcome === "notShown") error = $LL.you.notShown();
                else error = outcome === "notAllowed" ? $LL.you.companion.notAllowed() : $LL.you.companion.failed();
            })
            .catch((e) => console.error(e));
    }
</script>

<form class="you-tab" on:submit|preventDefault={save}>
    <div class="you-body">
        <p class="m-0 text-[15px] text-white">{$LL.you.companion.question()}</p>
        {#if loading}
            <div class="you-spinner" />
        {:else if loadError}
            <p class="u-join-error">{$LL.you.companion.loadError()}</p>
            <button type="button" class="u-join-btn u-join-btn-sm u-cta-secondary" on:click={load}>
                {$LL.you.retry()}
            </button>
        {:else}
            {#if collections.length > 1}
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
                class="you-tiles {phone ? 'you-tiles-row' : 'you-tiles-grid'}"
                role="radiogroup"
                aria-label={$LL.you.companion.question()}
                use:gridKeys={save}
            >
                <button
                    type="button"
                    role="radio"
                    id="you-companion-none"
                    class="u-join-tile you-tile"
                    aria-checked={selected === null}
                    aria-label={$LL.you.companion.none()}
                    title={$LL.you.companion.none()}
                    on:click={() => (selected = null)}
                >
                    <span class="text-white/60"><IconBan font-size="26" /></span>
                </button>
                {#each textures as texture (texture.id)}
                    <button
                        type="button"
                        role="radio"
                        id={`you-companion-${texture.id}`}
                        class="u-join-tile you-tile"
                        aria-checked={selected === texture.id}
                        aria-label={texture.name}
                        title={texture.name}
                        on:click={() => (selected = texture.id)}
                    >
                        <SheetSprite url={getWokaTextureUrl(texture.url)} size={48} />
                        {#if selected === texture.id}
                            <span class="u-join-tile-check"><IconCheck font-size="12" /></span>
                        {/if}
                    </button>
                {/each}
            </div>
            <p class="u-join-hint !m-0">{$LL.you.companion.hint()}</p>
        {/if}
    </div>
    <YouFooter {error} {saving} disabled={loading || loadError} />
</form>
