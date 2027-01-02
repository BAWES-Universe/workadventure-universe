<script lang="ts">
    import { onDestroy } from "svelte";
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discover";
    import { reportReasons, REPORT_MAX } from "../../../common/Discover";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { countsStars, setStar, sendReport, type DiscoverCard, type Reason } from "./api";
    import { signIn } from "./target";
    import { applyStar, onStar, starChanged } from "./model";
    import { IconStar, IconStarFilled, IconFlag, IconDots } from "@wa-icons";

    export let card: DiscoverCard;
    export let compact = false;
    let busy = false;
    let menu = false;
    let trigger: HTMLButtonElement;
    function watch(node: HTMLElement) {
        if (!compact) return;
        const close = (event: Event) => {
            if (event.target instanceof Node && !node.contains(event.target) && !trigger?.contains(event.target))
                menu = false;
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key === "Escape" && !node.querySelector("dialog[open]")) {
                menu = false;
                event.stopPropagation();
                trigger?.focus();
            }
        };
        document.addEventListener("pointerdown", close);
        document.addEventListener("focusin", close);
        document.addEventListener("keydown", escape);
        return {
            destroy: () => {
                document.removeEventListener("pointerdown", close);
                document.removeEventListener("focusin", close);
                document.removeEventListener("keydown", escape);
            },
        };
    }
    let notice: "starred" | "publicStar" | "sent" | "offline" | "gone" | undefined;
    // What Undo goes back to: no star, or the private one that was there before this tap
    let before = false;
    let prompt = false;
    let reporting = false;
    let failed = false;
    let reason: Reason | undefined;
    let text = "";
    $: words = discoverWords($locale);

    onDestroy(
        onStar((kind, id, star) => {
            if (card.kind === kind && card.subjectId === id) {
                applyStar(card, star);
                card = card;
                notice = undefined;
            }
        })
    );
    // A private star from before counting reads as none: one tap makes it count
    $: privately = card.starred && card.starCounted === false && !card.own;
    $: on = card.starred && !privately;
    function signedIn() {
        prompt = !localUserStore.isLogged();
        return !prompt;
    }
    async function save(starred: boolean, counted = starred) {
        menu = false;
        if (busy || !signedIn()) return;
        busy = true;
        notice = undefined;
        const changed = card;
        const was = changed.starred;
        const counts = countsStars(changed);
        try {
            const result = await setStar(changed, starred, counts ? counted : undefined);
            if (result.starred !== starred) throw new Error("Refused");
            starChanged(changed.kind, changed.subjectId, result);
            if (card !== changed) return;
            before = was;
            if (starred && result.starCounted && !changed.own) notice = "publicStar";
            else if (starred && counted) notice = "starred";
        } catch (error) {
            if (card === changed) notice = (error as { status?: number })?.status === 404 ? "gone" : "offline";
        } finally {
            // eslint-disable-next-line require-atomic-updates -- Both writes return while one is pending.
            busy = false;
        }
    }
    function report() {
        menu = false;
        if (!signedIn() || !card.listingId) return;
        reason = undefined;
        text = "";
        failed = false;
        reporting = true;
    }
    function modal(dialog: HTMLDialogElement) {
        if (dialog.showModal) dialog.showModal();
        else dialog.open = true;
        const escape = (event: KeyboardEvent) => {
            if (event.key === "Escape") event.stopPropagation();
        };
        dialog.addEventListener("keydown", escape);
        return {
            destroy: () => {
                dialog.removeEventListener("keydown", escape);
                dialog.close?.();
            },
        };
    }
    async function send() {
        if (busy || !reason || !signedIn()) return;
        busy = true;
        failed = false;
        try {
            const result = await sendReport(card.listingId, reason, text);
            if (!result.reported) throw new Error("Refused");
            reporting = false;
            // eslint-disable-next-line require-atomic-updates -- The note is disabled throughout submission.
            text = "";
            notice = "sent";
        } catch {
            failed = true;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- Both writes return while one is pending.
            busy = false;
        }
    }
</script>

