<script lang="ts">
    import { onDestroy } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { replyLimitTime } from "../Bots/BotReplyLimit";
    import BrickPicture from "./BrickPicture.svelte";
    import { brickWorkState, brickWorkTitle, isOpenBrickJob } from "./BrickWork";
    import { askMoreForBrickJob, followBrickJob, refreshBrickJob, stopBrickJob } from "./BrickWorkStore";
    import { brickWorkLine, brickWorkStateWord } from "./BrickWorkWords";
    import { myBricksStore } from "./MyBricksStore";
    import { openBrickMind } from "./Templates/OpenBrick";

    /**
     * The job card (game #2277), under the reply of the Brick that asked: what was asked, who is helping and how far they
     * are, what it has used, with Stop while there is something to stop. It is the same card after the job ends, without
     * Stop. When the job stopped for want of replies, a second card says which ran out and what can be done.
     */
    export let workId: string;

    // A message keeps the job it was sent with, so the job is followed once, for as long as the card is on screen
    const { job: store, release } = followBrickJob(workId);
    onDestroy(release);

    let stopping = false;
    let asking = false;

    $: job = $store;
    $: state = job ? brickWorkState(job) : undefined;
    $: open = !!job && isOpenBrickJob(job);
    $: helper = job ? ($myBricksStore ?? []).find((brick) => brick.id === job?.toId) : undefined;
    $: name = job ? helper?.name ?? job.toName : "";
    // What is used up stays on screen until Orbit says otherwise: a time passing here is not its answer. From then on
    // the card says it is checking, and reads the job again
    let passed = false;
    let passTimer: ReturnType<typeof setTimeout> | undefined;
    function waitFor(resumesAt: string | null | undefined) {
        clearTimeout(passTimer);
        const left = resumesAt ? Date.parse(resumesAt) - Date.now() : undefined;
        passed = left !== undefined && left <= 0;
        if (left !== undefined && left > 0) {
            passTimer = setTimeout(() => {
                passed = true;
                refreshBrickJob(workId);
            }, left);
        }
    }
    $: waitFor(job?.usedUp?.resumesAt);
    onDestroy(() => clearTimeout(passTimer));
    $: usedUp = job?.usedUp;
    $: usedUpText = usedUp
        ? [
              passed ? $LL.chat.brick.work.usedUpChecking() : "",
              usedUp.resumesAt && !passed
                  ? $LL.chat.brick.work.usedUpBack({ time: replyLimitTime(usedUp.resumesAt, $locale) })
                  : "",
              usedUp.limit === "tasks" ? $LL.chat.brick.work.usedUpChat() : "",
              $LL.chat.brick.work.usedUpAgain(),
          ]
              .filter(Boolean)
              .join(" ")
        : "";

    async function askMore() {
        asking = true;
        const asked = await askMoreForBrickJob(workId);
        asking = false;
        if (!asked) warningMessageStore.addWarningMessage($LL.chat.brick.work.askMoreFailed());
    }

    async function stop() {
        stopping = true;
        const stopped = await stopBrickJob(workId);
        stopping = false;
        if (!stopped) warningMessageStore.addWarningMessage($LL.chat.brick.work.stopFailed());
    }
</script>

