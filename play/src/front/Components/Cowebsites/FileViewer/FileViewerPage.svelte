<script lang="ts">
    import { PAGE_SANDBOX, pageFrameDocument } from "../../../FileViewer/htmlPage";
    import { keepTyping } from "../../../FileViewer/keepTyping";
    import { decodeText } from "../../../FileViewer/textFiles";

    export let bytes: ArrayBuffer;
    export let name: string;

    const srcdoc = pageFrameDocument(decodeText(new Uint8Array(bytes), bytes.byteLength).text);
</script>

<div class="box">
    <iframe
        class="page"
        title={name}
        {srcdoc}
        sandbox={PAGE_SANDBOX}
        referrerpolicy="no-referrer"
        allow=""
        data-testid="fileViewerPage"
        use:keepTyping
    />
</div>

<style>
    .box {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-height: 0;
        width: 100%;
    }

    .page {
        flex: 1;
        min-height: 0;
        width: 100%;
        border: 0;
        background: #fff;
    }
</style>
