<script lang="ts">
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { shortDay } from "./Brick";
    import { correctionList, type Correction } from "./BrickCorrections";
    import CorrectionField from "./CorrectionField.svelte";
    import { IconChevronRight, IconLock } from "@wa-icons";
    import "./BrickGroups.css";

    /**
     * "How you like things done" (universe-ux #135), above what the Brick remembers about the person: each with Edit and Forget.
     * The same on the Brick's page and in the sheet its chat menu opens. Shown only when there is one.
     */
    export let botId: string;

    /** The first rows shown before "See all". */
    const FIRST = 4;

    const list = correctionList(botId);
    let editing: string | undefined;
    let all = false;

    $: shown = all ? $list.items : $list.items.slice(0, FIRST);

    function forget(item: Correction) {
        list.forget(item.id)
            .then((gone) => {
                if (!gone) warningMessageStore.addWarningMessage($LL.chat.brick.memory.forgotFailed());
            })
            .catch((error) => console.error(error));
    }
</script>

{#if $list.items.length > 0}
    <h4 class="cr-head">{$LL.chat.brick.corrections.heading()}</h4>
    {#each shown as item (item.id)}
        {#if editing === item.id}
            <CorrectionField {botId} id={item.id} text={item.text} onDone={() => (editing = undefined)} />
        {:else}
            <div class="bkg-tap" data-testid="correctionRow">
                <span class="bkg-mtx">
                    <span class="bkg-t" dir="auto">{item.text}</span>
                    <span class="bkg-cn priv"
                        ><IconLock font-size="12" />{item.saidAt !== null
                            ? $LL.chat.brick.memory.fromChat({ date: shortDay(item.saidAt, $locale) })
                            : $LL.chat.brick.memory.fromChatUndated()}</span
                    >
                </span>
                <PageButton testId="correctionEdit" on:click={() => (editing = item.id)}
                    >{$LL.chat.brick.corrections.edit()}</PageButton
                >
                <PageButton testId="correctionForget" on:click={() => forget(item)}
                    >{$LL.chat.brick.corrections.forget()}</PageButton
                >
            </div>
        {/if}
    {/each}
    {#if !all && $list.items.length > FIRST}
        <button type="button" class="bkg-tap" data-testid="correctionSeeAll" on:click={() => (all = true)}>
            <span class="bkg-mtx"
                ><span class="bkg-t">{$LL.chat.brick.corrections.seeAll({ count: $list.items.length })}</span></span
            >
            <IconChevronRight class="bkg-go" font-size="18" />
        </button>
    {/if}
{/if}

<style>
    .cr-head {
        margin: 2px 4px 0;
        font-family: inherit;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: rgba(244, 242, 250, 0.56);
    }
</style>