{#if job && state}
    <div
        class="bw"
        class:open
        role="group"
        aria-label={$LL.chat.brick.work.cardLabel({ title: brickWorkTitle(job.ask) })}
        data-testid="brickWorkCard"
    >
        <div class="bw-head">
            <b class="bw-title" dir="auto">{brickWorkTitle(job.ask)}</b>
            {#if open}
                <span class="bw-live"><span class="bw-dot" />{$LL.chat.brick.work.live()}</span>
            {/if}
        </div>
        <div class="bw-row" aria-live="polite">
            <BrickPicture look={helper?.characterTextureId ?? null} size={34} />
            <span class="bw-who">
                <b dir="auto">{name}</b>
                <span>{brickWorkLine(job, $LL)}</span>
            </span>
            <span class="bw-state {state}" data-testid="brickWorkState">{brickWorkStateWord(state, $LL)}</span>
        </div>
        {#if job.replies > 0}
            <p class="bw-used" data-testid="brickWorkUsed">
                <span>{$LL.chat.brick.work.fromAllowance()}</span>
                <b>{$LL.chat.brick.work.replyCount({ count: job.replies })}</b>
            </p>
        {:else if job.ownKey}
            <p class="bw-used" data-testid="brickWorkUsed">
                <span>{$LL.chat.brick.work.onOwnKey()}</span>
            </p>
        {/if}
        {#if job.appStep === "ran" && !open && state !== "done"}
            <p class="bw-note">{$LL.chat.brick.work.appStepRan()}</p>
        {:else if job.appStep === "maybe" && !open}
            <p class="bw-note">{$LL.chat.brick.work.appStepMaybe()}</p>
        {/if}
        {#if open}
            <button
                type="button"
                class="bw-stop"
                data-testid="brickWorkStop"
                disabled={stopping}
                on:click|stopPropagation={() => {
                    stop().catch((error) => console.error(error));
                }}>{$LL.chat.brick.work.stop()}</button
            >
        {/if}
    </div>
    {#if usedUp}
        <div class="bw bw-out" role="group" aria-labelledby="bw-out-{workId}" data-testid="brickWorkUsedUp">
            <b class="bw-out-title" id="bw-out-{workId}">
                {usedUp.limit === "tasks" ? $LL.chat.brick.work.usedUpTasks() : $LL.chat.brick.work.usedUpAll()}
            </b>
            <p class="bw-note" dir="auto">{usedUpText}</p>
            {#if usedUp.canAsk}
                <button
                    type="button"
                    class="bw-cta"
                    data-testid="brickWorkAskMore"
                    disabled={asking || usedUp.asked}
                    on:click|stopPropagation={() => {
                        askMore().catch((error) => console.error(error));
                    }}>{usedUp.asked ? $LL.chat.brick.work.askedMore() : $LL.chat.brick.work.askMore()}</button
                >
            {/if}
            <button
                type="button"
                class="bw-stop"
                data-testid="brickWorkOwnAccount"
                on:click|stopPropagation={() => openBrickMind(job?.toId ?? "", "own-account")}
                >{$LL.chat.brick.work.ownAccount()}</button
            >
        </div>
    {/if}
{/if}

<style>
    .bw {
        display: flex;
        flex-direction: column;
        gap: 4px;
        box-sizing: border-box;
        width: 320px;
        max-width: 100%;
        margin: 6px 0 2px;
        padding: 12px 14px;
        border-radius: 18px;
        background: #0d0b17;
        box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.14);
        color: #fff;
        text-align: start;
    }
    .bw.open {
        box-shadow: inset 0 0 0 1.5px rgba(167, 139, 250, 0.45);
    }
    .bw-head {
        display: flex;
        align-items: flex-start;
        gap: 8px;
    }
    .bw-title {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
        font-size: 14px;
        line-height: 1.35;
    }
    .bw-live {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex: none;
        font-size: 12px;
        font-weight: 700;
        color: #c4b5fd;
    }
    .bw-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #a78bfa;
        animation: bw-pulse 1.6s ease-in-out infinite;
    }
    @keyframes bw-pulse {
        50% {
            opacity: 0.35;
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .bw-dot {
            animation: none;
        }
    }
    .bw-row {
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 46px;
    }
    .bw-who {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(255, 255, 255, 0.7);
    }
    .bw-who b {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 13.5px;
        font-weight: 600;
        color: #fff;
    }
    .bw-state {
        flex: none;
        font-size: 12px;
        font-weight: 700;
        color: rgba(255, 255, 255, 0.7);
    }
    .bw-state.working {
        color: #c4b5fd;
    }
    .bw-state.done {
        color: #86efac;
    }
    .bw-state.needsYou,
    .bw-state.notStarted {
        color: #fcd34d;
    }
    .bw-used {
        display: flex;
        justify-content: space-between;
        gap: 12px;
        margin: 0;
        padding-top: 8px;
        border-top: 1px solid rgba(255, 255, 255, 0.14);
        font-size: 12.5px;
        line-height: 1.4;
        color: rgba(255, 255, 255, 0.82);
    }
    .bw-used b {
        flex: none;
        color: #fff;
    }
    .bw-out {
        gap: 8px;
        box-shadow: inset 0 0 0 1.5px rgba(167, 139, 250, 0.45);
    }
    .bw-out-title {
        font-size: 14px;
        line-height: 1.35;
    }
    .bw-cta {
        min-height: 44px;
        margin: 4px 0 0;
        border: 0;
        border-radius: 999px;
        background: linear-gradient(90deg, #7c2ae8, #4156f6);
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .bw-cta:disabled {
        opacity: 0.6;
        cursor: default;
    }
    .bw-cta:focus-visible {
        outline: 3px solid #c4b5fd;
        outline-offset: 2px;
    }
    .bw-note {
        margin: 0;
        font-size: 12.5px;
        line-height: 1.4;
        color: rgba(255, 255, 255, 0.82);
    }
    .bw-stop {
        min-height: 44px;
        margin: 4px 0 0;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.12);
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .bw-stop:disabled {
        opacity: 0.6;
        cursor: default;
    }
    .bw-stop:focus-visible {
        outline: 3px solid #c4b5fd;
        outline-offset: 2px;
    }
</style>
