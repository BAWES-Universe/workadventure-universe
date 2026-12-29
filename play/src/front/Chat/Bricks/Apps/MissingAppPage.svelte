<script lang="ts">
    import { onDestroy } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { parseNameAsk, searchWord } from "./Directory";
    import AppsShell from "./AppsShell.svelte";

    /**
     * "Don't see your App?": ask for it by name (Orbit counts the name), or add a custom App that has its own server for AI
     * assistants. The custom App sheet is the parent's, so it opens over whichever page the person came from.
     */
    export let onBack: () => void;
    export let onAddCustom: () => void;
    /** The name is an App that is on the list already: its page opens */
    export let onOpenApp: (key: string) => void;

    $: text = $LL.chat.brick.apps.directory;
    let name = "";
    let sending = false;
    let asked: string | undefined;
    let failed = false;

    // Gone (the person went back) while Orbit was answering: its answer opens nothing
    let gone = false;
    onDestroy(() => (gone = true));

    $: word = searchWord(name);

    async function ask() {
        if (sending || word === "") return;
        sending = true;
        failed = false;
        const sent = word;
        try {
            const answer = parseNameAsk(await botApiService.askForAppName(sent));
            if (!answer.asked) {
                if (!gone) onOpenApp(answer.key);
                return;
            }
            asked = sent;
            name = "";
        } catch (error) {
            console.warn("Could not ask for an App", error);
            failed = true;
        } finally {
            // eslint-disable-next-line require-atomic-updates
            sending = false;
        }
    }
</script>

<AppsShell title={text.dontSee()} backLabel={$LL.chat.brick.apps.backToApps()} {onBack} testId="missingAppPage">
    <div class="mp-card">
        <h3>{text.missingAskTitle()}</h3>
        <p>{text.missingAskLine()}</p>
        <form on:submit|preventDefault={() => void ask()}>
            <input
                class="mp-in"
                type="text"
                maxlength="100"
                autocomplete="off"
                bind:value={name}
                placeholder={text.missingAskPlaceholder()}
                aria-label={text.missingAskPlaceholder()}
                data-testid="missingAskInput"
            />
            <div class="mp-btns">
                <PageButton tall go disabled={sending || word === ""} testId="missingAsk" on:click={() => void ask()}
                    >{text.missingAsk()}</PageButton
                >
            </div>
        </form>
        {#if asked}<p class="mp-ok" data-testid="missingAsked">{text.askSent({ query: asked })}</p>{/if}
        {#if failed}<p class="mp-bad" data-testid="missingAskFailed">{text.askFailed()}</p>{/if}
    </div>
    <div class="mp-card">
        <h3>{text.missingCustomTitle()} <span class="mp-tag">{text.missingCustomTag()}</span></h3>
        <p>{text.missingCustomLine()}</p>
        <div class="mp-btns">
            <PageButton tall testId="missingAddCustom" on:click={onAddCustom}>{text.missingCustom()}</PageButton>
        </div>
    </div>
</AppsShell>

<style>
    .mp-card {
        margin: 6px 2px;
        padding: 12px 14px;
        border-radius: 14px;
        background: #1c1925;
    }
    h3 {
        margin: 0 0 8px;
        font-size: 14px;
        text-transform: none;
        letter-spacing: normal;
        font-weight: 700;
        line-height: 1.3;
    }
    p {
        margin: 0 0 10px;
        font-size: 13.5px;
        line-height: 1.45;
        color: rgba(244, 242, 250, 0.75);
    }
    .mp-tag {
        margin-inline-start: 6px;
        padding: 3px 8px;
        border-radius: 999px;
        background: #2a2735;
        font-size: 11.5px;
        font-weight: 400;
        color: #cfc8e6;
    }
    .mp-in {
        width: 100%;
        height: 46px;
        margin: 0;
        padding: 0 12px;
        border: 0;
        border-radius: 12px;
        background: #0a0814;
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.4);
        box-sizing: border-box;
        font: inherit;
        font-size: 14px;
        color: #f4f2fa;
    }
    .mp-in:focus-visible {
        outline: 2px solid #a78bfa;
    }
    .mp-btns {
        display: flex;
        justify-content: flex-end;
        margin-top: 12px;
    }
    .mp-ok {
        margin: 10px 0 0;
        color: #7ee2a8;
    }
    .mp-bad {
        margin: 10px 0 0;
        color: #ff8a7a;
    }
</style>
