<script lang="ts">
    import { onMount } from "svelte";
    import { readable, type Readable } from "svelte/store";
    import { openModal } from "svelte-modals";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { inLanguage, type LessonResult } from "./BrickLesson";
    import { brickLessons, changeLessons, loadLessons } from "./BrickLessonStore";
    import BrickLessonBars from "./BrickLessonBars.svelte";
    import BrickLessonTest from "./BrickLessonTest.svelte";

    /** "I took a short lesson" in a Brick's chat (approved item 43): the two scores, See the test and Forget it. */
    export let result: LessonResult;
    /** The message was removed: nothing of it is drawn. */
    export let deleted: Readable<boolean> = readable(false);

    let busy = false;

    onMount(() => {
        void loadLessons(result.botId);
    });

    $: stored = $brickLessons.get(result.botId);
    // As it is now: a lesson forgotten since this message was said no longer offers its test or Forget
    $: now = stored && stored !== "failed" ? stored.lessons.find((lesson) => lesson.id === result.id) : undefined;
    $: gone = now?.status === "forgotten";

    async function forget() {
        busy = true;
        if (!(await changeLessons(result.botId, { action: "forget", lessonId: result.id })))
            warningMessageStore.addWarningMessage($LL.chat.brick.lesson.changeFailed());
        busy = false;
    }
</script>

{#if !$deleted}
    <div class="blc" data-testid="brickLessonCard">
        <p>
            {result.status === "kept" ? $LL.chat.brick.lesson.took() : $LL.chat.brick.lesson.tried()}
            <strong>{inLanguage(result.title, $locale)}.</strong>
        </p>
        {#if result.status !== "failed" && result.before !== null && result.after !== null}
            <BrickLessonBars before={result.before} after={result.after} total={result.total} />
        {/if}
        {#if result.status === "not_kept"}
            <p class="blc-note">{$LL.chat.brick.lesson.notKeptChat()}</p>
        {:else if result.status === "failed"}
            <p class="blc-note">{$LL.chat.brick.lesson.failedChat()}</p>
        {/if}
        <p class="blc-note">{$LL.chat.brick.lesson.practised()}</p>
        {#if gone}
            <p class="blc-note" data-testid="brickLessonForgotten">{$LL.chat.brick.lesson.forgotten()}</p>
        {:else if result.status !== "failed"}
            <div class="blc-acts">
                <PageButton
                    tall
                    testId="brickLessonSeeTest"
                    on:click={() => openModal(BrickLessonTest, { botId: result.botId, lessonId: result.id })}
                    >{$LL.chat.brick.lesson.seeTest()}</PageButton
                >
                {#if result.status === "kept"}
                    <PageButton tall disabled={busy} testId="brickLessonForgetIt" on:click={forget}
                        >{$LL.chat.brick.lesson.forgetIt()}</PageButton
                    >
                {/if}
            </div>
        {/if}
    </div>
{/if}

<style>
    .blc {
        display: flex;
        flex-direction: column;
        gap: 10px;
        box-sizing: border-box;
        max-width: 360px;
        margin-block: 0 8px;
        margin-inline: 52px 16px;
        padding: 14px;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.07);
        color: #fff;
        font-size: 14px;
        line-height: 1.45;
        text-align: start;
    }
    p {
        margin: 0;
    }
    .blc-note {
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.64);
    }
    .blc-acts {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }
</style>
