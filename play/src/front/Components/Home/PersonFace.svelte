<script lang="ts">
    import { readable } from "svelte/store";
    import ImageWithFallback from "../../Chat/Components/UserList/ImageWithFallback.svelte";
    import type { ChatUser } from "../../Chat/Connection/ChatConnection";
    import { defaultColor, defaultWoka } from "../../Chat/Connection/Matrix/MatrixChatConnection";

    /** A person's avatar on their colour, as in the chats. */
    export let person: ChatUser;
    export let size = 40;

    $: picture = person.pictureStore ?? readable<string | undefined>(undefined);
</script>

<span
    class="person-face"
    style="width: {size}px; height: {size}px; background-color: {person.color ?? defaultColor}"
    aria-hidden="true"
>
    <ImageWithFallback src={$picture} alt="" classes="person-face-woka" fallback={defaultWoka} />
</span>

<style>
    .person-face {
        display: flex;
        flex: none;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        border-radius: 999px;
    }
    .person-face :global(.person-face-woka) {
        width: 80%;
        height: 80%;
        object-fit: contain;
        image-rendering: pixelated;
    }
</style>
