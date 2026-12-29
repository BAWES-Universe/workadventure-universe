<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { derived } from "svelte/store";
    import LL from "../../../i18n/i18n-svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { bricksPageOpenStore } from "../Stores/ChatStore";
    import { openBrickChat } from "./BrickChat";
    import BrickPicture from "./BrickPicture.svelte";
    import { brickWorkTitle, type BrickJob } from "./BrickWork";
    import { followOpenBrickJobs, openBrickJobsStore, stopBrickJob } from "./BrickWorkStore";
    import { myBricksStore } from "./MyBricksStore";
    import { addNeedsYou, needsYouStore, type NeedsYouRow } from "./NeedsYou";

    /**
     * The top of the Bricks page (game #2277): "Needs you", what waits for the person, and "Working now", the jobs their
     * Bricks are doing for each other. Each section shows only when it has a row.
     */

    let stopping = new Set<string>();

    /** The chat the job was asked in: its card, and the OK card of an App step, are there. */
    function openChat(brickId: string) {
        bricksPageOpenStore.set(false);
        openBrickChat(brickId).catch((error) => console.error(error));
    }

    const waiting = derived([openBrickJobsStore, myBricksStore, LL], ([jobs, bricks, words]): NeedsYouRow[] =>
        jobs
            .filter((job) => job.status === "waiting")
            .map((job) => {
                const helper = (bricks ?? []).find((brick) => brick.id === job.toId);
                return {
                    key: `work:${job.id}`,
                    title: brickWorkTitle(job.ask),
                    sub: words.chat.brick.work.needsOk({ name: helper?.name ?? job.toName }),
                    picture: { look: helper?.characterTextureId ?? null },
                    button: words.chat.brick.work.see(),
                    open: () => openChat(job.fromId),
                };
            })
    );

    $: working = $openBrickJobsStore.filter((job) => job.status !== "waiting");

    async function stop(job: BrickJob) {
        stopping = new Set([...stopping, job.id]);
        const stopped = await stopBrickJob(job.id);
        stopping = new Set([...stopping].filter((id) => id !== job.id));
        if (!stopped) warningMessageStore.addWarningMessage($LL.chat.brick.work.stopFailed());
    }

    function onRowKey(event: KeyboardEvent, open: () => void) {
        if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        open();
    }

    let release: (() => void) | undefined;
    let remove: (() => void) | undefined;
    onMount(() => {
        release = followOpenBrickJobs();
        remove = addNeedsYou(waiting);
    });
    onDestroy(() => {
        release?.();
        remove?.();
    });
</script>

{#if $needsYouStore.length > 0}
    <div class="bn-sec" data-testid="bricksNeedsYou">{$LL.chat.brick.work.needsYou()} · {$needsYouStore.length}</div>
    {#each $needsYouStore as row (row.key)}
        <div
            class="bn-row"
            role="button"
            tabindex="0"
            data-testid="bricksNeedsYouRow"
            on:click={row.open}
            on:keydown={(event) => onRowKey(event, row.open)}
        >
            <span class="bn-pic">
                {#if "look" in row.picture}
                    <BrickPicture look={row.picture.look} />
                {:else if row.picture.src}
                    <img class="bn-face" src={row.picture.src} alt="" draggable="false" />
                {/if}
            </span>
            <span class="bn-tx">
                <span class="bn-t" dir="auto">{row.title}</span>
                {#if row.sub}<span class="bn-m">{row.sub}</span>{/if}
            </span>
            {#if row.button}
                <PageButton tall testId="bricksNeedsYouOpen" on:click={(event) => (event.stopPropagation(), row.open())}
                    >{row.button}</PageButton
                >
            {/if}
        </div>
    {/each}
{/if}
{#if working.length > 0}
    <div class="bn-sec" data-testid="bricksWorking">{$LL.chat.brick.work.workingNow()} · {working.length}</div>
    {#each working as job (job.id)}
        {@const helper = ($myBricksStore ?? []).find((brick) => brick.id === job.toId)}
        <div
            class="bn-row"
            role="button"
            tabindex="0"
            data-testid="bricksWorkingRow"
            on:click={() => openChat(job.fromId)}
            on:keydown={(event) => onRowKey(event, () => openChat(job.fromId))}
        >
            <span class="bn-pic"><BrickPicture look={helper?.characterTextureId ?? null} /></span>
            <span class="bn-tx">
                <span class="bn-t" dir="auto">{brickWorkTitle(job.ask)}</span>
                <span class="bn-m" dir="auto">{helper?.name ?? job.toName}</span>
            </span>
            <PageButton
                tall
                testId="bricksWorkingStop"
                disabled={stopping.has(job.id)}
                on:click={(event) => {
                    event.stopPropagation();
                    stop(job).catch((error) => console.error(error));
                }}>{$LL.chat.brick.work.stop()}</PageButton
            >
        </div>
    {/each}
{/if}

<style>
    /* Drawn as the Bricks page's own sections and rows. */
    .bn-sec {
        display: flex;
        align-items: center;
        min-height: 36px;
        margin: 4px 0 0;
        padding: 0 8px;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: rgba(244, 242, 250, 0.5);
    }
    .bn-row {
        display: flex;
        align-items: center;
        gap: 10px;
        flex: none;
        min-height: 56px;
        padding: 6px 8px;
        border-radius: 14px;
        color: #fff;
        cursor: pointer;
    }
    @media (hover: hover) {
        .bn-row:hover {
            background: rgba(255, 255, 255, 0.05);
        }
    }
    .bn-row:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: -2px;
    }
    .bn-pic {
        display: grid;
        place-items: center;
        flex: none;
        width: 44px;
        height: 44px;
        overflow: hidden;
        border-radius: 50%;
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.28);
    }
    .bn-face {
        width: 100%;
        height: 100%;
        object-fit: cover;
    }
    .bn-tx {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
    }
    .bn-t,
    .bn-m {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        text-align: start;
    }
    .bn-t {
        font-size: 14px;
        font-weight: 600;
    }
    .bn-m {
        font-size: 12.5px;
        line-height: 1.3;
        color: rgba(244, 242, 250, 0.64);
    }
</style>
