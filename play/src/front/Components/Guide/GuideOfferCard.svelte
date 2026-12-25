<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import {
        GUIDE_OFFER_LIFETIME_MS,
        guideOfferStates,
        takeGuideOffer,
        type GuideOffer,
    } from "../../Stores/GuideOfferStore";
    import BrickFace from "./BrickFace.svelte";

    /** "Go with Nora", under the words of a Brick that stays with its own person (game #2406). */
    export let offer: GuideOffer;

    let expired = Date.now() - offer.at >= GUIDE_OFFER_LIFETIME_MS;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    /** The guide was in the world and has left it. */
    let gone = false;
    let unsubscribeUsers: (() => void) | undefined;

    onMount(() => {
        if (!expired) {
            expiry = setTimeout(() => (expired = true), offer.at + GUIDE_OFFER_LIFETIME_MS - Date.now());
        }
        let seen = false;
        unsubscribeUsers = gameManager.getCurrentGameScene().allUsersInWorldStore.subscribe((users) => {
            const here = [...(users?.values() ?? [])].some((user) =>
                user.spaceUserId.endsWith(`_${offer.guideUserId}`)
            );
            seen ||= here;
            gone = seen && !here;
        });
    });
    onDestroy(() => {
        clearTimeout(expiry);
        unsubscribeUsers?.();
    });

    $: state = $guideOfferStates.get(offer.offerId) ?? "open";
    $: ended = state === "open" && (expired || gone);
    $: line =
        state === "asking"
            ? $LL.chat.brick.askingGuide({ name: offer.guideName })
            : state === "taken"
            ? $LL.chat.brick.goingWith({ name: offer.guideName })
            : state === "cant"
            ? $LL.chat.brick.guideCant({ name: offer.guideName })
            : ended
            ? $LL.chat.brick.offerEnded()
            : $LL.chat.brick.roomBrick();

    function go() {
        const connection = gameManager.getCurrentGameScene().connection;
        if (!connection) return;
        takeGuideOffer(offer, (guide, offerId) => connection.emitGuideCome(guide, offerId));
    }
</script>

<div class="offer" data-testid="guideOfferCard" data-state={ended ? "ended" : state}>
    <BrickFace userId={offer.guideUserId} name={offer.guideName} />
    <div class="words">
        <b dir="auto">{offer.guideName}</b>
        <span role="status">{line}</span>
    </div>
    {#if state === "open" && !ended}
        <button type="button" class="u-cta go" data-testid="guideOfferGo" on:click={go}
            >{$LL.chat.brick.goWith({ name: offer.guideName })}</button
        >
    {/if}
</div>

<style>
    .offer {
        display: flex;
        align-items: center;
        gap: 12px;
        width: min(330px, calc(100% - 28px));
        margin: 6px 14px 8px;
        padding: 12px;
        border: 1px solid rgba(167, 139, 250, 0.3);
        border-radius: 18px;
        background: rgba(255, 255, 255, 0.03);
        color: #fff;
        text-align: start;
    }
    .words {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .words b {
        font-size: 15.5px;
        line-height: 1.25;
    }
    .words span {
        font-size: 13.5px;
        line-height: 1.38;
        color: rgba(255, 255, 255, 0.62);
    }
    .go {
        flex: none;
        max-width: 55%;
        min-height: 36px;
        margin: 0;
        padding: 4px 14px;
        border-radius: 999px;
        font-size: 13.5px;
        font-weight: 700;
    }
</style>
