<script lang="ts">
    import type { Readable } from "svelte/store";
    import type { ChatMessage } from "../Connection/ChatConnection";

    /**
     * The line under "{bot} joined the discussion" in a bubble with other people: how to talk to the bot, and a button that puts
     * @{bot} in the message box. Everyone in the bubble draws their own copy; it is sent to nobody.
     */
    export let message: Pick<ChatMessage, "content" | "botTip">;
    export let onMention: (person: { id: string; name: string }) => void;

    $: bot = message.botTip?.bot;
    $: content = message.content as Readable<{ body: string }>;
</script>

<div class="message group mb-3 flex flex-col items-center justify-center" data-testid="botMentionTip">
    <span
        class="m-0 flex max-w-[86%] flex-col items-center gap-1.5 rounded-2xl border border-solid border-white/10 px-3 py-2 text-center text-xs"
    >
        <span class="messageTextBody text-white/80">{$content.body}</span>
        {#if bot}
            <button
                type="button"
                class="min-h-[32px] rounded-full bg-white/10 px-3 text-xs font-semibold text-white"
                dir="ltr"
                data-testid="botMentionTipButton"
                on:click={() => onMention(bot)}>@{bot.name}</button
            >
        {/if}
    </span>
</div>

<style>
    .message {
        overflow-wrap: anywhere;
    }
</style>
