<script lang="ts">
    // "Replace the picture": the old one beside the new one, the same size so nothing on the map shifts, and every room
    // that changes with it. The name, the places and the red squares stay.
    import { createEventDispatcher, onDestroy } from "svelte";
    import { ENTITY_UPLOAD_SUPPORTED_FORMATS_FRONT } from "@workadventure/map-editor";
    import type { EntityPrefab } from "@workadventure/map-editor";
    import { LL } from "../../../../i18n/i18n-svelte";
    import { mapEditorReplaceCustomEntityPictureEventStore } from "../../../Stores/MapEditorStore";
    import PanelHeader from "./PanelHeader.svelte";
    import type { PlacedIn } from "./uploadCopies";
    import { fileNameOf, replaceMessage } from "./replacePicture";
    import { IconCheck, IconChevronRight } from "@wa-icons";

    /** The upload's pictures: its first one, then any other sides and colours. */
    export let pictures: EntityPrefab[];
    export let loadPlacedIn: () => Promise<PlacedIn[]>;

    const dispatch = createEventDispatcher<{
        done: undefined;
        replaced: { id: string; before: { bytes: Uint8Array; fileName: string } | undefined };
    }>();
    // Long enough for a slow upload; a refusal also shows as the editor's "not saved" warning
    const WAIT_MS = 30_000;

    let pickedId = pictures[0]?.id;
    $: picture = pictures.find((each) => each.id === pickedId) ?? pictures[0];

    let file: File | undefined;
    let newUrl: string | undefined;
    let size: { width: number; height: number } | undefined;
    let current: { width: number; height: number } | undefined;
    let error: string | undefined;
    let sending: { id: string; from: string; before: { bytes: Uint8Array; fileName: string } | undefined } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;

    let placedIn: PlacedIn[] | undefined;
    let notAllowed = false;
    loadPlacedIn()
        .then((rooms) => (placedIn = rooms))
        .catch((e) => {
            console.warn("Could not look up where an upload is placed", e);
            notAllowed = true;
        });
    $: total = placedIn?.reduce((sum, room) => sum + room.count, 0) ?? 0;

    $: fits = !!size && !!current && size.width === current.width && size.height === current.height;

    function choose(id: string) {
        pickedId = id;
        current = undefined;
        clear();
    }

    function clear() {
        if (newUrl) URL.revokeObjectURL(newUrl);
        file = undefined;
        newUrl = undefined;
        size = undefined;
        error = undefined;
    }

    function sizeOf(event: Event): { width: number; height: number } {
        const img = event.currentTarget as HTMLImageElement;
        return { width: img.naturalWidth, height: img.naturalHeight };
    }

    function take(input: HTMLInputElement) {
        const picked = input.files?.item(0);
        input.value = "";
        if (!picked) return;
        clear();
        if (!picked.type || !ENTITY_UPLOAD_SUPPORTED_FORMATS_FRONT.includes(picked.type)) {
            error = $LL.mapEditor.entityEditor.uploadEntity.errorOnFileFormat();
            return;
        }
        file = picked;
        newUrl = URL.createObjectURL(picked);
    }

    /** The picture as it is now, kept so the change can be undone; nothing to undo with when it can't be read. */
    async function keep(url: string): Promise<{ bytes: Uint8Array; fileName: string } | undefined> {
        try {
            const response = await fetch(url);
            if (!response.ok) return undefined;
            return { bytes: new Uint8Array(await response.arrayBuffer()), fileName: fileNameOf(url) };
        } catch (e) {
            console.warn("Could not keep the old picture", e);
            return undefined;
        }
    }

    async function replace() {
        if (!file || !fits || !picture || sending) return;
        const { id, imagePath } = picture;
        const chosen = file;
        // Held from the first tap, so a second one sends nothing
        const attempt: NonNullable<typeof sending> = { id, from: imagePath, before: undefined };
        sending = attempt;
        const [before, bytes] = await Promise.all([keep(imagePath), chosen.arrayBuffer()]);
        if (closed) return;
        attempt.before = before;
        timer = setTimeout(() => {
            sending = undefined;
            error = $LL.mapEditor.edit.uploads.failed();
        }, WAIT_MS);
        mapEditorReplaceCustomEntityPictureEventStore.set(replaceMessage(id, new Uint8Array(bytes), chosen.name));
    }

    // Done once the object shows its new address: map-storage has saved it
    $: if (sending && pictures.some((each) => each.id === sending?.id && each.imagePath !== sending.from)) {
        const { id, before } = sending;
        sending = undefined;
        clearTimeout(timer);
        dispatch("replaced", { id, before });
    }

    onDestroy(() => {
        closed = true;
        clearTimeout(timer);
        if (newUrl) URL.revokeObjectURL(newUrl);
    });
</script>

<PanelHeader
    title={$LL.mapEditor.edit.uploads.replace()}
    subtitle={picture?.name}
    onBack={() => dispatch("done")}
    backLabel={$LL.mapEditor.edit.areas.back()}
