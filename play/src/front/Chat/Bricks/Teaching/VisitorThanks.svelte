<script lang="ts">
    import type { Readable } from "svelte/store";
    import { visitorLine, type VisitorReceipt } from "./visitor";

    export let offer: VisitorReceipt;
    export let language: string;
    export let deleted: Readable<boolean>;

    let pending: VisitorReceipt | undefined;
    $: busy = pending === offer;
    let failed = false;
    $: ar = language.startsWith("ar");
    async function answer(action: "thank" | "dismiss" | "undo") {
        if (pending === offer || $deleted) return;
        const target = offer;
        pending = target;
        try {
            const ok = await target.tap(action);
            if (target === offer) failed = !ok;
        } finally {
            if (pending === target) pending = undefined;
        }
    }
</script>

{#if !$deleted}
    <section
        class="thanks"
        dir={ar ? "rtl" : "ltr"}
        lang={ar ? "ar" : "en"}
        aria-busy={busy}
        data-testid="visitorThanks"
    >
        <strong
            >{#if ar}هل ساعدك <bdi>{offer.brick}</bdi>؟{:else}Did <bdi>{offer.brick}</bdi> help?{/if}</strong
        >
        <p>
            {#if ar}يظهر شكرك على صفحة <bdi>{offer.brick}</bdi> وصفحة <bdi>{offer.owner}</bdi>{:else}Your thanks show on <bdi
                    >{offer.brick}</bdi
                >’s page and <bdi>{offer.owner}</bdi>’s{/if}
        </p>
        <p class="line">“{visitorLine(offer, ar)}”</p>
        {#if failed}<p role="alert">
                {ar ? "تعذّر تأكيد اختيارك. حاول مرة أخرى." : "I couldn’t confirm your choice. Try again."}
            </p>{/if}
        <div>
            {#if offer.thanked}
                <button type="button" disabled={busy} on:click={() => answer("undo")}
                    >{ar ? "التراجع عن الشكر" : "Take back thanks"}</button
                >
            {:else}
                <button class="yes" type="button" disabled={busy} on:click={() => answer("thank")}
                    >{ar ? "قل شكرًا" : "Say thanks"}</button
                >
                <button type="button" disabled={busy} on:click={() => answer("dismiss")}
                    >{ar ? "ليس الآن" : "Not now"}</button
                >
            {/if}
        </div>
    </section>
{/if}

<style>
    .thanks {
        font: inherit;
        font-size: 14px;
        line-height: 1.5;
        overflow-wrap: anywhere;
        text-align: start;
        box-sizing: border-box;
        max-width: 360px;
        margin-block: 6px 12px;
        margin-inline: 48px 12px;
        padding: 14px 15px;
        border-radius: 17px;
        border: 1px solid #45365f;
        color: #fff;
        background: #211d30;
    }
    .thanks strong {
        font-size: 16px;
    }
    p {
        font-size: 14px;
        color: #bdb8cb;
        margin: 2px 0;
    }
    .line {
        color: #dcd6ec;
    }
    div {
        display: flex;
        gap: 8px;
        flex-wrap: wrap;
        margin-top: 12px;
    }
    button {
        background: #312c40;
        min-height: 44px;
        min-width: 44px;
        color: inherit;
        padding: 8px 14px;
        border: 1px solid #413a52;
        border-radius: 99px;
        font-size: 14px;
        font-weight: 650;
        cursor: pointer;
    }
    button:disabled {
        opacity: 0.65;
    }
    button:focus-visible {
        outline: 2px solid #fff;
        outline-offset: 3px;
    }
    button.yes {
        flex: 1;
        background: linear-gradient(110deg, #8224f0, #3d4ff2);
        border: none;
    }
</style>
