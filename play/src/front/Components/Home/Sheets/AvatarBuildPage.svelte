<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { chatSheetLayoutStore } from "../../../Chat/ChatSheetStore";
    import { wearAvatar } from "../../../Home/Looks";
    import { tileKeys } from "../../../Home/tileKeys";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import WokaImage from "../../Woka/WokaImage.svelte";
    import { fetchWokaData, getWokaTextureUrl, texturesByPart } from "../../Woka/WokaData";
    import type { WokaBodyPart, WokaData } from "../../Woka/WokaTypes";
    import AvatarPreview from "../AvatarPreview.svelte";
    import LooksPage from "../LooksPage.svelte";

    /** An avatar put together from its parts, each shown on the one you are making. */

    const PARTS: WokaBodyPart[] = ["body", "eyes", "hair", "clothes", "hat", "accessory"];

    let catalog: WokaData | null = null;
    let status: "loading" | "failed" | "ready" = "loading";
    let part: WokaBodyPart = "body";
    let parts: Record<string, string> = {};
    let direction = 0;
    let busy = false;
    let problem = "";

    $: words = $LL.home.looks;
    $: tileSize = $chatSheetLayoutStore ? 64 : 70;
    $: choices = choicesOf(catalog, part);

    function choicesOf(all: WokaData | null, part: WokaBodyPart) {
        return (all?.[part]?.collections ?? []).flatMap(({ textures }) => textures);
    }

    onMount(() => void read());

    async function read() {
        status = "loading";
        try {
            const all = await fetchWokaData();
            catalog = all;
            const { woka, ...worn } = texturesByPart(gameManager.getCharacterTextureIds(), all);
            // Someone who wears a whole one starts from one made by chance: the first of each part is hardly dressed.
            if (woka) surprise();
            else parts = worn;
            status = "ready";
        } catch (error) {
            console.error("Could not read the parts of an avatar", error);
            status = "failed";
        }
    }

    function surprise() {
        parts = Object.fromEntries(
            PARTS.flatMap((name) => {
                const all = choicesOf(catalog, name);
                return all.length > 0 ? [[name, all[Math.floor(Math.random() * all.length)].id]] : [];
            })
        );
    }

    async function save() {
        busy = true;
        problem = "";
        const result = await wearAvatar(PARTS.flatMap((name) => parts[name] ?? []));
        busy = false;
        if (result !== "saved") problem = result === "notAllowed" ? words.notHere() : words.notSaved();
    }
</script>

<LooksPage
    title={words.buildYourOwn()}
    action={words.wearThis()}
    ready={status === "ready"}
    {busy}
    {problem}
    {status}
    retry={read}
    onSave={save}
    shelves={PARTS}
    bind:shelf={part}
>
    <AvatarPreview slot="picture" textures={parts} {catalog} bind:direction onSurprise={surprise} />
    <div slot="chips" class="uh-chips" role="tablist" aria-label={words.buildYourOwn()}>
        {#each PARTS as name (name)}
            <button
                type="button"
                role="tab"
                class="uh-chip"
                aria-selected={part === name}
                data-testid="avatarPart-{name}"
                on:click={() => (part = name)}>{$LL.woka.customWoka.parts[name]()}</button
            >
        {/each}
    </div>
    {#key part}
        <div class="uh-tiles" role="radiogroup" aria-label={$LL.woka.customWoka.parts[part]()} use:tileKeys>
            {#each choices as texture (texture.id)}
                <button
                    type="button"
                    role="radio"
                    class="uh-tilebox"
                    aria-checked={parts[part] === texture.id}
                    aria-label={texture.name}
                    on:click={() => (parts = { ...parts, [part]: texture.id })}
                >
                    <WokaImage
                        selectedTextures={{ ...parts, [part]: texture.id }}
                        wokaData={catalog}
                        getTextureUrl={getWokaTextureUrl}
                        canvasSize={tileSize}
                        {direction}
                    />
                </button>
            {/each}
        </div>
    {/key}
</LooksPage>
