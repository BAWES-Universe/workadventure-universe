<script lang="ts">
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { waitLine } from "./BrickVisit";
    import { comeFailures } from "./BrickVisitLine";
    import type { BrickVisitDid } from "./BrickVisitField";
    import { IconHome } from "@wa-icons";

    /** The centred line under a Brick's reply about its visit: it left the room, or why it could not come. */
    export let messageId: string;
    export let visit: BrickVisitDid;
    export let name: string;

    $: failure = $comeFailures.get(messageId);
    $: line =
        visit.did === "left"
            ? visit.place
                ? $LL.chat.brick.leftPlace({ name, place: visit.place })
                : $LL.chat.brick.leftRoom({ name })
            : !failure
            ? undefined
            : typeof failure.outcome === "object" && "retryAt" in failure.outcome
            ? waitLine($LL.chat.brick, $locale, { name, ...failure.outcome })
            : typeof failure.outcome === "object"
            ? $LL.chat.brick.bringAlongLivesIn({ room: failure.outcome.livesIn })
            : failure.outcome === "not_taken"
            ? $LL.chat.brick.notTaken({ place: failure.place, name })
            : failure.outcome === "off"
            ? $LL.chat.brick.isOff({ name })
            : failure.outcome === "not_yet"
            ? $LL.chat.brick.bringAlongNotYet({ name })
            : $LL.chat.brick.bringAlongFailed({ name });
</script>

{#if line}
    <p class="note" data-testid="brickVisitNote">
        {#if visit.did === "left"}<IconHome font-size="15" aria-hidden="true" />{/if}
        <span>{line}</span>
    </p>
{/if}

<style>
    .note {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 7px;
        margin: 4px 16px 8px;
        font-size: 13.5px;
        line-height: 1.38;
        text-align: center;
        color: rgba(255, 255, 255, 0.62);
    }
    .note :global(svg) {
        flex: none;
    }
</style>
