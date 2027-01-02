<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { copyPublicAddress, type Collection, type Maker } from "./api";
    import { IconCheck, IconShare } from "@wa-icons";

    export let resource: { collection: Collection } | { maker: Pick<Maker, "handle"> };
    /** A round button with the share sign, for a page's picture or its row of buttons. */
    export let icon = false;
    $: w = savedWords($locale);
    let state: "idle" | "saving" | "copied" | "byHand" | "failed" = "idle";
    let address = "";
    async function share() {
        state = "saving";
        try {
            const result = await copyPublicAddress(resource);
            address = result.address;
            state = result.copied ? "copied" : "byHand";
        } catch {
            state = "failed";
        }
    }
</script>

{#if "maker" in resource || resource.collection.state === "public"}
    <button
        type="button"
        class="pill"
        class:icon
        class:primary={"collection" in resource}
        aria-label={icon ? w.sharePage : undefined}
        data-testid={"maker" in resource ? "sharePage" : undefined}
        disabled={state === "saving"}
        on:click={share}
    >
        {#if icon}
            {#if state === "copied"}<IconCheck font-size="17" />{:else}<IconShare font-size="17" />{/if}
        {:else}
            {state === "copied" ? w.copied : "maker" in resource ? w.sharePage : w.copy}
        {/if}
    </button>
    {#if icon && state === "copied"}<p role="status" class="said">{w.copied}</p>{/if}
    {#if state === "failed"}<p role="alert">{w.failed}</p>{/if}
    {#if state === "byHand"}
        <p role="alert">{w.copyFailed}</p>
        <code class="address" dir="ltr" data-testid="savedAddress">{address}</code>
    {/if}
{/if}

<style>
    :global(.saved-gallery .buttons) button.icon,
    button.icon {
        display: grid;
        flex: none;
        place-items: center;
        width: 44px;
        height: 44px;
        padding: 0;
        border-radius: 50%;
    }
    .said {
        flex: 1 1 100%;
        font-size: 13px;
    }
</style>