/>
<div class="em-scroll">
    {#if pictures.length > 1}
        <div class="em-which">
            {#each pictures as each (each.id)}
                <button
                    type="button"
                    class="em-chip"
                    class:on={each.id === picture?.id}
                    aria-pressed={each.id === picture?.id}
                    disabled={!!sending}
                    on:click={() => choose(each.id)}
                >
                    <img src={each.imagePath} alt="{each.direction} {each.color}" draggable="false" />
                </button>
            {/each}
        </div>
    {/if}
    <div class="em-pair">
        <figure>
            <span class="em-box">
                <img src={picture?.imagePath} alt="" draggable="false" on:load={(event) => (current = sizeOf(event))} />
            </span>
            <figcaption>{$LL.mapEditor.edit.uploads.now()}</figcaption>
        </figure>
        <span class="em-arrow"><IconChevronRight font-size="16" /></span>
        <figure>
            <label class="em-box em-new" class:fits>
                <input
                    class="hidden"
                    type="file"
                    accept={ENTITY_UPLOAD_SUPPORTED_FORMATS_FRONT}
                    data-testid="replace-file"
                    disabled={!!sending || notAllowed}
                    on:change={(event) => take(event.currentTarget)}
                />
                {#if newUrl}
                    <img src={newUrl} alt="" draggable="false" on:load={(event) => (size = sizeOf(event))} />
                {:else}
                    <span class="em-choose">{$LL.mapEditor.edit.uploads.choose()}</span>
                {/if}
            </label>
            <figcaption>{$LL.mapEditor.edit.uploads.new()}</figcaption>
        </figure>
    </div>
    {#if error}<p class="em-err" role="alert">{error}</p>{/if}
    {#if notAllowed}
        <p class="em-err">{$LL.mapEditor.edit.uploads.notAllowed()}</p>
    {:else if size && current}
        {#if fits}
            <p class="em-ok"><IconCheck font-size="14" />{$LL.mapEditor.edit.uploads.sameSize()}</p>
        {:else}
            <p class="em-err">{$LL.mapEditor.edit.uploads.otherSize(current)}</p>
        {/if}
    {/if}
    {#if placedIn}
        {#if total === 0}
            <p class="em-m">{$LL.mapEditor.edit.uploads.notPlaced()}</p>
        {:else}
            <p class="em-m">{$LL.mapEditor.edit.uploads.changesIn({ count: total })}</p>
            <ul class="em-rooms">
                {#each placedIn as room, index (index)}
                    <li data-testid="replace-room">
                        <span>{room.thisRoom ? $LL.mapEditor.edit.upload.deleteThisRoom() : room.name}</span>
                        <span>{room.count}</span>
                    </li>
                {/each}
            </ul>
        {/if}
    {/if}
    <p class="em-m em-dim">{$LL.mapEditor.edit.uploads.stays()}</p>
</div>
<div class="em-actions">
    <button type="button" class="em-btn em-btn-q" on:click={() => dispatch("done")}
        >{$LL.mapEditor.edit.uploads.keepOld()}</button
    >
    <button
        type="button"
        class="em-btn u-cta"
        data-testid="replace-confirm"
        disabled={!fits || !!sending || notAllowed || !placedIn}
        on:click={() => replace().catch((e) => console.error(e))}
        >{sending ? $LL.mapEditor.edit.uploads.replacing() : $LL.mapEditor.edit.uploads.confirm()}</button
    >
</div>

<style>
    .em-scroll {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        overflow-x: hidden;
        scrollbar-width: thin;
    }
    .em-which {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-bottom: 10px;
    }
    .em-chip {
        display: grid;
        place-items: center;
        width: 44px;
        height: 44px;
        margin: 0;
        padding: 0;
        border: 0;
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.05);
        cursor: pointer;
    }
    .em-chip.on {
        box-shadow: inset 0 0 0 2px #a78bfa;
    }
    .em-chip img {
        max-width: 80%;
        max-height: 80%;
        object-fit: contain;
    }
    .em-pair {
        display: flex;
        align-items: center;
        gap: 10px;
    }
    figure {
        flex: 1;
        min-width: 0;
        margin: 0;
        text-align: center;
    }
    figcaption {
        margin-top: 6px;
        font-size: 12px;
        color: rgba(244, 242, 250, 0.6);
    }
    .em-box {
        display: grid;
        place-items: center;
        height: 150px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.05);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
        overflow: hidden;
    }
    .em-box img {
        max-width: 80%;
        max-height: 80%;
        object-fit: contain;
        image-rendering: pixelated;
    }
    .em-new {
        margin: 0;
        cursor: pointer;
    }
    .em-new.fits {
        box-shadow: inset 0 0 0 2px #a78bfa;
    }
    .em-choose {
        font-size: 13px;
        font-weight: 600;
        color: #c4b5fd;
    }
    .em-arrow {
        flex: none;
        color: #a78bfa;
    }
    :global([dir="rtl"]) .em-arrow {
        transform: scaleX(-1);
    }
    .em-ok,
    .em-err,
    .em-m {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 10px 0 0;
        font-size: 13px;
    }
    .em-ok {
        color: #86efac;
    }
    .em-err {
        color: #fca5a5;
    }
    .em-dim {
        font-size: 12px;
        color: rgba(244, 242, 250, 0.6);
    }
    .em-rooms {
        margin: 8px 0 0;
        padding: 4px 12px;
        border-radius: 12px;
        background: rgba(0, 0, 0, 0.25);
        list-style: none;
    }
    .em-rooms li {
        display: flex;
        justify-content: space-between;
        padding: 6px 0;
        font-size: 13px;
    }
    .em-actions {
        display: flex;
        gap: 8px;
        flex: none;
    }
    .em-btn {
        flex: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 40px;
        padding: 0 14px;
        border: 0;
        border-radius: 999px;
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        color: #fff;
        cursor: pointer;
    }
    .em-btn:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .em-btn-q {
        background: rgba(255, 255, 255, 0.08);
    }
</style>
