<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { splitTentativeWord, type BotVoiceDraft } from "../../Bots/BotVoiceDraft";
    import { IconAlertCircle, IconMicrophoneOn } from "@wa-icons";

    /**
     * What a voice bot hears this person say (#1664), above their message box and for their eyes only.
     * live: the words fill in, the newest one quieter, with a caret. lost: some words did not come through, nothing was
     * sent, and the words wait for Edit, Send or Discard. Review asks for an explicit choice when intent was unclear.
     */
    export let draft: BotVoiceDraft;
    /** How many lines wait for this bot's card. */
    export let waiting = 1;
    export let onEdit: (turnId: string, botId: string) => void;
    export let onSend: (turnId: string, botId: string) => void;
    export let onDiscard: (turnId: string, botId: string) => void;

    $: lost = draft.state === "lost";
    $: review = draft.state === "review" || draft.state === "sending";
    $: live = draft.state === "live";
    $: checking = draft.state === "checking";
    $: words = live ? splitTentativeWord(draft.text) : { settled: draft.text, tentative: "" };
</script>

<div class="draft" class:lost class:checking data-testid="voiceDraft" data-state={draft.state}>
    <div class="top">
        {#if review}
            <span data-testid="voiceDraftNote" role="status" dir="auto">
                {$LL.chat.voiceDraft.uncertain({ bot: draft.botName })}
            </span>
            {#if waiting > 1}
                <span class="more" data-testid="voiceDraftWaiting" dir="auto"
                    >{$LL.chat.voiceDraft.waiting({ count: waiting })}</span
                >
            {/if}
        {:else if lost}
            <IconAlertCircle font-size="14" />
            <span data-testid="voiceDraftNote">{$LL.chat.voiceDraft.lost()}</span>
        {:else if checking}
            <span data-testid="voiceDraftNote" role="status" dir="auto"
                >{$LL.chat.voiceDraft.checking({ bot: draft.botName })}</span
            >
        {:else}
            <span class="rec" />
            <IconMicrophoneOn font-size="14" />
            <span data-testid="voiceDraftNote">{$LL.chat.voiceDraft.onlyYou()}</span>
        {/if}
    </div>
    <div class="words" dir="auto" data-testid="voiceDraftWords">
        {words.settled}<span class="tail">{words.tentative}</span>{#if live}<span class="caret" />{/if}
    </div>
    {#if draft.state === "review" && draft.byVoice}
        <div class="say" data-testid="voiceDraftSay" dir="auto">
            {$LL.chat.voiceDraft.sayYes({ bot: draft.botName })}
        </div>
    {/if}
    {#if !live && !checking}
        <div class="acts">
            <button
                type="button"
                class="b"
                data-testid="voiceDraftEdit"
                on:click={() => onEdit(draft.turnId, draft.botId)}
            >
                {$LL.chat.voiceDraft.edit()}
            </button>
            <button
                type="button"
                class="b go"
                disabled={draft.state === "sending"}
                data-testid="voiceDraftSend"
                on:click={() => onSend(draft.turnId, draft.botId)}
            >
                {$LL.chat.voiceDraft.send()}
            </button>
            <button
                type="button"
                class="b"
                data-testid="voiceDraftDiscard"
                on:click={() => onDiscard(draft.turnId, draft.botId)}
            >
                {$LL.chat.voiceDraft.discard()}
            </button>
        </div>
    {/if}
</div>

<style>
    .draft {
        margin: 0 12px 8px;
        padding: 10px 14px;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.05);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.35);
        color: #fff;
    }
    .top {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        font-weight: 600;
        color: rgba(255, 255, 255, 0.6);
    }
    .more {
        margin-inline-start: auto;
        white-space: nowrap;
    }
    .say {
        margin-top: 8px;
        font-size: 13px;
        font-weight: 600;
        color: #c4b5fd;
    }
    .lost .top {
        color: #f5c27a;
    }
    .rec {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: linear-gradient(135deg, #8629fc, #4156f6);
        box-shadow: 0 0 0 3px rgba(134, 41, 252, 0.3);
    }
    .words {
        margin-top: 4px;
        font-size: 15px;
        line-height: 1.4;
        overflow-wrap: anywhere;
    }
    .checking .words {
        color: rgba(255, 255, 255, 0.6);
    }
    .tail {
        color: rgba(255, 255, 255, 0.45);
    }
    .caret {
        display: inline-block;
        width: 2px;
        height: 16px;
        margin-left: 2px;
        vertical-align: -3px;
        background: #a78bfa;
    }
    .acts {
        display: flex;
        gap: 8px;
        margin-top: 10px;
    }
    .b {
        height: 44px;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
    }
    .b.go {
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .b:disabled {
        opacity: 0.6;
        cursor: progress;
    }
    .b:focus-visible {
        outline: 2px solid rgba(196, 181, 253, 0.9);
        outline-offset: 2px;
    }
</style>
