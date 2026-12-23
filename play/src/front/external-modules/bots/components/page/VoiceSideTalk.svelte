<script lang="ts">
    // "When you talk to someone else": a Brick that hears a group either answers everything, as it always did, or checks who a
    // line was for first. The check is a model set up in Orbit; its company is named because the words go to it.
    import LL from "../../../../../i18n/i18n-svelte";

    export let check: boolean;
    /** The company of the check in use now, or null when none is set up: nothing can be checked then */
    export let company: string | null;
    export let botName: string;
    export let saving = false;
    export let onPick: (check: boolean) => void;

    $: v = $LL.mapEditor.edit.bots.page.voice.sideTalk;
    // Isolated, so a Latin name keeps its place in a right-to-left line
    $: checkLine = company ? v.checkLine({ company: `\u2068${company}\u2069` }) : v.noCheckLine({ bot: botName });
    $: options = [
        { value: false, id: "all", title: v.all(), line: v.allLine() },
        { value: true, id: "check", title: v.check(), line: checkLine },
    ];
</script>

<div class="bp-cap" id="voice-side-talk">{v.title()}</div>
<div class="bp-cards" role="radiogroup" aria-labelledby="voice-side-talk" data-testid="bot-voice-side-talk">
    {#each options as option (option.id)}
        {@const picked = check === option.value}
        <button
            type="button"
            role="radio"
            class="bp-card"
            class:picked
            aria-checked={picked}
            disabled={saving || (option.value && !company && !check)}
            data-testid="bot-voice-side-talk-{option.id}"
            on:click={() => !picked && onPick(option.value)}
        >
            <span class="bp-ctx">
                <span class="bp-ct">{option.title}</span>
                <span class="bp-cn">{option.line}</span>
            </span>
            <span class="bp-radio" class:on={picked} aria-hidden="true" />
        </button>
    {/each}
</div>

<style>
    .bp-cap {
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: rgba(244, 242, 250, 0.64);
    }
    .bp-cards {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    .bp-card {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        min-height: 56px;
        margin: 0;
        padding: 12px;
        border: 0;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.05);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1);
        font: inherit;
        color: #fff;
        text-align: start;
        cursor: pointer;
    }
    .bp-card.picked {
        background: rgba(134, 41, 252, 0.16);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.7);
    }
    .bp-card:disabled:not(.picked) {
        opacity: 0.55;
        cursor: default;
    }
    .bp-card:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .bp-ctx {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }
    .bp-ct {
        font-size: 15px;
        font-weight: 700;
        overflow-wrap: anywhere;
    }
    .bp-cn {
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.64);
    }
    .bp-radio {
        flex: none;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        box-shadow: inset 0 0 0 2px rgba(255, 255, 255, 0.35);
    }
    .bp-radio.on {
        background: radial-gradient(circle, #fff 0 4px, #6d4aff 5px);
        box-shadow: none;
    }
</style>
