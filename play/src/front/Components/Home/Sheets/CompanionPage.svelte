<script lang="ts">
    import { onMount } from "svelte";
    import type { CompanionTexture, CompanionTextureCollection } from "@workadventure/messages";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { chatSheetLayoutStore } from "../../../Chat/ChatSheetStore";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import { homePlaceStore } from "../../../Home/HomePlace";
    import { bringCompanion, companionNameStore, readCompanions } from "../../../Home/Looks";
    import { tileKeys } from "../../../Home/tileKeys";
    import SheetSprite from "../../Join/SheetSprite.svelte";
    import { getWokaTextureUrl } from "../../Woka/WokaData";
    import LooksPage from "../LooksPage.svelte";
    import YouInRoom from "../YouInRoom.svelte";
    import { IconX } from "@wa-icons";

    /** Who follows you everywhere you walk, seen beside you in the room on screen. */

    let shelves: CompanionTextureCollection[] = [];
    let status: "loading" | "failed" | "ready" = "loading";
    let picked: CompanionTexture | null = null;
    let busy = false;
    let problem = "";

    $: words = $LL.home.looks;
    $: phone = $chatSheetLayoutStore;
    $: size = phone ? 96 : 128;
    $: all = shelves.flatMap(({ textures }) => textures);

    onMount(() => void read());

    async function read() {
        status = "loading";
        try {
            shelves = await readCompanions();
            const yours = localUserStore.getCompanionTextureId();
            picked = shelves.flatMap(({ textures }) => textures).find(({ id }) => id === yours) ?? null;
            status = "ready";
        } catch (error) {
            console.error("Could not read the companions", error);
            status = "failed";
        }
    }

    /** Every language but German writes them small inside a sentence. */
    function inSentence(name: string): string {
        return $locale === "de-DE" ? name : name.toLocaleLowerCase($locale);
    }

    async function save() {
        busy = true;
        problem = "";
        const result = await bringCompanion(picked?.id ?? null);
        busy = false;
        if (result !== "saved") problem = result === "notAllowed" ? words.companionNotHere() : words.notSaved();
    }
</script>

<LooksPage
    title={words.whoComesAlong()}
    hint={words.whoComesAlongHint()}
    action={picked ? words.bring({ name: inSentence($companionNameStore(picked)) }) : words.goWithout()}
    ready={status === "ready"}
    {busy}
    {problem}
    {status}
    retry={read}
    wide
    onSave={save}
>
    <div slot="picture" class="scene" class:phone>
        <YouInRoom
            room={$homePlaceStore}
            {size}
            feet={phone ? 60 : 160}
            companion={picked ? getWokaTextureUrl(picked.url) : undefined}
            fade={phone}
        />
    </div>
    <div class="uh-tiles three" role="radiogroup" aria-label={words.whoComesAlong()} use:tileKeys>
        <button
            type="button"
            role="radio"
            class="uh-tilebox named"
            aria-checked={picked === null}
            data-testid="companionNone"
            on:click={() => (picked = null)}
        >
            <span class="nobody"><IconX font-size="26" /></span>
            <span>{words.none()}</span>
        </button>
        {#each all as texture (texture.id)}
            <button
                type="button"
                role="radio"
                class="uh-tilebox named"
                aria-checked={picked?.id === texture.id}
                data-testid="companionTile"
                on:click={() => (picked = texture)}
            >
                <SheetSprite url={getWokaTextureUrl(texture.url)} size={64} />
                <span>{$companionNameStore(texture)}</span>
            </button>
        {/each}
    </div>
</LooksPage>

<style>
    .scene {
        height: 100%;
    }
    .scene.phone {
        height: 236px;
        margin-bottom: 8px;
    }
    .nobody {
        display: grid;
        place-items: center;
        width: 64px;
        height: 64px;
        color: var(--uh-mut);
    }
</style>
