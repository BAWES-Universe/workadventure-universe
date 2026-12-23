<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { openModal } from "svelte-modals";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import PageGroup from "../../../external-modules/bots/components/page/PageGroup.svelte";
    import PageSegment from "../../../external-modules/bots/components/page/PageSegment.svelte";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { inLanguage, splitLessons, type Lesson, type Lessons } from "./BrickLesson";
    import { brickLessons, changeLessons, loadLessons } from "./BrickLessonStore";
    import BrickLessonBars from "./BrickLessonBars.svelte";
    import BrickLessonTest from "./BrickLessonTest.svelte";
    import { IconSchool } from "@wa-icons";
    import "../BrickGroups.css";

    /**
     * Skills on a Brick's page (approved item 43): what it learned, with its two scores, See the test and Forget; what it can learn
     * next, with Learn; and whether it asks first (the start) or learns by itself.
     */
    export let botId: string;
    export let open = false;
    export let onToggle: (id: string) => void;

    /** While a test runs, the group asks again this often. */
    const LOOK_AGAIN_MS = 15_000;

    let busy = false;
    let timer: ReturnType<typeof setInterval> | undefined;

    onMount(() => {
        void loadLessons(botId);
        timer = setInterval(() => {
            if (open && running) void loadLessons(botId);
        }, LOOK_AGAIN_MS);
    });
    onDestroy(() => clearInterval(timer));

    $: stored = $brickLessons.get(botId);
    $: lessons = stored && stored !== "failed" ? stored : undefined;
    $: groups = splitLessons(lessons?.lessons ?? []);
    $: learned = groups.known.filter((lesson) => lesson.status === "kept").length;
    $: running = groups.known.some((lesson) => lesson.status === "wanted" || lesson.status === "testing");
    $: waiting = groups.known.some((lesson) => lesson.waiting);
    $: aiWaiting = groups.known.some((lesson) => lesson.aiWaiting);
    $: brief = !lessons
        ? ""
        : waiting
        ? $LL.chat.brick.lesson.waitingUsage()
        : aiWaiting
        ? $LL.chat.waiting()
        : running
        ? $LL.chat.brick.lesson.testing()
        : learned > 0
        ? $LL.chat.brick.lesson.learned({ count: learned })
        : $LL.chat.brick.lesson.none();

    function change(what: { action: "learn" | "forget"; lessonId: string } | { action: "by"; by: Lessons["by"] }) {
        if (busy) return;
        busy = true;
        void changeLessons(botId, what)
            .then((done) => {
                if (!done) warningMessageStore.addWarningMessage($LL.chat.brick.lesson.changeFailed());
            })
            .finally(() => (busy = false));
    }

    const nextLine = (lesson: Lesson) =>
        lesson.status === "failed" ? $LL.chat.brick.lesson.failed() : $LL.chat.brick.lesson.nextLine();
</script>

<PageGroup id="skills" icon={IconSchool} title={$LL.chat.brick.lesson.title()} {brief} {open} {onToggle}>
    <div class="bkg" data-testid="brickSkills">
        {#if stored === "failed"}
            <div class="bkg-retry">
                <p class="bkg-lead">{$LL.chat.brick.lesson.loadFailed()}</p>
                <PageButton testId="skillsRetry" on:click={() => loadLessons(botId)}
                    >{$LL.chat.brick.lesson.retry()}</PageButton
                >
            </div>
        {:else if lessons}
            {#each groups.known as lesson (lesson.id)}
                <section class="bks" data-testid="skillCard">
                    <div>
                        <p class="bkg-t">{inLanguage(lesson.title, $locale)}</p>
                        <p class="bkg-cn">{inLanguage(lesson.school, $locale)}</p>
                    </div>
                    {#if lesson.before !== null && lesson.after !== null}
                        <BrickLessonBars before={lesson.before} after={lesson.after} total={lesson.total} />
                        {#if lesson.status === "not_kept"}
                            <p class="bkg-cn">{$LL.chat.brick.lesson.notKept()}</p>
                        {/if}
                        <div class="bks-acts">
                            <PageButton
                                testId="skillSeeTest"
                                on:click={() => openModal(BrickLessonTest, { botId, lessonId: lesson.id })}
                                >{$LL.chat.brick.lesson.seeTest()}</PageButton
                            >
                            <PageButton
                                disabled={busy}
                                testId="skillForget"
                                on:click={() => change({ action: "forget", lessonId: lesson.id })}
                                >{$LL.chat.brick.lesson.forget()}</PageButton
                            >
                        </div>
                    {:else}
                        <p class="bkg-cn" role="status">
                            {lesson.waiting
                                ? $LL.chat.brick.lesson.waitingUsage()
                                : lesson.aiWaiting
                                ? $LL.chat.waiting()
                                : $LL.chat.brick.lesson.testing()}
                        </p>
                        <div class="bks-acts">
                            <PageButton
                                disabled={busy}
                                testId="skillStop"
                                on:click={() => change({ action: "forget", lessonId: lesson.id })}
                                >{$LL.chat.brick.lesson.stop()}</PageButton
                            >
                        </div>
                    {/if}
                </section>
            {/each}
            {#if groups.next.length}
                <p class="bkg-cap gap">{$LL.chat.brick.lesson.next()}</p>
                {#each groups.next as lesson (lesson.id)}
                    <div class="bkg-tap" data-testid="skillNext">
                        <span class="bkg-mtx">
                            <span class="bkg-t">{inLanguage(lesson.title, $locale)}</span>
                            <span class="bkg-cn">{nextLine(lesson)}</span>
                        </span>
                        <PageButton
                            disabled={busy}
                            testId="skillLearn"
                            on:click={() => change({ action: "learn", lessonId: lesson.id })}
                            >{$LL.chat.brick.lesson.learn()}</PageButton
                        >
                    </div>
                {/each}
                <p class="bkg-note">{$LL.chat.brick.lesson.cost()}</p>
            {/if}
            <p class="bkg-cap gap">{$LL.chat.brick.lesson.byLabel()}</p>
            <PageSegment
                label={$LL.chat.brick.lesson.byLabel()}
                options={[
                    { value: "ask", label: $LL.chat.brick.lesson.byAsk(), testId: "skillsByAsk" },
                    { value: "itself", label: $LL.chat.brick.lesson.byItself(), testId: "skillsByItself" },
                ]}
                value={lessons.by}
                onPick={(by) => change({ action: "by", by: by === "itself" ? "itself" : "ask" })}
            />
        {/if}
    </div>
</PageGroup>

<style>
    .bks {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 12px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.06);
    }
    p {
        margin: 0;
    }
    .bks-acts {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }
</style>
