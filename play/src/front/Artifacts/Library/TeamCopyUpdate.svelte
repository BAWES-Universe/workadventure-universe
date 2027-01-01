<script lang="ts">
    import { createEventDispatcher, onDestroy } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { fill, libraryWords } from "../../../i18n/library";
    import {
        fetchArtifact,
        fetchArtifactCode,
        fetchArtifactVersions,
        type ArtifactChat,
        type ArtifactVersionInfo,
    } from "../ArtifactApi";
    import { brickCalled } from "../artifactCredit";
    import { codeOf, openItem, updateCopy, type LibraryOpened } from "./api";
    import { libraryChanged } from "./state";
    import { whenWords } from "./when";
    import { overWindow } from "./portal";
    import Sheet from "./Sheet.svelte";
    import TeamCopyStage from "./TeamCopyStage.svelte";

    /**
     * Sends the newer version to the team copy, after showing what changed and, if asked, both sides. Nothing of the team's
     * copy changes until the person says so here.
     */
    export let artifactId: string;
    export let chat: ArtifactChat | undefined;
    export let itemId: string;
    export let teamName: string;
    /** The version that would go to the team. */
    export let version: number;
    export let teamVersion: number | undefined;
    export let sourceVersion: number | null | undefined;
    export let updatedAt: string | undefined;
    export let title: string;
    export let kind: string;
    export let makerName: string;

    const dispatch = createEventDispatcher<{ close: undefined; updated: undefined }>();
    let view: "sheet" | "preview" = "sheet";
    let side: "team" | "mine" = "mine";
    let changes: ArtifactVersionInfo[] = [];
    let team: LibraryOpened | undefined;
    let mine: { url: string | null; content: string | null } | undefined;
    let failed = false;
    let busy = false;
    let turn = 0;

    $: words = libraryWords($locale);
    $: rtl = $locale.startsWith("ar");

    void fetchArtifactVersions(artifactId, chat)
        .then((all) => {
            changes = all
                .filter((v) => v.number > (sourceVersion ?? version - 1) && v.number <= version)
                .sort((a, b) => b.number - a.number);
        })
        .catch(() => undefined);
    onDestroy(() => turn++);

    async function show(which: "team" | "mine") {
        side = which;
        view = "preview";
        failed = false;
        const request = ++turn;
        try {
            if (which === "team") {
                // Asked each time: the team copy's address is only good for a while
                const result = await openItem(itemId);
                if (request === turn) team = result;
            } else {
                if (kind === "markdown") {
                    const { content } = await fetchArtifactCode(artifactId, version, chat);
                    if (request === turn) mine = { url: null, content };
                } else {
                    const { version: shown } = await fetchArtifact(artifactId, chat, version);
                    if (request === turn) mine = { url: shown.url, content: null };
                }
            }
        } catch {
            if (request === turn) failed = true;
        }
    }

    async function send() {
        if (busy) return;
        busy = true;
        failed = false;
        try {
            await updateCopy(itemId, version, teamVersion);
            // Told first: reading the Library again takes this sheet's owner away
            dispatch("updated");
            libraryChanged();
        } catch (error) {
            const code = codeOf(error);
            // Changed somewhere else in the meantime: the window reads it again rather than overwrite it
            if (code === "stale_version" || code === "already_current") {
                libraryChanged();
                dispatch("close");
            } else failed = true;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- A second tap returns until this one finishes
            busy = false;
        }
    }

    function keys(event: KeyboardEvent) {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        dispatch("close");
    }
    const focus = (node: HTMLElement) => node.focus();
</script>

