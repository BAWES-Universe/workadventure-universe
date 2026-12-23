<script lang="ts">
    import { onMount } from "svelte";
    import { closeModal } from "svelte-modals";
    import LL from "../../../../i18n/i18n-svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { keepFocusInside } from "../keepFocusInside";
    import { readLessonTest, type LessonQuestion } from "./BrickLesson";
    import { IconCheck, IconChevronLeft, IconX } from "@wa-icons";

    /** "The test" (approved item 43): every made-up question with what the Brick answered before and after. Misses are shown too. */
    export let isOpen: boolean;
    export let botId: string;
    export let lessonId: string;

    let questions: LessonQuestion[] | undefined;
    let failed = false;

    async function load() {
        failed = false;
        try {
            questions = readLessonTest(await botApiService.brickLessonTest(botId, lessonId));
            failed = !questions;
        } catch (error) {
            console.warn("Could not read a lesson's test", error);
            failed = true;
        }
    }

    onMount(() => {
        void load();
    });

    const quoted = (answer: string) => (answer ? `“${answer}”` : "—");
</script>

{#if isOpen}
    <div class="blt-scrim">
        <div
            class="blt u-surface"
            role="dialog"
            aria-modal="true"
            aria-label={$LL.chat.brick.lesson.testTitle()}
            data-testid="brickLessonTest"
            use:keepFocusInside={closeModal}
        >
            <header>
                <button
                    type="button"
                    class="blt-back"
                    aria-label={$LL.chat.brick.lesson.back()}
                    data-testid="brickLessonTestBack"
                    on:click={() => closeModal()}
                >
                    <IconChevronLeft font-size="20" />
                </button>
                <h2>{$LL.chat.brick.lesson.testTitle()}</h2>
            </header>
            <div class="blt-body">
                {#if failed}
                    <p class="blt-lead" role="alert">{$LL.chat.brick.lesson.loadFailed()}</p>
                    <PageButton testId="brickLessonTestRetry" on:click={load}
                        >{$LL.chat.brick.lesson.retry()}</PageButton
                    >
                {:else if questions}
                    <p class="blt-lead">{$LL.chat.brick.lesson.testLead({ total: questions.length })}</p>
                    {#each questions as question (question.id)}
                        <section data-testid="brickLessonQuestion">
                            <p class="blt-cap">{$LL.chat.brick.lesson.question({ n: question.id })}</p>
                            <p class="blt-ask" dir="auto">{question.ask}</p>
                            {#if !question.before.right && !question.after.right}
                                <div class="blt-row">
                                    <span class="blt-mark miss"><IconX font-size="16" /></span>
                                    <span>
                                        <span class="blt-when">{$LL.chat.brick.lesson.both()}</span>
                                        <span class="blt-said">{$LL.chat.brick.lesson.missedBoth()}</span>
                                    </span>
                                </div>
                            {:else}
                                {#each [{ side: question.before, label: $LL.chat.brick.lesson.before() }, { side: question.after, label: $LL.chat.brick.lesson.after() }] as row (row.label)}
                                    <div class="blt-row">
                                        <span class="blt-mark" class:miss={!row.side.right}>
                                            {#if row.side.right}
                                                <IconCheck font-size="16" />
                                            {:else}
                                                <IconX font-size="16" />
                                            {/if}
                                        </span>
                                        <span>
                                            <span class="blt-when">
                                                {row.label}
                                                <span class="sr-only"
                                                    >{row.side.right
                                                        ? $LL.chat.brick.lesson.right()
                                                        : $LL.chat.brick.lesson.wrong()}</span
                                                >
                                            </span>
                                            <span class="blt-said" dir="auto">{quoted(row.side.answer)}</span>
                                        </span>
                                    </div>
                                {/each}
                            {/if}
                        </section>
                    {/each}
                {/if}
            </div>
            <p class="blt-foot">{$LL.chat.brick.lesson.never()}</p>
        </div>
    </div>
{/if}

<style>
    .blt-scrim {
        position: fixed;
        inset: 0;
        z-index: 2001;
        display: flex;
        align-items: center;
        justify-content: center;
        background: rgba(0, 0, 0, 0.5);
        pointer-events: auto;
    }
    .blt {
        display: flex;
        flex-direction: column;
        box-sizing: border-box;
        width: 100%;
        max-width: 428px;
        height: min(720px, 100%);
        overflow: hidden;
        border-radius: 20px;
        color: #fff;
        text-align: start;
    }
    @media (max-width: 640px) {
        .blt {
            max-width: none;
            height: 100%;
            border-radius: 0;
        }
    }
    header {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: calc(10px + env(safe-area-inset-top)) 12px 8px;
    }
    .blt-back {
        display: grid;
        place-items: center;
        width: 40px;
        height: 40px;
        margin: 0;
        padding: 0;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
        cursor: pointer;
    }
    .blt-back:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    :global([dir="rtl"]) .blt-back :global(svg) {
        transform: scaleX(-1);
    }
    h2 {
        margin: 0;
        font-size: 16px;
        font-weight: 700;
        text-transform: none;
        letter-spacing: normal;
    }
    p {
        margin: 0;
    }
    .blt-body {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 10px;
        min-height: 0;
        padding: 8px 12px;
        overflow-y: auto;
    }
    .blt-lead {
        font-size: 13px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.72);
    }
    section {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 12px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.05);
    }
    .blt-cap {
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: rgba(244, 242, 250, 0.64);
    }
    .blt-ask {
        padding-bottom: 8px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
        font-size: 14px;
        font-weight: 700;
    }
    .blt-row {
        display: flex;
        align-items: flex-start;
        gap: 12px;
    }
    .blt-mark {
        flex: none;
        color: #6ee77a;
    }
    .blt-mark.miss {
        color: #ff8a7a;
    }
    .blt-when,
    .blt-said {
        display: block;
        overflow-wrap: anywhere;
    }
    .blt-when {
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.64);
    }
    .blt-said {
        font-size: 14px;
        line-height: 1.4;
    }
    .blt-foot {
        padding: 10px 16px calc(12px + env(safe-area-inset-bottom));
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.64);
    }
</style>
