<script lang="ts">
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { letterOf, tintOf } from "./Directory";

    /**
     * An App's picture: its logo from Orbit's own picture route, or its first letter on a steady colour when it has none or the
     * picture does not load. The letter is drawn first, so a row never jumps when the logo arrives.
     */
    export let name: string;
    /** The path Orbit sent (`/api/me/apps/logo/<key>`), or null */
    export let logo: string | null = null;
    export let size = 38;

    let failed = false;
    $: src = logo ? botApiService.appLogoUrl(logo) : null;
    // A different logo gets its own chance to load
    $: if (src) failed = false;
</script>

<span
    class="al"
    class:pic={src && !failed}
    style="width:{size}px;height:{size}px;border-radius:{Math.round(size * 0.26)}px;font-size:{Math.round(
        size * 0.42
    )}px;--tint:{tintOf(name)}"
    aria-hidden="true"
    data-testid="appLogo"
>
    {#if src && !failed}
        <img {src} alt="" loading="lazy" decoding="async" on:error={() => (failed = true)} />
    {:else}
        {letterOf(name)}
    {/if}
</span>

<style>
    .al {
        display: grid;
        place-items: center;
        flex: none;
        overflow: hidden;
        background: var(--tint);
        font-weight: 700;
        color: #fff;
        user-select: none;
    }
    .al.pic {
        background: #fff;
    }
    .al img {
        width: 100%;
        height: 100%;
        object-fit: contain;
        padding: 12%;
        box-sizing: border-box;
    }
</style>
