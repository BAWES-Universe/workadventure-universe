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
    /** A Brick also says how long it answers. */
    export let brick = false;

    $: page = $LL.mapEditor.edit.bots.page;
    $: brief = sayBrief(bot.chatInstructions, page.say.none());

    // Nothing saved is how a Brick made before the setting answers: as long as it needs
    $: length = bot.behaviorConfig?.answerLength === "short" ? "short" : "full";
    $: lengths = [
        { value: "short", label: page.say.short(), testId: "bot-answers-short" },
        { value: "full", label: page.say.asNeeded(), testId: "bot-answers-full" },
    ];

    function pick(answerLength: string) {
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
    {#if brick}
        <div class="bp-answers">{page.say.answers()}</div>
        <PageSegment label={page.say.answers()} options={lengths} value={length} onPick={pick} />
    {/if}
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
    .bp-answers {
        margin: 12px 2px 6px;
        font-size: 13px;
        font-weight: 600;
        color: rgba(244, 242, 250, 0.86);
    }
    .bp-text::placeholder {
        color: rgba(244, 242, 250, 0.42);
    }
    .bp-text:focus-visible {
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.6);
    }
</style>
