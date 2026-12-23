<script lang="ts">
    /**
     * The latest words of a chat on one line of a list, after who wrote them. The words keep their own direction: on a page
     * from right to left, English words that are too long are cut at their end, not at their start.
     */
    export let who: string | undefined = undefined;
    export let words: string;
    export let testId: string | undefined = undefined;
</script>

<span class="flex min-w-0 grow" data-testid={testId}>
    {#if who}<span class="who me-1 shrink-0 truncate"><bdi>{who}</bdi>:</span>{/if}<span
        class="min-w-0 truncate"
        dir="auto">{who ? ` ${words}` : words}</span
    ></span
>

<style>
    .who {
        max-width: 50%;
    }
</style>
