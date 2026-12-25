<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import type { MyKey } from "./Team";

    /**
     * "Your replies use" on the People page: what someone a Brick is shared with has their own chats with it run on, as
     * usual or an AI key of theirs. Theirs to choose, whatever their part; nobody else's replies change.
     */
    export let myKey: MyKey;
    export let brickName: string;
    export let holderName: string | undefined;
    export let keyLent: boolean;
    export let busy: boolean;
    /** Orbit can be opened, where they add a key when they have none. */
    export let canAddKey: boolean;
    export let onPick: (keyId: string | null) => void;
    export let onAddKey: () => void;

    $: t = $LL.chat.brick.team;
    $: rows = [
        {
            id: null,
            title: t.asUsual(),
            line: keyLent && holderName ? t.asUsualLent({ name: holderName }) : t.asUsualOwn(),
        },
        ...myKey.options.map((key) => ({
            id: key.id,
            title: t.yourKey({ name: key.name }),
            line: t.yourKeyLine({ brick: brickName }),
        })),
    ] as { id: string | null; title: string; line: string }[];
</script>

<div class="bkt-cap" id="brickMyKeyCap">{t.repliesUse()}</div>
{#if myKey.gone}
    <p class="bkt-note" data-testid="brickMyKeyGone">{t.keyGone()}</p>
{/if}
<div role="radiogroup" aria-labelledby="brickMyKeyCap" data-testid="brickMyKey">
    {#each rows as row (row.id)}
        {@const checked = !myKey.gone && myKey.chosen === row.id}
        <button
            type="button"
            role="radio"
            aria-checked={checked}
            class="mk"
            class:on={checked}
            disabled={busy}
            data-testid="brickMyKeyRow"
            on:click={() => {
                if (!checked) onPick(row.id);
            }}
        >
            <span class="dot" aria-hidden="true" />
            <span class="tx">
                <span class="t" dir="auto">{row.title}</span>
                <span class="m" dir="auto">{row.line}</span>
            </span>
        </button>
    {/each}
</div>
{#if myKey.options.length === 0 && canAddKey}
    <button type="button" class="bkt-link" data-testid="brickMyKeyAdd" on:click={onAddKey}>{t.addKey()}</button>
{/if}

<style>
    .mk {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        width: 100%;
        min-height: 44px;
        margin: 0 0 4px;
        padding: 10px;
        border: 0;
        border-radius: 12px;
        background: transparent;
        font: inherit;
        color: #fff;
        text-align: start;
        cursor: pointer;
    }
    .mk.on {
        background: rgba(255, 255, 255, 0.08);
    }
    .mk:disabled {
        cursor: default;
    }
    .dot {
        flex: none;
        box-sizing: border-box;
        width: 18px;
        height: 18px;
        margin-top: 1px;
        border: 2px solid rgba(244, 242, 250, 0.45);
        border-radius: 50%;
    }
    .on .dot {
        border: 6px solid #8b5cf6;
        background: #fff;
    }
    .tx {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .t {
        font-size: 14px;
        font-weight: 700;
    }
    .m {
        font-size: 12.5px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
    }
</style>
