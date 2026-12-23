<script lang="ts">
    // Personality: who the bot is when it talks, what it is told before every chat.
    import LL from "../../../../../i18n/i18n-svelte";
    import type { BotData } from "../../types";
    import { sayBrief } from "../../sayBrief";
    import PageGroup from "./PageGroup.svelte";
    import PageSegment from "./PageSegment.svelte";
    import { IconMoodSmile } from "@wa-icons";

    export let bot: BotData;
    export let open: boolean;
    export let onToggle: (id: string) => void;
    /** Typing: the page saves once typing stops. */
    export let onChange: (bot: BotData, typing: boolean) => void;

    $: page = $LL.mapEditor.edit.bots.page;
    $: brief = sayBrief(bot.chatInstructions, page.say.none());

    // A Brick that never had the setting answers as before it: "Any length"
    let length: "short" | "any";
    $: length = bot.behaviorConfig?.answerLength === "short" ? "short" : "any";
    $: lengths = [
        { value: "short" as const, label: page.say.answerShort(), testId: "bot-answer-short" },
        { value: "any" as const, label: page.say.answerAny(), testId: "bot-answer-any" },
    ];

    function pickLength(answerLength: "short" | "any") {
        if (answerLength !== length)
            onChange({ ...bot, behaviorConfig: { ...bot.behaviorConfig, answerLength } }, false);
    }

    function type(event: Event) {
        onChange({ ...bot, chatInstructions: (event.currentTarget as HTMLTextAreaElement).value }, true);
    }
</script>

<PageGroup id="say" icon={IconMoodSmile} title={page.say.title()} {brief} {open} {onToggle}>
    <textarea
        class="bp-text"
        rows="8"
        value={bot.chatInstructions ?? ""}
        placeholder={$LL.actionbar.botEditorModule.chatInstructionsPlaceholder()}
        aria-label={page.say.title()}
        data-testid="bot-chat-instructions"
        on:input={type}
    />
    <div class="bp-length" data-testid="bot-answer-length">
        <span class="bp-length-title">{page.say.answerLength()}</span>
        <PageSegment label={page.say.answerLength()} options={lengths} value={length} onPick={pickLength} />
        <p class="bp-length-hint">{length === "short" ? page.say.answerShortHint() : page.say.answerAnyHint()}</p>
    </div>
</PageGroup>

<style>
    .bp-text {
        width: 100%;
        min-height: 140px;
        margin: 0;
        padding: 10px 12px;
        border: 0;
        border-radius: 12px;
        background: rgba(0, 0, 0, 0.25);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.18);
        font: inherit;
        font-size: 14px;
        line-height: 1.45;
        color: #fff;
        resize: vertical;
        outline: none;
    }
    .bp-text::placeholder {
        color: rgba(244, 242, 250, 0.42);
    }
    .bp-text:focus-visible {
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.6);
    }
    .bp-length {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-top: 12px;
    }
    .bp-length-title {
        font-size: 13px;
        font-weight: 600;
        color: #fff;
    }
    .bp-length-hint {
        margin: 0;
        font-size: 12.5px;
        line-height: 1.45;
        color: rgba(244, 242, 250, 0.62);
    }
</style>
