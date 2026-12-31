<script lang="ts">
    import type { ArtifactChat } from "../ArtifactApi";
    import { artifactKindOf } from "../artifactCard";
    import type { PreviewItem } from "../cardPreview";
    import Cover from "../Discover/Cover.svelte";

    export let preview: PreviewItem;
    export let kind: string;
    export let small = false;
    export let chat: ArtifactChat | undefined = undefined;
</script>

<span class:small>
    <Cover item={preview} format={artifactKindOf(kind) ?? "page"} compact={small} {chat} />
</span>

<style>
    span {
        display: block;
        width: 100%;
    }
    .small {
        width: 84px;
        flex: none;
    }
</style>
