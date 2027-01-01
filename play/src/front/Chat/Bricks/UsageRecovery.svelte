<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import type { UsageRecovery } from "./UsageRecovery";

    export let notice: UsageRecovery;
    export let line = "";

    $: words = $LL.chat.brick.usage;
    // A notice with a first paragraph of its own is a title and what it means (the approved drawing); one paragraph is just the words
    $: [first, ...rest] = line.split("\n\n");
    $: title = rest.length ? first : "";
    $: body = rest.length ? rest.join("\n\n") : first;
    // An own AI key is a way on for everyone. An App has none shown here: the notice does not say which App stopped, and not every App
    // can be finished on one's own account, so a button for it could lead nowhere
    $: ai = notice.product === "goals";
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

    // "Request assistance" is for what an own AI account can't help with: an App run-out
    let help: "new" | "pending" | "failed" = "new";
    let asked: { askedAt: string; overdue: boolean } | undefined;

    // What was asked before still shows after a reload; not knowing just leaves the button, and asking again is safe
    if (notice.product !== "goals") {
        botApiService
            .waitingAssistance(notice.product)
            .then((waiting) => (asked = asked ?? waiting))
            .catch(() => undefined);
    }

    function requestHelp() {
        if (notice.product === "goals" || help === "pending") return;
        help = "pending";
        botApiService
            .requestAssistance(notice.product, notice.botId)
            .then((askedAt) => {
                help = askedAt ? "new" : "failed";
                if (askedAt) asked = { askedAt, overdue: false };
            })
            .catch(() => (help = "failed"));
    }

    function askedWords(at: string): string {
        const date = new Date(at);
        return date.toDateString() === new Date().toDateString()
            ? words.askedToday({ time: date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) })
            : words.askedOn({ day: date.toLocaleDateString([], { day: "numeric", month: "long" }) });
    }

    function connect() {
        failedToOpen = false;
        const origin = botApiService.adminOrigin;
        if (origin) window.open(origin + "/admin/you/ai-keys", "_blank", "noopener,noreferrer");
        else failedToOpen = true;
    }
</script>

<div class="recovery" data-testid="usageRecovery">
    <!-- The Brick's words read their own way in a right-to-left app -->
    {#if title}<p class="title" dir="auto">{title}</p>{/if}
    {#if body}<p dir="auto">{body}</p>{/if}
    <div class="actions">
        {#if state !== "sent"}
            <button class="u-cta" type="button" disabled={state === "pending"} on:click|stopPropagation={ask}
                >{state === "pending" ? words.recoveryPending() : words.askForMore()}</button
            >
        {/if}
        {#if ai}
            <button type="button" aria-expanded={guide} on:click|stopPropagation={() => (guide = !guide)}
                >{words.recoveryOwnKey()}</button
            >
        {:else if !asked}
            <button type="button" disabled={help === "pending"} on:click|stopPropagation={requestHelp}
                >{help === "pending" ? words.recoveryPending() : words.requestAssistance()}</button
            >
        {/if}
    </div>
    <div role="status">
        {#if state === "sent"}<p>{words.recoverySent()}</p>{/if}
        {#if state === "failed" || help === "failed"}<p>{words.recoveryFailed()}</p>{/if}
        {#if asked}<p class="asked">{askedWords(asked.askedAt)}</p>{/if}
        {#if asked?.overdue}<p>{words.askedNoAnswer()}</p>{/if}
    </div>
    {#if ai && guide}
        <p>{words.recoveryGuideKey()}</p>
        <button class="u-cta" type="button" on:click|stopPropagation={connect}>{words.recoveryAddKey()}</button>
        {#if failedToOpen}<p role="alert">{words.recoveryNoKeys()}</p>{/if}
    {/if}
</div>

<style>
    .recovery {
        padding: 0.5rem;
        line-height: 1.45;
        overflow-wrap: anywhere;
        font-size: 0.875rem;
    }
    /* One button to a line, the full width of the card (the approved drawing) */
    .actions {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
    }
    .recovery > button {
        width: 100%;
    }
    p {
        margin: 0.5rem 0;
    }
    .asked {
        border-radius: 9999px;
        background: rgba(52, 211, 153, 0.16);
        color: rgb(110, 231, 183);
        text-align: center;
        padding: 0.5rem 1rem;
        font-weight: 700;
    }
    .title {
        font-weight: 700;
        font-size: 1rem;
    }
    button {
        border: 1px solid transparent;
        border-radius: 9999px;
        min-height: 2.5rem;
        margin: 0;
        padding: 0.5rem 1rem;
        cursor: pointer;
        font: inherit;
        font-weight: 700;
    }
    /* The main button takes the app's own call-to-action look, which a background set here would hide */
    button:not(.u-cta) {
        border-color: rgba(255, 255, 255, 0.14);
        background: rgba(255, 255, 255, 0.06);
        color: white;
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
