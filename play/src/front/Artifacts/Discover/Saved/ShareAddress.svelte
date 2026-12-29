<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { copyPublicAddress, type Collection, type Maker } from "./api";

    export let resource: { collection: Collection } | { maker: Maker };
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
        class:primary={"collection" in resource}
        disabled={state === "saving"}
        on:click={share}
    >
        {state === "copied" ? w.copied : "maker" in resource ? w.sharePage : w.copy}
    </button>
    {#if state === "failed"}<p role="alert">{w.failed}</p>{/if}
    {#if state === "byHand"}
        <p role="alert">{w.copyFailed}</p>
        <code class="address" dir="ltr" data-testid="savedAddress">{address}</code>
    {/if}
{/if}
