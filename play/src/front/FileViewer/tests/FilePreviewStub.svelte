<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import { faces, large } from "./previewStub";

    export let name: string;
    export let href: string | undefined = undefined;
    const say = createEventDispatcher<{
        near: { picture?: string } | undefined;
        far: { picture?: string } | undefined;
        ready: { picture?: string } | undefined;
    }>();
    faces.push({ name, href: () => href, say });
    export function loadLarge() {
        return large.delete(name);
    }
</script>

<span data-testid="filePreview">{name}</span>
