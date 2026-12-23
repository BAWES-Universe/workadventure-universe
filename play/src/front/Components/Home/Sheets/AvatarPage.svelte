<script lang="ts">
    import { onMount } from "svelte";
    import type { WokaMine } from "@workadventure/messages";
    import LL from "../../../../i18n/i18n-svelte";
    import { chatSheetLayoutStore } from "../../../Chat/ChatSheetStore";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { wearAvatar } from "../../../Home/Looks";
    import { tileKeys } from "../../../Home/tileKeys";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import WokaImage from "../../Woka/WokaImage.svelte";
    import { fetchWokaData, fetchWokaMine, getWokaTextureUrl } from "../../Woka/WokaData";
    import type { WokaData } from "../../Woka/WokaTypes";
    import AvatarPreview from "../AvatarPreview.svelte";
    import LooksPage from "../LooksPage.svelte";

    /**
     * The avatars that can be worn in this room, in the collections they come in, and the ones you wore lately. One you
     * wore lately is a whole outfit of several pictures.
     */

    let catalog: WokaData | null = null;
    let lately: WokaMine["recent"] = [];
    let status: "loading" | "failed" | "ready" = "loading";
    /** A collection, or -1 for the ones worn lately. */
    let shelf = 0;
    let picked: string | undefined;
    let pickedOutfit: number | undefined;
    let direction = 0;
    let busy = false;
    let problem = "";

    $: words = $LL.home.looks;
    $: collections = catalog?.woka?.collections ?? [];
    $: tileSize = $chatSheetLayoutStore ? 64 : 70;
    $: outfit = pickedOutfit === undefined ? undefined : lately[pickedOutfit];

    onMount(() => void read());

    async function read() {
        status = "loading";
        try {
            const [all, mine] = await Promise.all([fetchWokaData({ fresh: true }), fetchWokaMine()]);
            catalog = all;
            lately = (mine?.recent ?? []).filter(({ textures }) => textures.length > 0);
            openOnYours(all);
            status = "ready";
        } catch (error) {
            console.error("Could not read the avatars", error);
            status = "failed";
        }
    }

    // On the one you wear: in its collection, or among the ones worn lately when no collection has it.
    function openOnYours(all: WokaData) {
        const [first, ...more] = gameManager.getCharacterTextureIds() ?? [];
        const home = all.woka.collections.findIndex(({ textures }) => textures.some(({ id }) => id === first));
        if (first && more.length === 0 && home !== -1) {
            shelf = home;
            picked = first;
            return;
        }
        const now = lately.findIndex(({ current }) => current);
        if (now !== -1) {
            shelf = -1;
            pickedOutfit = now;
        }
    }

    function pick(id: string) {
        picked = id;
        pickedOutfit = undefined;
    }

    function pickOutfit(index: number) {
        picked = undefined;
        pickedOutfit = index;
    }

    function surprise() {
        const all = collections.flatMap(({ textures }, index) => textures.map(({ id }) => ({ id, index })));
        const others = all.filter(({ id }) => id !== picked);
        const one = others[Math.floor(Math.random() * others.length)];
        if (!one) return;
        shelf = one.index;
        pick(one.id);
    }

    async function save() {
        const textures = outfit ? outfit.textures.map(({ id }) => id) : picked ? [picked] : [];
        busy = true;
        problem = "";
        const result = await wearAvatar(textures);
        busy = false;
        if (result !== "saved") problem = result === "notAllowed" ? words.notHere() : words.notSaved();
    }
</script>

<LooksPage
    title={words.yourAvatar()}
    action={words.wearThis()}
    ready={picked !== undefined || outfit !== undefined}
    {busy}
    {problem}
    {status}
    retry={read}
    onSave={save}
    shelves={[...collections.keys(), ...(lately.length > 0 ? [-1] : [])]}
    bind:shelf
>
    <AvatarPreview
        slot="picture"
        textures={picked ? { woka: picked } : {}}
        layers={outfit ? outfit.textures.map(({ url }) => url) : null}
        {catalog}
        bind:direction
        onSurprise={surprise}
        onBuild={() => homeSheetStore.open({ kind: "avatarBuild" })}
    />
    <div slot="chips" class="uh-chips" role="tablist" aria-label={words.yourAvatar()}>
        {#each collections as collection, index (index)}
            <button
                type="button"
                role="tab"
                class="uh-chip"
                aria-selected={shelf === index}
                data-testid="avatarShelf"
                on:click={() => (shelf = index)}
                >{collections.length === 1 || collection.name === "default" || collection.name === "Default"
                    ? words.forEveryone()
                    : collection.name}<span class="uh-count">{collection.textures.length}</span></button
            >
        {/each}
        {#if lately.length > 0}
            <button
                type="button"
                role="tab"
                class="uh-chip"
                aria-selected={shelf === -1}
                data-testid="avatarLately"
                on:click={() => (shelf = -1)}>{words.wornLately()}</button
            >
        {/if}
    </div>
    <div class="uh-tiles" role="radiogroup" aria-label={words.yourAvatar()} use:tileKeys>
        {#if shelf === -1}
            {#each lately as { textures, name }, index (index)}
                <button
                    type="button"
                    role="radio"
                    class="uh-tilebox"
                    aria-checked={pickedOutfit === index}
                    aria-label={name ?? words.yourAvatar()}
                    on:click={() => pickOutfit(index)}
                >
                    <WokaImage
                        selectedTextures={{}}
                        layers={textures.map(({ url }) => url)}
                        getTextureUrl={getWokaTextureUrl}
                        canvasSize={tileSize}
                        {direction}
                    />
                </button>
            {/each}
        {:else}
            {#each collections[shelf]?.textures ?? [] as texture (texture.id)}
                <button
                    type="button"
                    role="radio"
                    class="uh-tilebox"
                    aria-checked={picked === texture.id}
                    aria-label={texture.name}
                    data-testid="avatarTile"
                    on:click={() => pick(texture.id)}
                >
                    <WokaImage
                        selectedTextures={{ woka: texture.id }}
                        wokaData={catalog}
                        getTextureUrl={getWokaTextureUrl}
                        canvasSize={tileSize}
                        {direction}
                    />
                </button>
            {/each}
        {/if}
    </div>
</LooksPage>
