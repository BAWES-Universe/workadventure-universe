<script lang="ts">
    import { customEmojiName } from "../../../common/CustomEmoji";
    import { universeEmojisByName } from "./customEmoji";

    /** An emoji as kept or sent: the character itself, or ":name:" for one of the universe's own. */
    export let value: string;
    /** One of another universe: read as its name, never drawn with this universe's of that name. */
    export let asName = false;
    /** The picture to draw it with, whatever this universe has of that name. */
    export let src: string | undefined = undefined;

    $: name = customEmojiName(value);
    $: custom = name && !asName ? $universeEmojisByName.get(name) : undefined;
</script>

{#if src}<img {src} alt={value} on:error />{:else if custom}<img src={custom.url} alt={value} />{:else if name}<span
        class="unknown">{value}</span
    >{:else}{value}{/if}

<style>
    img {
        display: inline-block;
        width: 1.15em;
        height: 1.15em;
        object-fit: contain;
        vertical-align: -0.2em;
    }
    /* An emoji of another universe, or one since removed: its name, small enough to fit. */
    .unknown {
        display: inline-block;
        max-width: 6em;
        overflow: hidden;
        font-size: 0.6em;
        text-overflow: ellipsis;
        white-space: nowrap;
        vertical-align: middle;
    }
</style>
