<script lang="ts">
    import { tick } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import type { BotCheck } from "../Bots/BotCheck";
    import {
        belongsTo,
        checkList,
        checkState,
        checkTime,
        pickedTime,
        type CheckRecord,
        type CheckTap,
    } from "./CheckRecords";

    export let check: BotCheck;
    export let eventId: string;
    $: list = checkList(check.brickId, check.itemId);
    $: rows = $list.records.filter((row) => belongsTo(row, check, eventId)).sort((a, b) => a.index - b.index);
    $: waiting = !rows.length && $list.waiting?.id === eventId ? $list.waiting : undefined;

    let opened: string | undefined;
    let busy = false;
    let picking = false;
    let local = "";
    let refused = false;
    let trigger: HTMLButtonElement | undefined;
    let menu: HTMLDivElement | undefined;
    let input: HTMLInputElement | undefined;

    function close() {
        opened = undefined;
        picking = false;
        local = "";
        trigger?.focus({ preventScroll: true });
    }

    function toggle(target: HTMLButtonElement, id: string) {
        const closing = id === opened;
        trigger = target;
        close();
        refused = false;
        if (!closing) {
            opened = id;
            void tick().then(() => menu?.scrollIntoView?.({ block: "nearest" }));
        }
    }

    function choose() {
        picking = true;
        void tick().then(() => input?.focus());
    }

    function tap(row: CheckRecord, action: CheckTap) {
        if (busy) return;
        const at = action === "remind" ? pickedTime(local, Date.now()) : undefined;
        if (action === "remind" && !at) {
            local = "";
            input?.focus();
            return;
        }
        busy = true;
        list.tap(row, action, at)
            .then((saved) => {
                busy = false;
                refused = !saved;
                if (saved) void tick().then(close);
            })
            .catch(() => {
                refused = true;
                busy = false;
            });
    }

    function escape(event: KeyboardEvent) {
        if (event.key === "Escape" && opened) {
            event.stopPropagation();
            close();
        }
    }
</script>

