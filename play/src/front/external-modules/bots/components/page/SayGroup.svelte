<script lang="ts">
    // Personality: who the bot is when it talks, what it is told before every chat.
    import LL from "../../../../../i18n/i18n-svelte";
    import type { BotData } from "../../types";
    import { sayBrief } from "../../sayBrief";
    import PageGroup from "./PageGroup.svelte";
    import { IconMoodSmile } from "@wa-icons";

    export let bot: BotData;
    export let open: boolean;
    export let onToggle: (id: string) => void;
    /** Typing: the page saves once typing stops. */
    export let onChange: (bot: BotData, typing: boolean) => void;
    /** A Brick of one's own also takes this from its chat; a room's bot does not, so it is not offered there. */
    export let brick = false;

    $: page = $LL.mapEditor.edit.bots.page;
    $: brief = sayBrief(bot.chatInstructions, page.say.none());

    // "How much your Brick says" (approved 25 Dec 2026). A Brick that never had the setting has none picked: it answers as before.
    type Length = "match" | "short" | "full";
    let length: Length | undefined;
    $: saved = bot.behaviorConfig?.answerLength;
    $: length = saved === "match" || saved === "short" || saved === "full" ? saved : undefined;
    $: name = bot.name || "Brick";
    $: lengths = [
        {
            value: "match" as const,
            label: page.say.answerMatch(),
            hint: page.say.answerMatchHint(),
            tag: page.say.answerMatchTag(),
            example: page.say.exampleMatch(),
        },
        {
            value: "short" as const,
            label: page.say.answerShort(),
            hint: page.say.answerShortHint(),
            tag: "",
            example: page.say.exampleShort(),
        },
        {
            value: "full" as const,
            label: page.say.answerFull(),
            hint: page.say.answerFullHint(),
            tag: "",
            example: page.say.exampleFull(),
        },
    ];
    $: picked = lengths.find((option) => option.value === length);

    function pickLength(answerLength: Length) {
        if (answerLength !== length)
            onChange({ ...bot, behaviorConfig: { ...bot.behaviorConfig, answerLength } }, false);
    }

    /** Arrow keys move the choice, as in any group of radio buttons. */
    function moveChoice(event: KeyboardEvent, index: number) {
        const step =
            event.key === "ArrowDown" || event.key === "ArrowRight"
                ? 1
                : event.key === "ArrowUp" || event.key === "ArrowLeft"
                ? -1
                : 0;
        if (!step) return;
        event.preventDefault();
        const next = (index + step + lengths.length) % lengths.length;
        pickLength(lengths[next].value);
        const group = (event.currentTarget as HTMLElement).parentElement;
        (group?.children[next] as HTMLElement | undefined)?.focus();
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
        <span class="bp-length-title">{page.say.howMuch({ name })}</span>
        {#if brick}<p class="bp-length-hint">{page.say.orInChat({ name })}</p>{/if}
        <div class="bp-choices" role="radiogroup" aria-label={page.say.howMuch({ name })}>
            {#each lengths as option, index (option.value)}
                <button
                    type="button"
                    role="radio"
                    class="bp-choice"
                    class:on={option.value === length}
                    aria-checked={option.value === length}
                    tabindex={option.value === length || (!length && index === 0) ? 0 : -1}
                    data-testid="bot-answer-{option.value}"
                    on:click={() => pickLength(option.value)}
                    on:keydown={(event) => moveChoice(event, index)}
                >
                    <span class="bp-choice-top">
                        <span class="bp-choice-dot" aria-hidden="true" />
                        <span class="bp-choice-name">{option.label}</span>
                        {#if option.tag}<span class="bp-choice-tag">{option.tag}</span>{/if}
                    </span>
                    <span class="bp-choice-hint">{option.hint}</span>
                </button>
            {/each}
        </div>
        {#if picked}
            <div class="bp-example" data-testid="bot-answer-example">
                <span class="bp-example-title">{page.say.exampleWith({ choice: picked.label })}</span>
                <p class="bp-example-mine">{page.say.exampleQuestion()}</p>
                <p class="bp-example-theirs">{picked.example}</p>
            </div>
        {/if}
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
        margin-top: 16px;
    }
    .bp-length-title {
        font-size: 17px;
        font-weight: 700;
        line-height: 1.3;
        color: #fff;
    }
    .bp-length-hint {
        margin: 3px 0 0;
        font-size: 13px;
        line-height: 1.45;
        color: rgba(244, 242, 250, 0.62);
    }
    .bp-choices {
        display: flex;
        flex-direction: column;
        gap: 10px;
        margin-top: 12px;
    }
    .bp-choice {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 5px;
        width: 100%;
        margin: 0;
        padding: 14px 16px;
        border: 1px solid rgba(255, 255, 255, 0.09);
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.04);
        font: inherit;
        text-align: start;
        color: #fff;
    }
    .bp-choice.on {
        border-color: #a78bfa;
        background: rgba(134, 41, 252, 0.16);
    }
    .bp-choice:focus-visible {
        outline: 2px solid #c4b5fd;
        outline-offset: 2px;
    }
    .bp-choice-top {
        display: flex;
        align-items: center;
        gap: 10px;
    }
    .bp-choice-dot {
        flex: none;
        width: 22px;
        height: 22px;
        border: 2px solid rgba(255, 255, 255, 0.35);
        border-radius: 50%;
    }
    .bp-choice.on .bp-choice-dot {
        border-color: #a78bfa;
        background: radial-gradient(circle, #a78bfa 0 5.5px, transparent 6px);
    }
    .bp-choice-name {
        flex: 1;
        min-width: 0;
        font-size: 16px;
        font-weight: 700;
    }
    .bp-choice-tag {
        padding: 3px 10px;
        border-radius: 999px;
        background: rgba(167, 139, 250, 0.25);
        font-size: 11.5px;
        font-weight: 700;
    }
    .bp-choice-hint {
        padding-inline-start: 32px;
        font-size: 13px;
        line-height: 1.45;
        color: rgba(244, 242, 250, 0.62);
    }
    .bp-example {
        display: flex;
        flex-direction: column;
        gap: 10px;
        margin-top: 20px;
    }
    .bp-example-title {
        font-size: 13px;
        font-weight: 700;
        color: #b4a2ff;
    }
    .bp-example p {
        max-width: 88%;
        margin: 0;
        padding: 10px 14px;
        font-size: 14px;
        line-height: 1.4;
        color: #fff;
    }
    .bp-example-mine {
        align-self: flex-end;
        border-radius: 18px;
        border-end-end-radius: 5px;
        background: linear-gradient(90deg, #8629fc, #4156f6);
    }
    .bp-example-theirs {
        align-self: flex-start;
        border-radius: 18px;
        border-start-start-radius: 5px;
        background: #1b2a41;
    }
</style>
