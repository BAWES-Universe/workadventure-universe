<script lang="ts">
    import { closeModal } from "svelte-modals";
    import LL from "../../../i18n/i18n-svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import type { SuggestionSent } from "../../external-modules/bots/services/BotApiService";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import type { BrickSuggestion } from "./BrickSuggestion";
    import { cancelSuggestion, readSuggestion, suggestionStates } from "./BrickSuggestionStore";
    import BrickSheet from "./BrickSheet.svelte";

    /**
     * "Your suggestion" (approved item 39): exactly what would go to the Universe team, before it goes. Their exact words and "remember
     * this as mine" are off unless ticked; the second is what gets them one message when it is live, and it can be taken back. Once sent
     * it shows what went, with Take it back for 24 hours.
     */
    export let isOpen: boolean;
    export let suggestion: BrickSuggestion;

    let title = suggestion.title;
    let change = suggestion.change;
    let words = suggestion.words;
    let includeWords = false;
    let mine = false;
    let editing = false;
    let busy = false;
    let problem: "cleaned" | "failed" | "limit" | "too_late" | "sign_in" | null = null;

    void readSuggestion(suggestion.token);
    $: status = $suggestionStates.get(suggestion.token);
    $: state = status?.state;
    $: canRemember = status?.canRemember === true;

    function sent(answer: SuggestionSent | null) {
        if (answer?.sent === true) return readSuggestion(suggestion.token);
        if (answer?.reason === "taken_back") return readSuggestion(suggestion.token);
        if (answer?.reason === "cleaned") {
            // Nothing went: they see what would, and press Send again
            title = answer.title;
            change = answer.change;
            if (includeWords) words = answer.words;
            problem = "cleaned";
        } else problem = answer?.reason === "limit" || answer?.reason === "sign_in" ? answer.reason : "failed";
        return undefined;
    }

    function send() {
        if (busy) return;
        busy = true;
        problem = null;
        void botApiService
            .sendBrickSuggestion({
                token: suggestion.token,
                title,
                change,
                ...(includeWords && words ? { words } : {}),
                mine: mine && canRemember,
            })
            .then(sent)
            .finally(() => (busy = false));
    }

    async function takeBack() {
        busy = true;
        problem = null;
        const answer = await botApiService.takeBackBrickSuggestion(suggestion.token);
        if (answer === "taken") await readSuggestion(suggestion.token);
        else problem = answer;
        busy = false;
    }

    async function forget(id: string) {
        busy = true;
        problem = null;
        if (await botApiService.forgetBrickSuggestion(id)) await readSuggestion(suggestion.token);
        else problem = "failed";
        busy = false;
    }

    function cancel() {
        cancelSuggestion(suggestion.token);
        closeModal();
    }
</script>