<div class="actions" class:compact dir={$locale.startsWith("ar") ? "rtl" : "ltr"}>
    {#if compact}
        <button
            type="button"
            bind:this={trigger}
            class="menu"
            class:active={card.starred}
            aria-label={card.starred ? words.starred + " · " + words.menu : words.menu}
            data-testid="discoverMenu"
            aria-expanded={menu}
            on:click={() => (menu = !menu)}
        >
            {#if card.starred}<IconStarFilled font-size="18" />{:else}<IconDots font-size="19" />{/if}
        </button>
    {/if}
    {#if !compact || menu}
        <div class="tools" use:watch>
            <slot name="before" />
            <button
                type="button"
                class="star"
                class:active={on}
                aria-label={on ? words.unstar : words.star}
                aria-pressed={on}
                disabled={busy}
                data-testid="discoverStar"
                on:click={() => save(!on)}
            >
                {#if on}<IconStarFilled font-size="18" />{:else}<IconStar font-size="18" />{/if}
                {on ? words.unstar : words.star}
            </button>
            {#if privately}
                <!-- A private star can still be taken off the list without counting it first -->
                <button type="button" disabled={busy} data-testid="discoverUnsave" on:click={() => save(false)}>
                    <IconStarFilled font-size="18" />
                    {words.unstar}
                </button>
            {/if}
            <slot name="extra" />
            {#if card.listingId}
                <button
                    type="button"
                    class="flag"
                    aria-label={words.report}
                    data-testid="discoverReport"
                    disabled={busy}
                    on:click={report}
                >
                    <IconFlag font-size="17" />{words.report}
                </button>
            {/if}
        </div>
    {/if}
</div>
{#if prompt}
    <button type="button" class="sign" data-testid="discoverSignIn" on:click={signIn}>{words.signIn}</button>
{:else if notice}
    <div class="notice" role="status">
        {words[notice]}
        {#if notice === "starred" || notice === "publicStar"}<button
                type="button"
                disabled={busy}
                data-testid="discoverUndo"
                on:click={() => save(notice === "publicStar" && before, false)}>{words.undo}</button
            >{/if}
    </div>
{/if}

{#if reporting}
    <dialog
        class="ph-no-capture"
        use:modal
        aria-label={words.report}
        on:cancel={() => (reporting = false)}
        dir={$locale.startsWith("ar") ? "rtl" : "ltr"}
    >
        <form on:submit|preventDefault={send}>
            <h3>{words.report} · <bdi>{card.title}</bdi></h3>
            {#each reportReasons as code (code)}
                <label class:chosen={reason === code}>
                    {words[code]}
                    <input type="radio" name="reason" required value={code} bind:group={reason} disabled={busy} />
                </label>
            {/each}
            <textarea
                class="ph-no-capture"
                aria-label={words.details}
                placeholder={words.details}
                bind:value={text}
                maxlength={REPORT_MAX}
                disabled={busy}
                rows="2"
            />
            <p>{words.privateReport}</p>
            {#if failed}<p role="alert">{words.offline}</p>{/if}
            <div class="row">
                <button type="button" on:click={() => (reporting = false)}>{words.cancel}</button>
                <button type="submit" data-testid="discoverSend" disabled={!reason || busy}>{words.send}</button>
            </div>
        </form>
    </dialog>
{/if}

<style>
    button {
        padding: 7px 9px;
        display: inline-flex;
        gap: 6px;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        font: inherit;
        color: #fff;
        border: 0;
        border-radius: 18px;
        background: #ffffff10;
    }
    button:disabled {
        opacity: 0.55;
        cursor: default;
    }
    button:focus-visible,
    textarea:focus-visible {
        outline: 2px solid #dac4ff;
        outline-offset: 1px;
    }
    .actions,
    .row {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
    }
    .actions {
        padding: 6px 0;
    }
    .compact {
        padding: 0;
        position: absolute;
        inset-inline: 5px;
        pointer-events: none;
        align-items: flex-end;
        inset-block-start: 5px;
        flex-direction: column;
        gap: 4px;
    }
    .tools {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
    }
    .actions:not(.compact) .tools {
        width: 100%;
        display: grid;
        grid-template-columns: minmax(0, 1fr);
    }
    .actions:not(.compact) .tools > :global(button) {
        border: 0;
        background: transparent;
        min-height: 44px;
        border-radius: 10px;
        text-align: start;
        justify-content: flex-start;
    }
    .actions:not(.compact) .tools > :global(button:hover) {
        background-color: #ffffff12;
    }
    .compact .tools {
        position: absolute;
        inset-inline-end: 0;
        inset-block-start: 32px;
        z-index: 2;
        background: #1d192b;
        border: 1px solid #ffffff26;
        border-radius: 12px;
        padding: 5px;
        box-shadow: 0 6px 18px #05011475;
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        width: min(160px, 100%);
        pointer-events: auto;
    }
    .compact .tools button {
        background: transparent;
        text-align: start;
        justify-content: flex-start;
        font-size: 13px;
        border-radius: 8px;
    }
    .compact .tools button:hover {
        background-color: #41345c;
    }
    .menu {
        pointer-events: auto;
        background: #080719bd;
        padding: 0;
        width: 32px;
        height: 32px;
    }
    button:hover:not(:disabled) {
        background: #41345c;
    }
    .active {
        color: #ffd350;
    }
    .flag {
        color: #ffbdc1;
    }
    .sign,
    .notice {
        font-size: 12px;
        color: #f7f2ff;
        padding: 5px 8px;
        background: #302843;
        border-radius: 14px;
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 3px;
    }
    .notice button {
        font-weight: 600;
        color: #d6c5ff;
        background: transparent;
        padding: 3px;
    }
    dialog {
        background: #1b1829;
        border: 1px solid #ffffff24;
        color: white;
        border-radius: 18px;
        padding: 14px;
        margin: auto;
        width: min(92vw, 396px);
        max-height: 94dvh;
        font: 14px/1.42 Inter, system-ui, sans-serif;
    }
    dialog::backdrop {
        background: #070515a8;
    }
    form {
        display: grid;
        gap: 7px;
    }
    h3,
    p {
        font: inherit;
        margin: 0;
        overflow-wrap: anywhere;
    }
    h3 {
        text-transform: none;
        font-weight: 600;
    }
    p {
        color: #c4bfd3;
        font-size: 13px;
    }
    label,
    textarea {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        cursor: pointer;
        border: 1px solid #ffffff20;
        background: #ffffff0a;
        padding: 10px;
        border-radius: 12px;
    }
    label.chosen {
        background: #533a8952;
        border-color: #a984ff;
    }
    input {
        width: 18px;
        height: 18px;
        accent-color: #7552ff;
    }
    textarea {
        font: inherit;
        cursor: text;
        color: white;
        resize: vertical;
    }
    textarea::placeholder {
        color: #c1bbd1;
    }
    .row button {
        flex: 1;
        min-height: 40px;
    }
    .row button[type="submit"] {
        background: linear-gradient(105deg, #8128ff, #4654fa);
    }
</style>
