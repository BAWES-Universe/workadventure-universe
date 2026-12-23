<script lang="ts">
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { inLanguage, type LessonWords } from "./BrickLesson";
    import { IconSchool } from "@wa-icons";

    /** Under an answer that used a lesson: "Using what I learned at Universe Academy". */
    export let school: LessonWords;
</script>

<p class="bll" data-testid="brickLearnedLine">
    <IconSchool font-size="14" aria-hidden="true" />
    <span>{$LL.chat.brick.lesson.used({ school: inLanguage(school, $locale) })}</span>
</p>

<style>
    .bll {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-block: 0 8px;
        margin-inline: 52px 16px;
        font-size: 12px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
    }
</style>
