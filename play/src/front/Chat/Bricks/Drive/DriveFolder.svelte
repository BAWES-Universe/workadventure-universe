<script lang="ts">
    // A Brick's folder, with the Brick on it
    import { createEventDispatcher } from "svelte";
    import { locale } from "../../../../i18n/i18n-svelte";
    import BrickPicture from "../BrickPicture.svelte";
    import { fileSize } from "../fileSize";

    export let name: string;
    export let look: string | null | undefined;
    export let bytes: number;

    const open = createEventDispatcher<{ open: void }>();
</script>

<button type="button" class="drv-tap drv-folder" data-testid="driveFolder" on:click={() => open("open")}>
    <span class="drv-art" aria-hidden="true">
        <svg viewBox="0 0 80 62" width="80" height="62">
            <path d="M4 10a7 7 0 0 1 7-7h17l8 8h33a7 7 0 0 1 7 7v34a7 7 0 0 1-7 7H11a7 7 0 0 1-7-7z" fill="#5b3fc4" />
            <path d="M4 21a6 6 0 0 1 6-6h60a6 6 0 0 1 6 6v31a7 7 0 0 1-7 7H11a7 7 0 0 1-7-7z" fill="#7c5cf0" />
        </svg>
        <span class="drv-face"><BrickPicture {look} size={32} /></span>
    </span>
    <span class="drv-t" dir="auto">{name}</span>
    <span class="drv-u">{fileSize(bytes, $locale)}</span>
</button>

<style>
    .drv-folder {
        display: flex;
        flex-direction: column;
        min-width: 0;
        margin: 0;
        padding: 14px;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 18px;
        background: rgba(255, 255, 255, 0.04);
        font: inherit;
        color: inherit;
        text-align: start;
        cursor: pointer;
    }
    .drv-art {
        position: relative;
        width: 80px;
        height: 62px;
        margin-bottom: 12px;
    }
    .drv-face {
        position: absolute;
        left: 24px;
        top: 21px;
    }
</style>
