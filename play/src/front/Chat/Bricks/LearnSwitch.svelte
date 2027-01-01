<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import PageSwitch from "../../external-modules/bots/components/page/PageSwitch.svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { correctionList } from "./BrickCorrections";

    /**
     * "Learn from corrections" (universe-ux #135), one a Brick, on from the start. Off saves nothing new and keeps what is there.
     * Shown once there is something it kept, and while it is off.
     */
    export let botId: string;

    const list = correctionList(botId);

    function set(learn: boolean) {
        list.setLearn(learn)
            .then((kept) => {
                if (!kept) warningMessageStore.addWarningMessage($LL.chat.brick.corrections.failed());
            })
            .catch((error) => console.error(error));
    }
</script>

{#if $list.state === "ready" && ($list.items.length > 0 || !$list.learn)}
    <label class="ls" for="learn-{botId}">
        <span class="ls-words">
            <span class="ls-t">{$LL.chat.brick.corrections.learn()}</span>
            <span class="ls-n">{$LL.chat.brick.corrections.learnNote()}</span>
        </span>
        <PageSwitch
            id="learn-{botId}"
            testId="learnCorrections"
            checked={$list.learn}
            label={$LL.chat.brick.corrections.learn()}
            onChange={set}
        />
    </label>
{/if}

<style>
    .ls {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        min-height: 44px;
        margin: 0;
        padding: 4px;
        cursor: pointer;
    }
    .ls-words {
        display: flex;
        flex-direction: column;
    }
    .ls-t {
        font-size: 14px;
        font-weight: 600;
    }
    .ls-n {
        font-size: 12px;
        color: rgba(244, 242, 250, 0.64);
    }
</style>
