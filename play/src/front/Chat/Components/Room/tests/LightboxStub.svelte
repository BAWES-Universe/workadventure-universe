<script lang="ts">
    export let show = false;
    export let imagePreview: string | undefined = undefined;
</script>

<span data-testid="lightbox" data-show={show} data-preview={imagePreview} />