{#if waiting}
    <div class="items" data-testid="checkPending">
        {#if waiting.gaveUp}
            <button type="button" data-testid="checkRetry" on:click={() => list.reload()}>
                {$LL.chat.brick.goals.retry()}
            </button>
        {:else}
            {#each check.names as name, index (index)}
                {#if name}
                    <div class="line">
                        <bdi>{name}</bdi>
                        <button
                            type="button"
                            class="more"
                            disabled
                            data-testid="checkPendingMore"
                            aria-label={$LL.chat.brick.check.more({ name })}>⋯</button
                        >
                    </div>
                {/if}
            {/each}
        {/if}
    </div>
{:else if rows.length}
    <div class="items" data-testid="checkItems" role="group" aria-label={$LL.chat.brick.check.menu()}>
        {#each rows as row (row.id)}
            {@const name =
                check.names[row.index] || $LL.chat.brick.check.item({ when: checkTime(row.toldAt, $locale) })}
            <div class="line">
                <bdi>{name}</bdi>
                <span class:settled={row.settlement === "done"}>{checkState(row, $LL, $locale)}</span>
                <button
                    type="button"
                    class="more"
                    on:keydown={escape}
                    aria-label={$LL.chat.brick.check.more({ name })}
                    aria-expanded={opened === row.id}
                    data-testid="checkMore"
                    disabled={busy}
                    on:click={(event) => toggle(event.currentTarget, row.id)}>⋯</button
                >
            </div>
            {#if row.id === opened}
                <div class="choices" bind:this={menu} data-testid="checkChoices">
                    <strong>{$LL.chat.brick.check.menu()}</strong>
                    {#if picking}
                        <form on:submit|preventDefault={() => tap(row, "remind")}>
                            <label
                                >{$LL.chat.brick.check.pick()}
                                <input
                                    on:keydown={escape}
                                    type="datetime-local"
                                    required
                                    bind:this={input}
                                    bind:value={local}
                                    disabled={busy}
                                />
                            </label>
                            <button
                                on:keydown={escape}
                                type="submit"
                                data-testid="checkConfirm"
                                disabled={busy || !pickedTime(local, Date.now())}
                            >
                                {$LL.chat.brick.check.confirm()}
                            </button>
                        </form>
                    {:else}
                        <button
                            on:keydown={escape}
                            type="button"
                            data-testid="checkGotIt"
                            disabled={busy}
                            on:click={() => tap(row, "got_it")}
                        >
                            {$LL.chat.brick.check.gotIt()}<small>{$LL.chat.brick.check.gotItNote()}</small>
                        </button>
                        <button
                            on:keydown={escape}
                            type="button"
                            data-testid="checkDone"
                            disabled={busy}
                            on:click={() => tap(row, "done")}
                        >
                            {$LL.chat.brick.check.done()}<small>{$LL.chat.brick.check.doneNote()}</small>
                        </button>
                        <button
                            on:keydown={escape}
                            type="button"
                            data-testid="checkRemind"
                            disabled={busy}
                            on:click={choose}
                        >
                            {$LL.chat.brick.check.remind()}<small>{$LL.chat.brick.check.remindNote()}</small>
                        </button>
                        {#if row.canUndo}
                            <button
                                on:keydown={escape}
                                type="button"
                                data-testid="checkUndo"
                                disabled={busy}
                                on:click={() => tap(row, "undo")}
                            >
                                {$LL.chat.brick.check.undo()}
                            </button>
                        {/if}
                    {/if}
                    {#if refused}<small role="alert">{$LL.chat.brick.goals.tapFailed()}</small>{/if}
                </div>
            {/if}
        {/each}
    </div>
{/if}

<style>
    .items {
        padding: 0 8px 4px;
        color: white;
    }
    .line {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 2px 6px;
        border-top: 1px solid rgb(255 255 255 / 0.12);
        min-height: 42px;
        font-size: 13px;
        line-height: 1.35;
    }
    bdi {
        flex: 1 1 6rem;
        min-width: 0;
        overflow-wrap: anywhere;
        font-weight: 600;
    }
    span {
        font-size: 12px;
        color: #d6c9ff;
        max-width: 50%;
    }
    span.settled {
        color: #8be7bd;
    }
    button {
        border: 0;
        border-radius: 9px;
        background: transparent;
        color: inherit;
        cursor: pointer;
        text-align: start;
        margin: 0;
        padding: 8px;
        font-size: 14px;
        line-height: 1.35;
        font-weight: 600;
    }
    button.more {
        width: 36px;
        height: 36px;
        text-align: center;
        padding: 0;
        font-size: 20px;
    }
    button:disabled {
        cursor: default;
        opacity: 0.5;
    }
    button:hover:not(:disabled),
    button[aria-expanded="true"] {
        background: rgb(255 255 255 / 0.1);
    }
    button:focus-visible,
    input:focus-visible {
        outline: 2px solid #b49afb;
        outline-offset: -2px;
    }
    .choices {
        display: flex;
        flex-direction: column;
        border-radius: 12px;
        padding: 6px;
        margin: 0 0 6px;
        background: #171328;
        box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.12);
        font-size: 13px;
        line-height: 1.4;
    }
    strong,
    form {
        padding: 6px 8px;
    }
    strong {
        color: #d6c9ff;
    }
    small {
        display: block;
        color: rgb(244 242 250 / 0.78);
        font-size: 12px;
        font-weight: 400;
        margin-top: 2px;
    }
    label {
        display: block;
    }
    input {
        display: block;
        box-sizing: border-box;
        min-width: 0;
        width: 100%;
        padding: 6px;
        margin: 6px 0;
        font-size: 16px;
        border-radius: 9px;
        color-scheme: dark;
        background: rgb(255 255 255 / 0.1);
        color: #fff;
        border: 1px solid rgb(255 255 255 / 0.24);
    }
    form button {
        width: 100%;
        text-align: center;
        background: #7542d1;
    }
</style>