{#if view === "sheet"}
    <Sheet title={words.updateTitle} {rtl} on:close={() => dispatch("close")}>
        {#if updatedAt}
            <p class="quiet">{fill(words.from, { when: whenWords(updatedAt, $locale, words, true) })}</p>
        {/if}
        {#if changes.length}
            <div class="fact">
                <small>{words.changes}</small>
                {#each changes as change (change.number)}
                    <span dir="auto"
                        >{change.summary ||
                            change.title ||
                            fill(words.version, { number: change.number.toLocaleString($locale) })}</span
                    >
                    {#if change.askedByName}
                        <span class="quiet"
                            >{fill(words.changeBy, { maker: brickCalled(makerName), name: change.askedByName })}</span
                        >
                    {/if}
                {/each}
            </div>
        {/if}
        <div class="fact">
            <small>{words.whoSees}</small>
            <span>{fill(words.whoSeesBody, { team: teamName })}</span>
        </div>
        <p class="quiet">{words.oldStays}</p>
        {#if failed}<p role="alert">{words.actionFailed}</p>{/if}
        <div class="acts">
            <button type="button" data-testid="teamCopyPreview" on:click={() => show("mine")}>{words.preview}</button>
            <button type="button" class="go" data-testid="teamCopyUpdateNow" disabled={busy} on:click={send}
                >{words.updateCopy}</button
            >
        </div>
    </Sheet>
{:else}
    <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
    <div
        class="preview ph-no-capture"
        role="dialog"
        aria-label={fill(words.previewBar, { team: teamName })}
        dir={rtl ? "rtl" : "ltr"}
        data-library-sheet
        data-testid="teamCopyPreviewPanel"
        use:overWindow
        on:keydown={keys}
    >
        <div class="bar">
            <span>{fill(words.previewBar, { team: teamName })}</span>
            <span class="seg" role="group">
                <button type="button" aria-pressed={side === "team"} on:click={() => show("team")}
                    >{words.teamNow}</button
                >
                <button type="button" aria-pressed={side === "mine"} use:focus on:click={() => show("mine")}
                    >{words.yourChanges}</button
                >
            </span>
        </div>
        <div class="stage">
            {#if side === "team" && team}
                <TeamCopyStage
                    kind={team.item.kind}
                    url={team.version.url}
                    content={team.version.content}
                    title={team.version.title}
                    frameTitle={$LL.chat.artifacts.frameTitle({
                        title: team.version.title,
                        by: $LL.chat.artifacts.by({ maker: brickCalled(makerName) }),
                    })}
                />
            {:else if side === "mine" && mine}
                <TeamCopyStage
                    {kind}
                    url={mine.url}
                    content={mine.content}
                    {title}
                    frameTitle={$LL.chat.artifacts.frameTitle({
                        title,
                        by: $LL.chat.artifacts.by({ maker: brickCalled(makerName) }),
                    })}
                />
            {/if}
        </div>
        {#if failed}<p class="failed" role="alert">{words.actionFailed}</p>{/if}
        <div class="acts">
            <button type="button" on:click={() => (view = "sheet")}>{words.back}</button>
            <button type="button" class="go" data-testid="teamCopyUpdateNow" disabled={busy} on:click={send}
                >{words.updateCopy}</button
            >
        </div>
    </div>
{/if}

<style>
    .preview {
        position: absolute;
        inset: 0;
        z-index: 30;
        display: flex;
        flex-direction: column;
        background: #0f0d1a;
        color: #fff;
        font-size: 13px;
    }
    .bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 10px 12px;
        background: rgba(56, 189, 248, 0.12);
        border-bottom: 1px solid rgba(56, 189, 248, 0.35);
    }
    .seg {
        display: inline-flex;
        gap: 2px;
        padding: 3px;
        border-radius: 999px;
        background: rgba(0, 0, 0, 0.35);
        border: 1px solid rgba(255, 255, 255, 0.12);
    }
    button {
        min-height: 36px;
        margin: 0;
        padding: 6px 12px;
        border: 0;
        border-radius: 999px;
        background: transparent;
        color: #fff;
        font: inherit;
        font-weight: 700;
        cursor: pointer;
    }
    button[aria-pressed="true"],
    .go {
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    button:disabled {
        opacity: 0.45;
        cursor: default;
    }
    .stage {
        flex: 1;
        min-height: 0;
        overflow: auto;
        background: #0a0814;
    }
    .failed {
        margin: 0;
        padding: 8px 12px 0;
    }
    .acts {
        display: flex;
        gap: 8px;
        padding: 12px;
    }
    /* On a phone the chat button floats over the window's lower corner: these two stay clear of it */
    @media (max-width: 767px) {
        .acts {
            padding-bottom: 80px;
        }
    }
    .acts button {
        flex: 1;
        min-height: 42px;
    }
    .acts button:not(.go) {
        background: #ffffff14;
        border: 1px solid #ffffff29;
    }
</style>
