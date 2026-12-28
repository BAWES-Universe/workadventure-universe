<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import type { MySuggestion } from "../../external-modules/bots/services/BotApiService";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import BrickSheet from "./BrickSheet.svelte";

    /** "What I helped with": the suggestions they asked to be remembered for, where each stands, and the way to take that back. */
    export let isOpen: boolean;

    let list: MySuggestion[] | null | undefined;
    let busy = false;

    const load = () => void botApiService.myBrickSuggestions().then((found) => (list = found));
    load();

    async function forget(id: string) {
        busy = true;
        if (await botApiService.forgetBrickSuggestion(id)) list = (list ?? []).filter((one) => one.id !== id);
        busy = false;
    }
</script>

{#if isOpen}
    <BrickSheet title={$LL.chat.brick.suggestion.helped()} testId="brickHelpedSheet">
        {#if list === null}
            <p>{$LL.chat.brick.suggestion.failed()}</p>
            <PageButton tall on:click={load}>{$LL.chat.brick.suggestion.retry()}</PageButton>
        {:else if list && list.length === 0}
            <p>{$LL.chat.brick.suggestion.none()}</p>
        {:else if list}
            <ul>
                {#each list as one (one.id)}
                    <li data-testid="brickHelpedItem">
                        <strong dir="auto">{one.title}</strong>
                        <span>
                            {one.progress === "fixed" && one.release
                                ? $LL.chat.brick.suggestion.liveIn({ release: one.release })
                                : $LL.chat.brick.report.progress[one.progress]()}
                        </span>
                        <PageButton disabled={busy} on:click={() => forget(one.id)}
                            >{$LL.chat.brick.suggestion.forget()}</PageButton
                        >
                    </li>
                {/each}
            </ul>
        {/if}
    </BrickSheet>
{/if}

<style>
    ul {
        display: grid;
        gap: 14px;
        margin: 0;
        padding: 0;
        list-style: none;
    }
    li {
        display: grid;
        justify-items: start;
        gap: 4px;
        overflow-wrap: anywhere;
    }
    span {
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.64);
    }
    p {
        margin: 0;
    }
</style>
