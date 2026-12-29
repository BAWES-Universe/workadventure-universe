<script lang="ts">
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import AppLogo from "../../Bricks/Apps/AppLogo.svelte";
    import { routeCardWords, type AppRoute } from "../../Bricks/Apps/AppRoute";

    /**
     * Two ways into one App and no pick yet: the one the Brick suggests, with a tap to use it (approved picture q-chat).
     * Pinned above the message box like the Brick's other cards, and only for its owner.
     */
    export let card: AppRoute;
    export let busy = false;
    export let onUse: () => void;
    export let onSeeBoth: () => void;

    $: words = routeCardWords(card, $LL, $locale);
</script>

<div class="route-card mx-4" data-testid="botAppRouteCard">
    <div class="route-head">
        <AppLogo name={card.appName} size={44} />
        <div class="min-w-0 flex-1">
            <b class="route-title" dir="auto">{words.title}</b>
            <p class="route-line m-0" dir="auto">{words.line}</p>
        </div>
    </div>
    <div class="route-row">
        <button type="button" class="route-go" disabled={busy} data-testid="appRouteUse" on:click={onUse}
            >{$LL.chat.brick.appRoute.use()}</button
        >
        <button type="button" class="route-see" data-testid="appRouteSeeBoth" on:click={onSeeBoth}
            >{$LL.chat.brick.appRoute.seeBoth()}</button
        >
    </div>
</div>

<style>
    .route-card {
        display: flex;
        flex-direction: column;
        gap: 12px;
        margin-bottom: 8px;
        padding: 14px;
        border-radius: 16px;
        color: #fff;
        background: linear-gradient(160deg, rgba(31, 28, 47, 0.96), rgba(20, 18, 30, 0.97));
        box-shadow: 0 0 0 1px rgba(167, 139, 250, 0.32), 0 -12px 32px -12px rgba(0, 0, 0, 0.6),
            0 0 24px -12px rgba(134, 41, 252, 0.55);
        overflow-wrap: anywhere;
    }
    .route-head {
        display: flex;
        align-items: center;
        gap: 12px;
    }
    .route-title {
        font-size: 15px;
        line-height: 20px;
    }
    .route-line {
        font-size: 13px;
        line-height: 18px;
        color: rgba(255, 255, 255, 0.64);
    }
    .route-row {
        display: flex;
        gap: 8px;
    }
    .route-row button {
        min-height: 44px;
        padding: 0 16px;
        border-radius: 999px;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .route-go {
        flex: 1;
        border: 0;
        background: linear-gradient(90deg, #8629fc, #4156f6);
        box-shadow: 0 8px 24px -10px rgba(134, 41, 252, 0.7);
    }
    .route-go:disabled {
        opacity: 0.6;
        cursor: default;
    }
    .route-see {
        border: 1px solid rgba(255, 255, 255, 0.18);
        background: rgba(255, 255, 255, 0.06);
    }
</style>
