<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import type { UsageRecovery } from "./UsageRecovery";

    export let notice: UsageRecovery;
    export let line = "";

    $: words = $LL.chat.brick.usage;
    $: ai = notice.product === "goals";
    $: search = notice.product === "instant";
    let guide = false;
    let failedToOpen = false;
    let state: "new" | "pending" | "sent" | "failed" = "new";

    function ask() {
        if (state === "pending" || state === "sent") return;
        state = "pending";
        botApiService
            .askForAppUsage(notice.product, notice.botId)
            .then((sent) => (state = sent ? "sent" : "failed"))
            .catch(() => (state = "failed"));
    }

    async function connect() {
        failedToOpen = false;
        if (ai) {
            const origin = botApiService.adminOrigin;
            if (origin) window.open(origin + "/admin/you/ai-keys", "_blank", "noopener,noreferrer");
            else failedToOpen = true;
            return;
        }
        try {
            const { openAppsPage } = await import("./Apps/OpenApps");
            openAppsPage(search ? { search: "search" } : {});
        } catch {
            failedToOpen = true;
        }
    }
</script>

<div class="recovery" data-testid="usageRecovery">
    {#if line}<p>{line}</p>{/if}
    <div class="actions">
        {#if state !== "sent"}
            <button class="primary" type="button" disabled={state === "pending"} on:click|stopPropagation={ask}
                >{state === "pending" ? words.recoveryPending() : words.askForMore()}</button
            >
        {/if}
        <button type="button" aria-expanded={guide} on:click|stopPropagation={() => (guide = !guide)}
            >{ai ? words.recoveryOwnKey() : search ? words.recoveryOwnSearch() : words.recoveryOwnApp()}</button
        >
    </div>
    <div role="status">
        {#if state === "sent"}<p>{words.recoverySent()}</p>{/if}
        {#if state === "failed"}<p>{words.recoveryFailed()}</p>{/if}
    </div>
    {#if guide}
        <p>{ai ? words.recoveryGuideKey() : words.recoveryGuideApp()}</p>
        <button class="primary" type="button" on:click|stopPropagation={connect}
            >{ai ? words.recoveryAddKey() : words.recoveryConnect()}</button
        >
        {#if failedToOpen}<p role="alert">{ai ? words.recoveryNoKeys() : words.recoveryFailed()}</p>{/if}
    {/if}
</div>

<style>
    .recovery {
        padding: 0.5rem;
        line-height: 1.45;
        overflow-wrap: anywhere;
        font-size: 0.875rem;
    }
    .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
    }
    p {
        margin: 0.5rem 0;
    }
    button {
        border: 1px solid currentColor;
        border-radius: 0.625rem;
        min-height: 2.5rem;
        padding: 0.5rem 0.75rem;
        cursor: pointer;
        font: inherit;
        font-weight: 600;
    }
    button.primary {
        color: white;
        background: #076858;
        border-color: #076858;
    }
    button:focus-visible {
        outline: 2px solid currentColor;
        outline-offset: 2px;
    }
    button:disabled {
        opacity: 0.7;
        cursor: progress;
    }
</style>
