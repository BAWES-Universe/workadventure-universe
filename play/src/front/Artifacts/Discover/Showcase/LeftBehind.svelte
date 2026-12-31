<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { showcaseWords } from "../../../../i18n/showcase";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import Cover from "../Cover.svelte";
    import { changeShowcase, getLeftBehind, type ShowcaseLeft } from "./api";

    /* In Yours: the person's work still shown in universes they are no longer a member of. Only they can see this. */
    export let visible: boolean;

    let left: ShowcaseLeft[] = [];
    let busy = false;
    let failed = false;
    let turn = 0;
    $: w = showcaseWords($locale);
    // Read each time Yours comes into sight. Only `visible` sets it off: taking one out must not ask again
    $: asked(visible);
    function asked(inSight: boolean) {
        if (inSight && localUserStore.isLogged()) void look();
        else turn++;
    }

    async function look() {
        const request = ++turn;
        try {
            const next = await getLeftBehind();
            if (request === turn) left = next;
        } catch {
            // It can wait for the next opening
        }
    }
    async function takeOut(row: ShowcaseLeft) {
        if (busy) return;
        busy = true;
        failed = false;
        turn++;
        try {
            await changeShowcase(row.universeId, { action: "takeOut", entryId: row.entryId });
            left = left.filter((one) => one.entryId !== row.entryId);
        } catch {
            failed = true;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- A second tap returns while the first is at work.
            busy = false;
        }
    }
</script>

{#if left.length}
    <section class="ph-no-capture" data-testid="showcaseLeft">
        <h3>{w.leftTitle}</h3>
        {#each left as row (row.entryId)}
            <div class="row">
                <span class="thumb">
                    <!-- The list names no version, so the plain cover is drawn and no picture is asked for -->
                    <Cover
                        compact
                        item={{ subjectId: "", version: 0 }}
                        format={row.kind === "brick_template" ? row.kind : row.artifactKind ?? "page"}
                    />
                </span>
                <span class="words">
                    <strong><bdi>{row.title}</bdi></strong>
                    <small><bdi>{w.name.replace("{universe}", () => row.universeName)}</bdi></small>
                </span>
                <button type="button" data-testid="showcaseLeftTakeOut" disabled={busy} on:click={() => takeOut(row)}
                    >{w.takeOut}</button
                >
            </div>
        {/each}
        {#if failed}<p role="alert">{savedWords($locale).notSaved}</p>{/if}
    </section>
{/if}

<style>
    section {
        display: grid;
        gap: 8px;
        padding: 12px;
        border-radius: 14px;
        border: 1px solid #ffffff1f;
        background: #ffffff0a;
    }
    h3 {
        margin: 0;
        font-family: inherit;
        text-transform: none;
        font-size: 14px;
        font-weight: 700;
    }
    p {
        margin: 0;
    }
    .row {
        display: flex;
        align-items: center;
        gap: 10px;
    }
    .thumb {
        flex: none;
        width: 52px;
    }
    .words {
        flex: 1;
        min-width: 0;
        display: grid;
        text-align: start;
    }
    .words strong,
    .words small {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    small {
        color: #b9b3ca;
    }
    button {
        flex: none;
        min-height: 40px;
        margin: 0;
        padding: 0 14px;
        border: 1px solid #ffffff26;
        border-radius: 999px;
        background: #ffffff0f;
        color: inherit;
        font: inherit;
        font-weight: 600;
        cursor: pointer;
    }
    button:focus-visible {
        outline: 2px solid #c5b2ff;
        outline-offset: 1px;
    }
</style>
