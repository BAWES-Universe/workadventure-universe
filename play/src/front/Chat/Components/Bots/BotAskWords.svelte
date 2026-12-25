<script lang="ts">
    /**
     * A line of the interface's language with names inside it, each marked with `isolate` (BotAsk.ts). The line follows the
     * interface's direction; each name keeps its own, so a Latin name in an Arabic line does not turn the line around.
     */
    export let text: string;

    $: parts = text.split(/[\u2068\u2069]/);
</script>

<!-- One span, on one line: in a flex row the pieces would be pulled apart -->
<span
    >{#each parts as part, i (i)}{#if i % 2}<bdi>{part}</bdi>{:else}{part}{/if}{/each}</span
>