{#if isOpen}
    <BrickSheet title={$LL.chat.brick.suggestion.sheetTitle()} testId="brickSuggestionSheet">
        {#if state === "sent" && status}
            <dl>
                <dt>{$LL.chat.brick.report.title()}</dt>
                <dd dir="auto">{status.title}</dd>
                <dt>{$LL.chat.brick.suggestion.change()}</dt>
                <dd dir="auto">{status.change}</dd>
                {#if status.words}
                    <dt>{$LL.chat.brick.report.words()}</dt>
                    <dd dir="auto">{status.words}</dd>
                {/if}
            </dl>
            <p class="hint">{$LL.chat.brick.report.sent()}</p>
            {#if status.mine && status.id}
                <p class="hint" data-testid="brickSuggestionMine">{$LL.chat.brick.suggestion.remembered()}</p>
                <div class="two">
                    <PageButton
                        tall
                        disabled={busy}
                        testId="brickSuggestionForget"
                        on:click={() => status?.id && forget(status.id)}
                        >{$LL.chat.brick.suggestion.forget()}</PageButton
                    >
                </div>
            {/if}
        {:else if state === "taken_back"}
            <p class="hint">{$LL.chat.brick.report.takenBack()}</p>
        {:else}
            <label class="field">
                <span>{$LL.chat.brick.report.title()}</span>
                {#if editing}
                    <input dir="auto" maxlength="80" data-testid="brickSuggestionTitle" bind:value={title} />
                {:else}
                    <p dir="auto">{title}</p>
                {/if}
            </label>
            <label class="field">
                <span>{$LL.chat.brick.suggestion.change()}</span>
                {#if editing}
                    <textarea
                        dir="auto"
                        rows="3"
                        maxlength="280"
                        data-testid="brickSuggestionChange"
                        bind:value={change}
                    />
                {:else}
                    <p dir="auto">{change}</p>
                {/if}
            </label>
            {#if words}
                <label class="tick">
                    <input type="checkbox" data-testid="brickSuggestionWords" bind:checked={includeWords} />
                    <span>{$LL.chat.brick.suggestion.includeWords()}</span>
                </label>
                {#if includeWords}
                    <p class="quote" dir="auto">{words}</p>
                {/if}
            {/if}
            <label class="tick">
                <input
                    type="checkbox"
                    data-testid="brickSuggestionMineTick"
                    disabled={!canRemember}
                    bind:checked={mine}
                />
                <span>{$LL.chat.brick.suggestion.mine()}</span>
            </label>
            <p class="hint under">
                {canRemember ? $LL.chat.brick.suggestion.tickToHear() : $LL.chat.brick.suggestion.signInToHear()}
            </p>
            <p class="hint">{$LL.chat.brick.suggestion.only()}</p>
        {/if}
        {#if problem}
            <p class="hint" role="alert" data-testid="brickSuggestionProblem">
                {problem === "cleaned"
                    ? $LL.chat.brick.suggestion.cleaned()
                    : problem === "limit"
                    ? $LL.chat.brick.suggestion.limit()
                    : problem === "too_late"
                    ? $LL.chat.brick.report.tooLate()
                    : problem === "sign_in"
                    ? $LL.chat.brick.suggestion.signInToHear()
                    : $LL.chat.brick.suggestion.failed()}
            </p>
        {/if}
        {#if state === "sent"}
            <div class="two">
                <PageButton tall go testId="brickSuggestionDone" on:click={closeModal}
                    >{$LL.chat.brick.report.done()}</PageButton
                >
                {#if status?.canTakeBack}
                    <PageButton tall danger disabled={busy} testId="brickSuggestionTakeBack" on:click={takeBack}
                        >{$LL.chat.brick.report.takeBack()}</PageButton
                    >
                {/if}
            </div>
        {:else if state !== "taken_back"}
            <div class="one">
                <PageButton
                    tall
                    go
                    disabled={busy || !title.trim() || !change.trim()}
                    testId="brickSuggestionSend"
                    on:click={send}>{$LL.chat.brick.suggestion.send()}</PageButton
                >
            </div>
            <div class="two">
                <PageButton tall disabled={editing} testId="brickSuggestionEdit" on:click={() => (editing = true)}
                    >{$LL.chat.brick.suggestion.edit()}</PageButton
                >
                <PageButton tall testId="brickSuggestionCancel" on:click={cancel}
                    >{$LL.chat.brick.suggestion.cancel()}</PageButton
                >
            </div>
        {/if}
    </BrickSheet>
{/if}

<style>
    dl,
    dd,
    p {
        margin: 0;
    }
    dt,
    .field > span {
        font-size: 10.5px;
        font-weight: 600;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: rgba(244, 242, 250, 0.64);
    }
    dd,
    .field p {
        margin: 2px 0 10px;
        font-size: 14px;
        line-height: 1.4;
        overflow-wrap: anywhere;
    }
    .field {
        display: flex;
        flex-direction: column;
        gap: 4px;
        margin: 0;
    }
    .field input,
    .field textarea {
        box-sizing: border-box;
        width: 100%;
        padding: 10px 12px;
        border: 1px solid rgba(255, 255, 255, 0.18);
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.06);
        font: inherit;
        font-size: 16px;
        color: #fff;
    }
    .tick {
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 32px;
        margin: 0;
        font-size: 14px;
    }
    .tick input {
        appearance: none;
        display: grid;
        place-content: center;
        width: 20px;
        height: 20px;
        margin: 0;
        flex: none;
        border: 2px solid rgba(255, 255, 255, 0.28);
        border-radius: 6px;
        background: transparent;
        cursor: pointer;
    }
    .tick input:checked {
        border-color: transparent;
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .tick input:checked::before {
        content: "";
        width: 5px;
        height: 10px;
        margin-bottom: 3px;
        border: solid #fff;
        border-width: 0 2px 2px 0;
        transform: rotate(45deg);
    }
    .tick input:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .tick input:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .quote {
        font-size: 13px;
        padding-inline-start: 30px;
        overflow-wrap: anywhere;
    }
    .hint {
        font-size: 12.5px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
    }
    .under {
        margin-top: -8px;
        padding-inline-start: 30px;
    }
    .one,
    .two {
        display: flex;
        gap: 10px;
    }
    .one > :global(*),
    .two > :global(*) {
        flex: 1;
    }
</style>
