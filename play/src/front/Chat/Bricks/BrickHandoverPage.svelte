<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import PanelHeader from "../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { HANDOVER_LINE_MAX, readHandoverDraft, saveHandover, type HandoverNote } from "./BrickHandover";
    import "./BrickGroups.css";

    /**
     * "<Name>'s handover" (universe-ux #145): the note the Brick writes before it is deleted. It opens with nothing ticked;
     * only the ticked lines are saved, as the person left them.
     */
    export let botId: string;
    export let name: string;
    export let onBack: () => void;

    type Part = "did" | "learned" | "open" | "goodbye";
    interface Line {
        part: Part;
        text: string;
        ticked: boolean;
    }
    const PARTS: Part[] = ["did", "learned", "open", "goodbye"];

    let state: "writing" | "ready" | "limit" | "failed" = "writing";
    let lines: Line[] = [];
    let editing: number | undefined;
    let saving = false;

    $: titles = {
        did: $LL.chat.brick.handover.did(),
        learned: $LL.chat.brick.handover.learned(),
        open: $LL.chat.brick.handover.open(),
        goodbye: $LL.chat.brick.handover.goodbye(),
    };
    $: ticked = lines.filter((line) => line.ticked && line.text.trim() !== "").length;

    // Another account on the same page: the note was written for the one before
    let account = 0;

    function write() {
        state = "writing";
        const asked = account;
        readHandoverDraft(botId)
            .then((answer) => {
                if (asked !== account) return;
                if ("refused" in answer) {
                    state = answer.refused;
                    return;
                }
                const note = answer.note;
                const of = (part: Part, texts: string[]): Line[] =>
                    texts.map((text) => ({ part, text, ticked: false }));
                lines = [
                    ...of("did", note.did),
                    ...of("learned", note.learned),
                    ...of("open", note.open),
                    ...of("goodbye", note.goodbye ? [note.goodbye] : []),
                ];
                state = "ready";
            })
            .catch((error) => console.error(error));
    }

    onMount(() => {
        write();
        return botApiService.onIdentityChange(() => {
            account++;
            lines = [];
            onBack();
        });
    });

    function focus(field: HTMLTextAreaElement) {
        field.focus();
    }

    function save() {
        if (saving || ticked === 0) return;
        saving = true;
        const of = (part: Part) =>
            lines
                .filter((line) => line.part === part && line.ticked && line.text.trim())
                .map((line) => line.text.trim());
        const note: HandoverNote = {
            did: of("did"),
            learned: of("learned"),
            open: of("open"),
            goodbye: of("goodbye")[0] ?? null,
        };
        saveHandover(botId, note)
            .then((refused) => {
                const words = $LL.chat.brick.handover;
                if (!refused) onBack();
                else
                    warningMessageStore.addWarningMessage(
                        refused === "secret"
                            ? words.saveSecret()
                            : refused === "full"
                            ? words.saveFull()
                            : words.saveFailed()
                    );
            })
            .catch((error) => console.error(error))
            .finally(() => {
                saving = false;
            });
    }
</script>

<div class="bh flex h-full min-h-0 flex-col" data-testid="brickHandover">
    <PanelHeader
        title={$LL.chat.brick.handover.title({ name })}
        {onBack}
        backLabel={$LL.chat.brick.handover.back()}
        canHide={false}
    />
    <div class="bh-scroll">
        {#if state === "writing"}
            <p class="bh-lead" role="status">{$LL.chat.brick.handover.writing({ name })}</p>
        {:else if state === "failed" || state === "limit"}
            <p class="bh-lead" data-testid="brickHandoverFailed">
                {state === "limit" ? $LL.chat.brick.handover.limit() : $LL.chat.brick.handover.failed()}
            </p>
            <PageButton tall testId="brickHandoverRetry" on:click={write}>{$LL.chat.brick.handover.retry()}</PageButton>
        {:else if lines.length === 0}
            <p class="bh-lead" data-testid="brickHandoverEmpty">{$LL.chat.brick.handover.empty()}</p>
        {:else}
            <p class="bh-lead">{$LL.chat.brick.handover.lead()}</p>
            {#each PARTS as part (part)}
                {#if lines.some((line) => line.part === part)}
                    <section class="bh-part">
                        <h3 class="bkg-cap">{titles[part]}</h3>
                        {#each lines as line, index (index)}
                            {#if line.part === part}
                                <div class="bh-line" data-testid="brickHandoverLine">
                                    <input
                                        type="checkbox"
                                        class="bh-tick"
                                        aria-label={line.text}
                                        bind:checked={line.ticked}
                                    />
                                    {#if editing === index}
                                        <textarea
                                            class="bkg-field"
                                            rows="3"
                                            dir="auto"
                                            maxlength={HANDOVER_LINE_MAX}
                                            aria-label={$LL.chat.brick.handover.editLine()}
                                            data-testid="brickHandoverField"
                                            bind:value={line.text}
                                            use:focus
                                            on:blur={() => (editing = undefined)}
                                        />
                                    {:else}
                                        <button
                                            type="button"
                                            class="bh-text"
                                            dir="auto"
                                            data-testid="brickHandoverText"
                                            on:click={() => (editing = index)}>{line.text}</button
                                        >
                                    {/if}
                                </div>
                            {/if}
                        {/each}
                    </section>
                {/if}
            {/each}
        {/if}
    </div>
    <div class="bh-foot">
        <PageButton tall testId="brickHandoverSkip" on:click={onBack}>{$LL.chat.brick.handover.skip()}</PageButton>
        <PageButton tall go disabled={saving || ticked === 0} testId="brickHandoverSave" on:click={save}
            >{$LL.chat.brick.handover.save()}</PageButton
        >
    </div>
</div>

<style>
    .bh {
        gap: 10px;
        padding: 12px 14px 14px;
        color: #fff;
    }
    .bh-scroll {
        display: flex;
        flex-direction: column;
        gap: 10px;
        flex: 1;
        min-height: 0;
        overflow-y: auto;
    }
    .bh-lead {
        margin: 0 4px;
        font-size: 14px;
        line-height: 1.45;
        color: rgba(244, 242, 250, 0.86);
    }
    .bh-part {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 12px 10px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.05);
    }
    .bh-part h3 {
        margin: 0;
    }
    .bh-line {
        display: flex;
        align-items: flex-start;
        gap: 10px;
    }
    .bh-tick {
        flex: none;
        width: 22px;
        height: 22px;
        margin-top: 3px;
        accent-color: #7c5cff;
    }
    .bh-text {
        flex: 1;
        min-width: 0;
        padding: 3px 0;
        border: 0;
        background: transparent;
        color: #fff;
        font: inherit;
        font-size: 14px;
        line-height: 1.45;
        text-align: start;
        overflow-wrap: anywhere;
    }
    .bh-text:focus-visible {
        outline: 2px solid #a78bfa;
    }
    .bh-line textarea {
        flex: 1;
        min-width: 0;
    }
    .bh-foot {
        display: flex;
        justify-content: space-between;
        gap: 10px;
    }
    .bh-foot :global(button:last-child) {
        flex: 1;
    }
</style>
