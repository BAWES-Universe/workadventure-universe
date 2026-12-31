<script lang="ts">
    // Download, for one thing on a Brick's computer: a file, a folder as a zip, or all of its home folder (path ""). Off from the tap until the
    // download has started, so a second tap starts no second one; a saved copy that is still being read is waited for.
    import LL from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { downloadComputerFiles } from "./BrickComputerFiles";

    export let brickId: string;
    export let kind: "file" | "folder";
    export let path = "";
    export let label: string;
    /** What is read out when "Download" alone would not say of what. */
    export let ariaLabel: string | undefined = undefined;
    export let tall = false;
    export let testId: string;

    let busy = false;

    // Said even after this button is gone: the download goes on without it
    const failed = () => warningMessageStore.addWarningMessage($LL.chat.brick.computerFiles.downloadFailed());

    function start() {
        if (busy) return;
        busy = true;
        downloadComputerFiles(brickId, kind, path, failed)
            .then((started) => {
                if (!started) failed();
            })
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
            });
    }
</script>

<PageButton {tall} {ariaLabel} disabled={busy} {testId} on:click={start}
    >{busy ? $LL.chat.brick.computerFiles.gettingReady() : label}</PageButton
>
