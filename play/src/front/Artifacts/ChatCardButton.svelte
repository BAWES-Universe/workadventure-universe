<script lang="ts">
    /** The look of an artifact's card in the chat (name, one line, Open), for anything else that opens in the window.
        The same as the foot of ArtifactCardView, as one button and with no picture: change the two together. */
    import LL from "../../i18n/i18n-svelte";
    import { IconWorld } from "../Components/Icons";

    export let title: string;
    export let sub: string;
    export let ariaLabel: string;
    export let open = false;
    export let disabled = false;
    export let testid: string;
</script>

<button type="button" class="artifact-card" class:open aria-label={ariaLabel} data-testid={testid} {disabled} on:click>
    <span class="foot">
        <span class="text">
            <span class="name" dir="auto">{title}</span>
            <span class="sub">
                <span class="kind" aria-hidden="true"><IconWorld font-size="15" /></span>
                <span>{sub}</span>
            </span>
        </span>
        <span class="cta">{$LL.chat.artifacts.cardOpen()}</span>
    </span>
</button>

<style>
    /* The frame is the button and its inside is one row, so the narrow rules below measure the card's own width. */
    .artifact-card {
        display: block;
        container-type: inline-size;
        width: 100%;
        min-width: 230px;
        box-sizing: border-box;
        margin: 0;
        padding: 0;
        border: 1px solid rgba(167, 139, 250, 0.26);
        border-radius: 20px;
        background: #211d30;
        box-shadow: 0 14px 34px -14px rgba(0, 0, 0, 0.7);
        color: #fff;
        font: inherit;
        text-align: start;
        cursor: pointer;
    }
    .foot {
        display: flex;
        align-items: center;
        gap: 12px;
        padding-block: 12px;
        padding-inline: 14px 12px;
    }
    .artifact-card:disabled {
        cursor: default;
    }
    .artifact-card:focus-visible {
        outline: 2px solid #c4b5fd;
        outline-offset: 2px;
    }
    /* Soft violet when it is the one that is open. */
    .artifact-card.open {
        border-color: rgba(167, 139, 250, 0.75);
        background: #2a2244;
    }
    .text {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
    }
    .name {
        font-size: 15.5px;
        font-weight: 700;
        line-height: 1.25;
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        overflow: hidden;
        overflow-wrap: anywhere;
        text-align: start;
    }
    .sub {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-top: 2px;
        font-size: 13.5px;
        line-height: 1.38;
        color: rgba(255, 255, 255, 0.62);
    }
    .kind {
        flex: none;
        display: grid;
        place-items: center;
    }
    .cta {
        flex: none;
        display: inline-flex;
        align-items: center;
        height: 36px;
        padding: 0 16px;
        border-radius: 99px;
        background: linear-gradient(90deg, #8629fc, #4156f6);
        box-shadow: 0 8px 24px -10px rgba(134, 41, 252, 0.7);
        font-size: 13.5px;
        font-weight: 700;
        white-space: nowrap;
    }
    /* A computer's chat leaves the card less room: tighter, so the line under the title stays on one line. */
    @container (max-width: 279px) {
        .foot {
            gap: 8px;
            padding-inline: 10px 8px;
        }
        .name {
            font-size: 14.5px;
        }
        .sub {
            gap: 4px;
            font-size: 12.5px;
        }
        .cta {
            padding: 0 11px;
        }
    }
</style>
