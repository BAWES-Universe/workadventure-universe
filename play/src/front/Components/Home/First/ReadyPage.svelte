<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { chatSheetLayoutStore } from "../../../Chat/ChatSheetStore";
    import { keepDevices } from "../../../Home/DevicePreview";
    import DeviceCheck from "../DeviceCheck.svelte";
    import DeviceRows from "../DeviceRows.svelte";
    import HomeSheet from "../HomeSheet.svelte";

    /** Before someone walks in for the first time on this device: how they look and sound, and with what. */

    /** The room they walk in. */
    export let room: string | undefined;
    export let onReady: () => void;
    export let onBack: () => void;

    let used: { camera?: string; microphone?: string } = {};
    let devices: MediaDeviceInfo[] = [];
    let notOpened = { camera: false, microphone: false };

    $: words = $LL.home.first;
    $: phone = $chatSheetLayoutStore;

    function go() {
        keepDevices(used, notOpened);
        onReady();
    }

    // Enter walks in, on the way up: the one that ended the page before this is still down when this one opens.
    let pressed = false;
    const onAControl = ({ target }: KeyboardEvent) => target instanceof HTMLElement && target.closest("button, input");
    function onKeydown(event: KeyboardEvent) {
        if (event.key === "Enter" && !event.repeat && !onAControl(event)) pressed = true;
    }
    function onKeyup(event: KeyboardEvent) {
        if (event.key !== "Enter" || !pressed) return;
        pressed = false;
        go();
    }
</script>

<svelte:window on:keydown={onKeydown} on:keyup={onKeyup} />

<HomeSheet label={words.check()} page size="fit" {onBack}>
    <h2 slot="title" class="uh-h uh-grow heading">{words.check()}</h2>
    <div class="body" class:phone>
        <div class="uh-scroll picture"><DeviceCheck bind:used bind:devices bind:notOpened /></div>
        <div class="choices">
            <div class="uh-scroll"><DeviceRows {used} {devices} /></div>
            <div class="uh-foot">
                <button type="button" class="uh-cta" data-testid="walkInReady" on:click={go}>
                    {room ? words.walkInTo({ room }) : $LL.home.place.walkIn()}
                </button>
                <p class="note">{words.walkInNote()}</p>
            </div>
        </div>
    </div>
</HomeSheet>

<style>
    .body {
        display: grid;
        flex: 1;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        min-height: 0;
    }
    .body.phone {
        display: flex;
        flex-direction: column;
    }
    .picture {
        flex: none;
        padding: 4px 0 24px 24px;
    }
    :global([dir="rtl"]) .body:not(.phone) .picture {
        padding: 4px 24px 24px 0;
    }
    .phone .picture {
        padding: 4px 16px 14px;
    }
    .choices {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
        min-height: 0;
    }
    .note {
        margin: 0;
        color: var(--uh-mut);
        font-size: 13px;
        line-height: 1.45;
        text-align: center;
    }
    @media (max-height: 600px) {
        .choices .uh-foot {
            gap: 6px;
            padding-block: 8px;
        }
        .phone .picture {
            padding-bottom: 10px;
        }
    }
    /* A long line of a longer language goes on under itself: nothing else says what this page is for. */
    .heading {
        white-space: normal;
    }
</style>
