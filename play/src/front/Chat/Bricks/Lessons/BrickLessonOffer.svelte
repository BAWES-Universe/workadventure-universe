<script lang="ts">
    import { onMount } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { inLanguage, type LessonOffer } from "./BrickLesson";
    import { brickLessons, changeLessons, loadLessons } from "./BrickLessonStore";

    /** The one offer of a lesson under a Brick's answer: nothing is taken until the owner presses Learn. */
    export let offer: LessonOffer;

    let busy = false;
    let notNow = false;

    onMount(() => {
        void loadLessons(offer.botId);
    });

    $: stored = $brickLessons.get(offer.botId);
    $: lesson =
        stored && stored !== "failed" ? stored.lessons.find((lesson) => lesson.id === offer.lessonId) : undefined;
    $: status = lesson?.status;
    $: offered = status === "offered";

    async function learn() {
        busy = true;
        if (!(await changeLessons(offer.botId, { action: "learn", lessonId: offer.lessonId })))
            warningMessageStore.addWarningMessage($LL.chat.brick.lesson.changeFailed());
        busy = false;
    }
</script>

{#if status !== undefined && !notNow && (offered || status === "wanted" || status === "testing")}
    <div class="blo" data-testid="brickLessonOffer">
        <p>{$LL.chat.brick.lesson.offer()} <strong>{inLanguage(offer.title, $locale)}.</strong></p>
        {#if offered}
            <p class="blo-note">{$LL.chat.brick.lesson.cost()}</p>
            <div class="blo-acts">
                <PageButton tall go disabled={busy} testId="brickLessonOfferLearn" on:click={learn}
                    >{$LL.chat.brick.lesson.learn()}</PageButton
                >
                <PageButton tall testId="brickLessonOfferNotNow" on:click={() => (notNow = true)}
                    >{$LL.chat.brick.lesson.notNow()}</PageButton
                >
            </div>
        {:else}
            <p class="blo-note">
                {lesson?.waiting
                    ? $LL.chat.brick.lesson.waitingUsage()
                    : lesson?.aiWaiting
                    ? $LL.chat.waiting()
                    : $LL.chat.brick.lesson.testing()}
            </p>
        {/if}
    </div>
{/if}

<style>
    .blo {
        display: flex;
        flex-direction: column;
        gap: 8px;
        box-sizing: border-box;
        max-width: 360px;
        margin-block: 0 8px;
        margin-inline: 52px 16px;
        padding: 12px 14px;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.05);
        color: #fff;
        font-size: 14px;
        line-height: 1.45;
        text-align: start;
    }
    p {
        margin: 0;
    }
    .blo-note {
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.64);
    }
    .blo-acts {
        display: flex;
        gap: 8px;
    }
</style>
