<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import { askCategory, replyRequestId, type BrickTellCard } from "./BrickTellCard";

    /** The buttons under something a Brick tells its owner. A place in Universe is followed by the chat's own link handling. */
    export let card: BrickTellCard;

    $: words = $LL.chat.brick.told;

    // "Write back" is one quiet button the width of the message above it (the approved drawing)
    $: answering = card.buttons.some((button) => replyRequestId(button.href));

    let writingTo: string | undefined;
    let note = "";
    let state: "writing" | "sending" | "sent" | "failed" | "tooMany" = "writing";

    let asking: "no" | "sending" | "asked" | "notNeeded" | "failed" = "no";

    function askMore(category: "replies" | "computer" | "apps") {
        if (asking === "sending") return;
        asking = "sending";
        botApiService
            .askForMoreUsage(category)
            .then(() => (asking = "asked"))
            // Orbit says "not used up" when there is nothing to ask for yet
            .catch((error: { status?: number }) => (asking = error?.status === 409 ? "notNeeded" : "failed"));
    }

    function write(requestId: string) {
        writingTo = requestId;
        state = "writing";
    }

    function send() {
        if (!writingTo || !note.trim() || state === "sending") return;
        state = "sending";
        botApiService
            .writeBackToTeam(writingTo, note.trim())
            .then((sent) => {
                state = sent ? "sent" : "failed";
                if (sent) {
                    writingTo = undefined;
                    note = "";
                }
            })
            // What was typed stays in the box, to send again
            .catch((error: { status?: number }) => (state = error?.status === 429 ? "tooMany" : "failed"));
    }
</script>

<div class="brick-tell-card" class:with-words={card.title || card.line} class:answering data-testid="brickTellCard">
    {#if card.title}
        <span class="brick-tell-title">{card.title}</span>
    {/if}
    {#if card.line}
        <span class="brick-tell-line">{card.line}</span>
    {/if}
    <div class="brick-tell-actions">
        {#each card.buttons as button, index (index)}
            {@const requestId = replyRequestId(button.href)}
            {@const category = askCategory(button.href)}
            {#if category}
                {#if asking !== "asked" && asking !== "notNeeded"}
                    <button
                        type="button"
                        class="brick-tell-button"
                        class:u-cta={index === 0}
                        class:second={index > 0}
                        disabled={asking === "sending"}
                        on:click|stopPropagation={() => askMore(category)}>{button.label}</button
                    >
                {/if}
            {:else if !requestId}
                <a
                    class="brick-tell-button"
                    class:u-cta={index === 0}
                    class:second={index > 0}
                    href={button.href}
                    target={button.href.startsWith("#") ? undefined : "_blank"}
                    rel="noreferrer noopener">{button.label}</a
                >
            {:else if !writingTo}
                <button
                    type="button"
                    class="brick-tell-button second reply"
                    on:click|stopPropagation={() => write(requestId)}>{button.label}</button
                >
            {/if}
        {/each}
    </div>
    {#if writingTo}
        <form class="brick-tell-write" on:submit|preventDefault={send}>
            <!-- What is typed here is not a chat shortcut -->
            <textarea
                bind:value={note}
                rows="3"
                maxlength="900"
                dir="auto"
                disabled={state === "sending"}
                aria-label={card.buttons.find((button) => replyRequestId(button.href))?.label}
                on:keydown|stopPropagation
                on:keyup|stopPropagation
                on:keypress|stopPropagation
            />
            <div class="brick-tell-actions">
                <button type="submit" class="brick-tell-button u-cta" disabled={state === "sending" || !note.trim()}
                    >{words.send()}</button
                >
                <button
                    type="button"
                    class="brick-tell-button second"
                    disabled={state === "sending"}
                    on:click={() => (writingTo = undefined)}>{words.cancel()}</button
                >
            </div>
        </form>
    {/if}
    {#if asking === "asked"}<span class="brick-tell-line" role="status">{words.asked()}</span>{/if}
    {#if asking === "notNeeded"}<span class="brick-tell-line" role="status">{words.notNeeded()}</span>{/if}
    {#if asking === "failed"}<span class="brick-tell-line" role="alert">{words.failed()}</span>{/if}
    {#if state === "sent"}<span class="brick-tell-line" role="status">{words.sent()}</span>{/if}
    {#if writingTo && state === "failed"}<span class="brick-tell-line" role="alert">{words.failed()}</span>{/if}
    {#if writingTo && state === "tooMany"}<span class="brick-tell-line" role="alert">{words.tooMany()}</span>{/if}
</div>

<style lang="scss">
    .brick-tell-card {
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        gap: 4px;
        /* As wide as its buttons side by side, so they wrap only when the chat is too narrow for both. */
        width: max-content;
        max-width: calc(100% - 16px);
        margin: 2px 8px 8px;
    }
    /* With words of its own it is a card; with only buttons they sit under the message. */
    .brick-tell-card.with-words {
        width: 300px;
        padding: 9px 10px 10px;
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.1);
        color: white;
    }
    .brick-tell-title {
        font-size: 13.5px;
        font-weight: 700;
        line-height: 1.3;
        overflow-wrap: anywhere;
    }
    .brick-tell-line {
        font-size: 12px;
        line-height: 1.35;
        color: rgba(255, 255, 255, 0.65);
        overflow-wrap: anywhere;
    }
    .brick-tell-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        padding-top: 2px;
    }
    .brick-tell-button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 32px;
        padding: 0 14px;
        border-radius: 9999px;
        font-size: 12px;
        font-weight: 700;
        line-height: 1;
        white-space: nowrap;
        text-decoration: none;
        color: white;
        -webkit-tap-highlight-color: transparent;
    }
    button.brick-tell-button {
        border: 0;
        cursor: pointer;
    }
    button.brick-tell-button:disabled {
        opacity: 0.5;
    }
    .brick-tell-card.answering {
        width: 300px;
    }
    .brick-tell-button.reply {
        flex: 1;
    }
    .brick-tell-write {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .brick-tell-write textarea {
        width: 100%;
        box-sizing: border-box;
        border-radius: 8px;
        border: 1px solid rgba(255, 255, 255, 0.2);
        background: rgba(0, 0, 0, 0.25);
        color: white;
        font-family: inherit;
        /* 16px keeps a phone from zooming into the box */
        font-size: 16px;
        padding: 8px;
    }
    .brick-tell-button.second {
        background: rgba(255, 255, 255, 0.1);
    }
    /* On a touch screen each button is a full 44px tap target. */
    @media (pointer: coarse) {
        .brick-tell-button {
            height: 44px;
            padding: 0 18px;
            font-size: 13px;
        }
    }
</style>
