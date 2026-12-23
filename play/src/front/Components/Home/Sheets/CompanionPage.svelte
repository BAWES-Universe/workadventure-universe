<script lang="ts">
    import { onMount } from "svelte";
    import type { CompanionTexture, CompanionTextureCollection } from "@workadventure/messages";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { chatSheetLayoutStore } from "../../../Chat/ChatSheetStore";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import { homePlaceStore } from "../../../Home/HomePlace";
    import { bringCompanion, readCompanions } from "../../../Home/Looks";
    import { tileKeys } from "../../../Home/tileKeys";
    import MyWoka from "../../Join/MyWoka.svelte";
    import SheetSprite from "../../Join/SheetSprite.svelte";
    import { getWokaTextureUrl } from "../../Woka/WokaData";
    import LooksPage from "../LooksPage.svelte";
    import RoomPicture from "../RoomPicture.svelte";
    import { IconX } from "@wa-icons";

    /** Who follows you everywhere you walk, seen beside you in the room on screen. */

    let shelves: CompanionTextureCollection[] = [];
    let status: "loading" | "failed" | "ready" = "loading";
    let picked: CompanionTexture | null = null;
    let busy = false;
    let problem = "";

    $: words = $LL.home.looks;
    $: place = $homePlaceStore;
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

    /** The ones that come with Universe are files with a number: they get a name one can say. */
    function nameOf({ id, name }: CompanionTexture): string {
        const known: Record<string, () => string> = $LL.home.looks.companions;
        return known[id]?.() ?? name;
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
    action={picked ? words.bring({ name: inSentence(nameOf(picked)) }) : words.goWithout()}
    ready={status === "ready"}
    {busy}
    {problem}
    {status}
    retry={read}
    wide
    onSave={save}
>
    <div slot="picture" class="scene" class:phone>
        {#if place}
            <RoomPicture roomUrl={place.url} name={place.name} view="door" avatar={size} feet={phone ? 60 : 160} />
        {/if}
        <span class="us" style="bottom: {phone ? 60 : 160}px" aria-hidden="true">
            <span class="one"><MyWoka {size} walking={false} /></span>
            {#if picked}
                <span class="one"><SheetSprite url={getWokaTextureUrl(picked.url)} size={size * 0.75} /></span>
            {/if}
        </span>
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
                <span>{nameOf(texture)}</span>
            </button>
        {/each}
    </div>
</LooksPage>

<style>
    .scene {
        position: relative;
        height: 100%;
        overflow: hidden;
    }
    .scene.phone {
        height: 236px;
        margin-bottom: 8px;
    }
    .scene.phone::after {
        content: "";
        position: absolute;
        inset: auto 0 0;
        height: 90px;
        background: linear-gradient(transparent, var(--uh-ink));
        pointer-events: none;
    }
    .us {
        position: absolute;
        left: 50%;
        z-index: 1;
        display: flex;
        align-items: flex-end;
        transform: translateX(-50%);
    }
    /* What stands on a floor darkens it a little. */
    .one {
        position: relative;
        display: block;
    }
    .one::before {
        content: "";
        position: absolute;
        inset: auto 18% -5%;
        height: 14%;
        border-radius: 50%;
        background: radial-gradient(closest-side, rgba(0, 0, 0, 0.45), transparent);
    }
    .one > :global(*) {
        position: relative;
    }
    .nobody {
        display: grid;
        place-items: center;
        width: 64px;
        height: 64px;
        color: var(--uh-mut);
    }
</style>
