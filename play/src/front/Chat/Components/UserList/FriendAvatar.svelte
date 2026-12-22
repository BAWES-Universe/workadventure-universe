<script lang="ts">
    import type { Readable } from "svelte/store";
    import { readable } from "svelte/store";
    import { defaultColor, defaultWoka } from "../../Connection/Matrix/MatrixChatConnection";
    import ImageWithFallback from "./ImageWithFallback.svelte";

    /**
     * A friend's woka, the size of the People rows'. Someone the game has no picture for gets the default one;
     * `dim` greys out someone offline.
     */
    export let picture: Readable<string | undefined> | undefined = undefined;
    export let color: string | undefined = undefined;
    export let dim = false;
    export let size: "row" | "face" = "row";

    $: pictureStore = picture ?? readable(undefined);
</script>

<div
    class="relative shrink-0 overflow-hidden {size === 'face' ? 'h-11 w-11 rounded-[12px]' : 'h-7 w-7 rounded-md'}"
    class:opacity-50={dim}
    style={`background-color: ${color ?? defaultColor}`}
    aria-hidden="true"
>
    <!-- The picture is wider than its box: half the difference each side keeps the face in the middle -->
    <div class="translate-y-[3px] {size === 'face' ? '-translate-x-[4px]' : '-translate-x-[2px]'}">
        <ImageWithFallback
            classes={size === "face" ? "h-[52px] w-[52px]" : "h-8 w-8"}
            src={$pictureStore}
            alt=""
            fallback={defaultWoka}
        />
    </div>
</div>
