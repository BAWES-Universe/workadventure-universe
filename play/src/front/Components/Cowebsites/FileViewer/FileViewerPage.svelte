<script lang="ts">
    import { PAGE_SANDBOX, pageFrameDocument } from "../../../FileViewer/htmlPage";
    import { decodeText } from "../../../FileViewer/textFiles";

    export let bytes: ArrayBuffer;
    export let name: string;

    const srcdoc = pageFrameDocument(decodeText(new Uint8Array(bytes), bytes.byteLength).text);
</script>

<iframe
    class="page"
    title={name}
    {srcdoc}
    sandbox={PAGE_SANDBOX}
    referrerpolicy="no-referrer"
    allow=""
    data-testid="fileViewerPage"
/>

<style>
    .page {
        flex: 1;
        min-height: 0;
        width: 100%;
        border: 0;
        background: #fff;
    }
</style>
