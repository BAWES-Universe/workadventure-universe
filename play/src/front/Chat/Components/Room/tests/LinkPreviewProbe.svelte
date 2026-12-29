<!-- A stand-in for the parts of a message that this test does not look at; it shows that the link preview was drawn, and the words it was given -->
<script lang="ts">
    export let body: string | undefined = undefined;
</script>

<span data-testid="linkPreviewProbe" data-body={body} />
