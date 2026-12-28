<script lang="ts">
    // The five rows of the App page: what one Brick may do with one App. Each row shows the one choice its actions go by
    // (Ask, Always or Never; Tap or Never for paying and deleting for good), or Mixed when they differ, which opens them one
    // by one. The same card on the App page, the Apps pages and a map Brick.
    import LL from "../../../../i18n/i18n-svelte";
    import { chooseRow } from "../stores/BotToolsStore";
    import {
        ROWS,
        briefNames,
        choicesFor,
        effectiveOf,
        rowChoice,
        toolsInRow,
        toolLabel,
        type Row,
        type ServerTools,
        type Setting,
    } from "../toolsModel";
    import PageSegment from "./page/PageSegment.svelte";
    import { IconChevronDown } from "@wa-icons";

    export let botId: string;
    export let botName: string;
    export let serverId: string;
    export let appName: string;
    export let data: ServerTools;
    /** Another person's App: what it may do is said, not chosen */
    export let theirs = false;
    export let ownerName: string | null = null;
    /** Whose tap pays or deletes, when it is not the reader's (Orbit says); null: theirs */
    export let tapBy: "anyone" | "owner" | null = null;
    export let tapName: string | null = null;
    export let onOpenRow: (row: Row) => void;

    $: words = $LL.chat.brick.apps.control;
    $: tools = $LL.mapEditor.edit.bots.page.tools;

    let saving = false;
    let problem: string | null = null;

    async function pick(row: Row, value: Setting) {
        if (saving) return;
        saving = true;
        problem = null;
        await chooseRow(botId, serverId, row, value)
            .catch((error) => {
                problem = error instanceof Error && error.message ? error.message : tools.saveFailed();
            })
            .finally(() => (saving = false));
    }

    function choiceLabel(row: Row, value: Setting): string {
        return row === "payOrDelete" && value === "asksFirst" ? words.choices.tap() : words.choices[value]();
    }

    /** What is in a row, in the App's own names; a mixed row says which is on what */
    function subtitle(row: Row, held: ServerTools): string {
        const inRow = toolsInRow(held.tools, row);
        if (inRow.length === 0) return words.nothingHere({ app: appName });
        // Where anyone who may say OK can tap, the row says what is in it, as the others do
        if (row === "payOrDelete" && (theirs || tapBy !== "anyone")) {
            if (!theirs && tapBy !== "owner") return words.payHint();
            const name = theirs ? ownerName : tapName;
            return name ? words.payHintName({ name }) : words.payHintOwner();
        }
        if (rowChoice(held, row) === "mixed") {
            return (["rightAway", "asksFirst", "off"] as const)
                .map((value) => ({ value, of: inRow.filter((tool) => effectiveOf(tool, held) === value) }))
                .filter((group) => group.of.length > 0)
                .map((group) => {
                    const more = group.of.length - 1;
                    const names = `${toolLabel(group.of[0])}${more > 0 ? ` ${tools.moreNames({ count: more })}` : ""}`;
                    return words.onChoice({ names, choice: words.choices[group.value]() });
                })
                .join(", ");
        }
        const { names, more } = briefNames(inRow, 2);
        return more > 0 ? `${names.join(", ")} ${tools.moreNames({ count: more })}` : names.join(", ");
    }
</script>

<div class="ar" data-testid="app-rows">
    <span class="ar-head">{words.mayDo({ brick: botName })}</span>
    <div class="ar-card">
        {#each ROWS as row (row)}
            {@const value = rowChoice(data, row)}
            <div class="ar-row" data-testid="app-row-{row}">
                <span class="ar-tx">
                    <b>{words.rows[row]()}</b>
                    <span>{subtitle(row, data)}</span>
                </span>
                {#if value === "mixed"}
                    <button
                        type="button"
                        class="ar-mixed"
                        data-testid="app-row-mixed-{row}"
                        on:click={() => onOpenRow(row)}
                    >
                        {words.mixed()}<span class="ar-chev"><IconChevronDown font-size="16" /></span>
                    </button>
                {:else if value !== null}
                    {#if theirs}
                        <span class="ar-said">{choiceLabel(row, value)}</span>
                    {:else}
                        <div class="ar-seg">
                            <PageSegment
                                label={words.rows[row]()}
                                {value}
                                options={choicesFor(toolsInRow(data.tools, row), data).map((choice) => ({
                                    value: choice,
                                    label: choiceLabel(row, choice),
                                    testId: `app-row-${row}-${choice}`,
                                }))}
                                onPick={(next) => void pick(row, next)}
                            />
                        </div>
                    {/if}
                {/if}
            </div>
        {/each}
    </div>
    {#if problem}<p class="ar-fail" role="alert">{problem}</p>{/if}
</div>

<style>
    .ar {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    .ar-head {
        padding: 0 6px;
        font-size: 13px;
        font-weight: 600;
        color: rgba(244, 242, 250, 0.64);
    }
    .ar-card {
        display: flex;
        flex-direction: column;
        padding: 0 14px;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.05);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06);
    }
    /* A name and what is in it on one side, its choice on the other; a long name wraps the choice under it */
    .ar-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px 12px;
        padding: 12px 0;
    }
    .ar-row + .ar-row {
        border-top: 1px solid rgba(255, 255, 255, 0.08);
    }
    .ar-tx {
        display: flex;
        flex-direction: column;
        flex: 1 1 130px;
        min-width: 0;
    }
    .ar-tx b {
        font-size: 14px;
        font-weight: 650;
    }
    .ar-tx span {
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.64);
        overflow-wrap: anywhere;
    }
    .ar-seg {
        flex: none;
        margin-inline-start: auto;
    }
    .ar-seg :global(.bp-seg button) {
        height: 36px;
        padding: 0 11px;
    }
    .ar-said {
        font-size: 13px;
        font-weight: 600;
        color: rgba(244, 242, 250, 0.82);
    }
    .ar-mixed {
        display: flex;
        align-items: center;
        gap: 4px;
        min-height: 44px;
        margin: 0;
        padding: 0 4px;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 13px;
        font-weight: 600;
        color: #fff;
        cursor: pointer;
    }
    .ar-mixed:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .ar-chev {
        display: grid;
        transform: rotate(-90deg);
    }
    :global([dir="rtl"]) .ar-chev {
        transform: rotate(90deg);
    }
    .ar-fail {
        margin: 0;
        font-size: 12.5px;
        color: #ff8a7a;
    }
</style>
