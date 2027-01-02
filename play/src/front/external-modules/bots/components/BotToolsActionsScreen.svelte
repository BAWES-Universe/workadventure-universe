<script lang="ts">
    // Choose one by one: every action of one App under the five rows, each with its own choice (Ask, Always or Never; Tap or
    // Never for paying and deleting for good), and one search. Tapping a name says what it does and, on a bot's own server,
    // where it can move. The parent puts the title and the back circle up.
    import LL from "../../../../i18n/i18n-svelte";
    import type { BotData } from "../types";
    import { botToolsStore, chooseAction, loadServerTools, moveTool } from "../stores/BotToolsStore";
    import {
        HEADINGS,
        ROWS,
        choicesForOne,
        effectiveOf,
        headingOf,
        searchTools,
        toolLabel,
        toolsInRow,
        type Heading,
        type Row,
        type ServerTool,
        type Setting,
    } from "../toolsModel";
    import PageSegment from "./page/PageSegment.svelte";
    import { IconSearch } from "@wa-icons";

    export let bot: BotData;
    export let serverId: string;
    /** The row it was opened from, brought into view */
    export let row: Row | undefined = undefined;
    /** Another person's App: what it may do is said, only its owner changes it */
    export let readOnly = false;

    $: text = $LL.mapEditor.edit.bots.page.tools;
    $: words = $LL.chat.brick.apps.control;
    $: held = $botToolsStore && $botToolsStore.botId === bot.id ? $botToolsStore : undefined;
    $: data = held?.tools[serverId];
    $: tools = data?.tools ?? [];

    // Fresh when the page opens: another person may have moved or changed a tool since the App's page loaded
    let loadedFor: string | undefined;
    $: if (`${bot.id}/${serverId}` !== loadedFor) {
        loadedFor = `${bot.id}/${serverId}`;
        loadServerTools(bot.id, serverId).catch((error) =>
            console.error("[BotToolsActionsScreen] Failed to load the tools:", error)
        );
    }

    let query = "";
    $: found = query.trim() ? new Set(searchTools(tools, query).map((tool) => tool.id)) : undefined;
    $: groups = ROWS.map((one) => ({
        row: one,
        tools: toolsInRow(tools, one).filter((tool) => !found || found.has(tool.id)),
    })).filter((group) => group.tools.length > 0);

    let opened: string | null = null;
    let saving: string | null = null;
    let problem: string | null = null;
    let moved: string | null = null;

    async function pick(tool: ServerTool, value: Setting) {
        if (saving) return;
        saving = tool.id;
        problem = null;
        await chooseAction(bot.id, serverId, tool.id, value)
            .catch((error) => {
                problem = error instanceof Error && error.message ? error.message : text.saveFailed();
            })
            .finally(() => (saving = null));
    }

    function headingWords(heading: Heading): string {
        return words.rows[heading === "deletesOrSends" ? "sendOrPost" : heading]();
    }

    async function move(tool: ServerTool, to: Heading) {
        if (saving) return;
        saving = tool.id;
        problem = null;
        await moveTool(bot.id, serverId, tool.id, to)
            .then(() => {
                moved = text.moved({ tool: toolLabel(tool), heading: headingWords(to) });
                opened = null;
            })
            .catch((error) => {
                problem = error instanceof Error && error.message ? error.message : text.saveFailed();
            })
            .finally(() => (saving = null));
    }

    function choiceLabel(tool: ServerTool, value: Setting): string {
        return tool.tap && value === "asksFirst" ? words.choices.tap() : words.choices[value]();
    }

    function intoView(node: HTMLElement, wanted: boolean) {
        if (wanted) node.scrollIntoView?.({ block: "start" });
    }
</script>

