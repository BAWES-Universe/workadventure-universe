<script lang="ts">
    import type { Readable } from "svelte/store";
    import LL from "../../../i18n/i18n-svelte";
    import type { NotRead } from "../Connection/ChatConnection";
    import { IconInfoCircle } from "@wa-icons";

    /**
     * Under this person's own line that a bot in the bubble did not read: what happened and how to ask it. Only they get it (the bot
     * sends it to them alone); their line stays visible to everyone as usual. Styled like the note under a reply only they see, with
     * an info mark and none of its words, since the line itself is not private.
     */
    export let notRead: Readable<NotRead | undefined>;
    export let onAsk: () => void;
    export let onDismiss: () => void;
</script>

{#if $notRead}
    <div
        class="not-read flex flex-col items-end gap-1.5 px-4 pb-2 text-end text-xs text-white/60"
        data-testid="botNotReadNote"
    >
        <span class="flex items-center gap-1.5">
            <IconInfoCircle font-size="14" />
            <span>{$LL.chat.mentions.notRead({ bot: $notRead.bot.name })}</span>
        </span>
        <span class="flex gap-1.5">
            {#if $notRead.canAsk}
                <button
                    type="button"
                    class="min-h-[32px] rounded-full bg-white/10 px-3 text-xs font-semibold text-white"
                    data-testid="botNotReadAsk"
                    on:click={onAsk}>{$LL.chat.mentions.ask({ bot: $notRead.bot.name })}</button
                >
            {/if}
            <button
                type="button"
                class="min-h-[32px] rounded-full px-3 text-xs font-semibold text-white/70"
                data-testid="botNotReadDismiss"
                on:click={onDismiss}>{$LL.chat.mentions.gotIt()}</button
            >
        </span>
    </div>
{/if}

<style>
    /* The note sits under the line it is about, toward the sender's side of the chat, clear of the avatar column */
    .not-read {
        padding-inline-start: 56px;
    }
</style>