<div class="ta" data-testid="bot-tools-actions-screen">
    <label class="ta-search">
        <IconSearch font-size="18" />
        <input
            type="search"
            data-testid="bot-tools-search"
            placeholder={words.searchActions({ count: tools.length })}
            aria-label={words.searchActions({ count: tools.length })}
            bind:value={query}
        />
    </label>
    {#if found && found.size === 0}<p class="ta-line" data-testid="bot-tools-search-count">{words.searchNone()}</p>{/if}
    {#if moved}<p class="ta-moved" role="status" data-testid="bot-tools-moved">{moved}</p>{/if}
    {#if problem}<p class="ta-fail" role="alert">{problem}</p>{/if}
    {#if data}
        {#each groups as group (group.row)}
            <section class="ta-group" data-testid="bot-tools-group-{group.row}" use:intoView={group.row === row}>
                <span class="ta-head">{words.rows[group.row]()}</span>
                <ul>
                    {#each group.tools as tool (tool.id)}
                        {@const open = opened === tool.id}
                        {@const value = effectiveOf(tool, data)}
                        <li data-testid="bot-tools-tool-{tool.name}">
                            <div class="ta-row">
                                <button
                                    type="button"
                                    class="ta-name"
                                    aria-expanded={open}
                                    on:click={() => (opened = open ? null : tool.id)}>{toolLabel(tool)}</button
                                >
                                {#if readOnly}
                                    <span class="ta-said">{choiceLabel(tool, value)}</span>
                                {:else}
                                    <div class="ta-seg">
                                        <PageSegment
                                            label={words.justFor({ action: toolLabel(tool) })}
                                            {value}
                                            options={choicesForOne(tool, data).map((choice) => ({
                                                value: choice,
                                                label: choiceLabel(tool, choice),
                                                testId: `bot-tools-action-${tool.name}-${choice}`,
                                            }))}
                                            onPick={(next) => void pick(tool, next)}
                                        />
                                    </div>
                                {/if}
                            </div>
                            {#if open}
                                {#if tool.description}<p class="ta-desc">{tool.description}</p>{/if}
                                <!-- Paying and deleting stay where they are, whatever a person would call them -->
                                {#if !readOnly && data.kind === "tools" && !tool.tap}
                                    <div
                                        class="ta-move"
                                        role="group"
                                        aria-label={text.moveTo({ tool: toolLabel(tool) })}
                                    >
                                        <span>{text.moveTo({ tool: toolLabel(tool) })}</span>
                                        {#each HEADINGS.filter((one) => one !== headingOf(tool)) as to (to)}
                                            <button
                                                type="button"
                                                class="ta-to"
                                                disabled={saving !== null}
                                                data-testid="bot-tools-move-{to}"
                                                on:click={() => move(tool, to)}>{headingWords(to)}</button
                                            >
                                        {/each}
                                    </div>
                                {/if}
                            {/if}
                        </li>
                    {/each}
                </ul>
            </section>
        {/each}
    {/if}
</div>

<style>
    .ta {
        display: flex;
        flex-direction: column;
        gap: 12px;
        color: #fff;
    }
    .ta-search {
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 44px;
        margin: 0;
        padding: 0 14px;
        border-radius: 12px;
        border: 1px solid rgba(255, 255, 255, 0.1);
        background: rgba(255, 255, 255, 0.04);
        color: rgba(244, 242, 250, 0.66);
    }
    .ta-search:focus-within {
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.6);
    }
    .ta-search input {
        flex: 1;
        min-width: 0;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 13.5px;
        color: #fff;
        outline: none;
        box-shadow: none;
    }
    .ta-line {
        margin: 0;
        font-size: 13px;
        color: rgba(244, 242, 250, 0.72);
    }
    .ta-group {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .ta-head {
        padding: 0 6px;
        font-size: 13px;
        font-weight: 600;
        color: rgba(244, 242, 250, 0.64);
    }
    ul {
        margin: 0;
        padding: 0 14px;
        list-style: none;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.05);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06);
    }
    li {
        padding: 6px 0;
    }
    li + li {
        border-top: 1px solid rgba(255, 255, 255, 0.08);
    }
    .ta-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 4px 12px;
    }
    .ta-name {
        flex: 1 1 110px;
        min-width: 0;
        min-height: 44px;
        margin: 0;
        padding: 0;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        color: #fff;
        text-align: start;
        overflow-wrap: anywhere;
        cursor: pointer;
    }
    .ta-name:focus-visible,
    .ta-to:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: -2px;
    }
    .ta-seg {
        flex: none;
        margin-inline-start: auto;
    }
    .ta-seg :global(.bp-seg button) {
        height: 36px;
        padding: 0 11px;
    }
    .ta-said {
        font-size: 13px;
        font-weight: 600;
        color: rgba(244, 242, 250, 0.82);
    }
    .ta-desc {
        margin: 0 0 6px;
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.72);
    }
    .ta-move {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding-bottom: 6px;
    }
    .ta-move > span {
        flex: 1 0 100%;
        font-size: 12px;
        color: rgba(244, 242, 250, 0.64);
    }
    .ta-to {
        min-height: 44px;
        margin: 0;
        padding: 0 14px;
        border: 1px solid rgba(243, 241, 250, 0.15);
        border-radius: 999px;
        background: transparent;
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        color: #fff;
        white-space: nowrap;
        cursor: pointer;
    }
    .ta-to:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .ta-moved {
        margin: 0;
        font-size: 12.5px;
        color: #c9b8ff;
    }
    .ta-fail {
        margin: 0;
        font-size: 12.5px;
        color: #ff8a7a;
    }
</style>
