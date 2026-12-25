<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import PageGroup from "../../external-modules/bots/components/page/PageGroup.svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { editSharedFact, forgetSharedFact, loadSharedFacts, sharedFacts, type SharedFact } from "./SharedFacts";
    import { IconSparkles, IconUsers } from "@wa-icons";
    import "./BrickGroups.css";

    /**
     * "All your Bricks know" on a Brick's page (universe-ux #135): what the person saved for every one of their Bricks, each with
     * Edit and Forget. The same list on every Brick's page. Only the person sees it.
     */
    export let open = false;
    export let onToggle: (id: string) => void;

    /** The most one fact holds (Orbit's limit). */
    const FACT_MAX = 200;

    let editing: string | undefined;
    let draft = "";
    let busy = false;

    $: brief =
        $sharedFacts.state === "ready"
            ? $sharedFacts.facts.length > 0
                ? $LL.chat.brick.shared.brief({ count: $sharedFacts.facts.length })
                : $LL.chat.brick.shared.briefNone()
            : "";

    onMount(() => {
        loadSharedFacts().catch((error) => console.error(error));
    });

    function edit(fact: SharedFact) {
        editing = fact.id;
        draft = fact.text;
    }

    function save() {
        const id = editing;
        const text = draft.trim();
        if (!id || !text || busy) return;
        busy = true;
        editSharedFact(id, text)
            .then((refused) => {
                const words = $LL.chat.brick.shared;
                if (!refused) editing = undefined;
                else
                    warningMessageStore.addWarningMessage(
                        refused === "secret"
                            ? words.saveSecret()
                            : refused === "known"
                            ? words.known()
                            : words.saveFailed()
                    );
            })
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
            });
    }

    function forget(fact: SharedFact) {
        if (busy) return;
        busy = true;
        forgetSharedFact(fact.id)
            .then((gone) => {
                if (!gone) warningMessageStore.addWarningMessage($LL.chat.brick.shared.forgotFailed());
            })
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
            });
    }
</script>

{#if $sharedFacts.state !== "unavailable"}
    <PageGroup id="shared-facts" icon={IconUsers} title={$LL.chat.brick.shared.title()} {brief} {open} {onToggle}>
        <div class="bkg" data-testid="sharedFacts">
            {#if $sharedFacts.state === "failed"}
                <div class="bkg-retry">
                    <p class="bkg-lead">{$LL.chat.brick.shared.loadFailed()}</p>
                    <PageButton testId="sharedFactsRetry" on:click={() => loadSharedFacts()}
                        >{$LL.chat.brick.shared.retry()}</PageButton
                    >
                </div>
            {:else if $sharedFacts.state === "ready"}
                <p class="bkg-lead">
                    {$sharedFacts.facts.length > 0 ? $LL.chat.brick.shared.lead() : $LL.chat.brick.shared.leadNone()}
                </p>
                {#each $sharedFacts.facts as fact (fact.id)}
                    {#if editing === fact.id}
                        <div class="sf-edit">
                            <textarea
                                class="bkg-field"
                                rows="2"
                                dir="auto"
                                maxlength={FACT_MAX}
                                aria-label={$LL.chat.brick.shared.editField()}
                                data-testid="sharedFactField"
                                bind:value={draft}
                            />
                            <div class="sf-row">
                                <PageButton disabled={busy} on:click={() => (editing = undefined)}
                                    >{$LL.chat.brick.shared.keep()}</PageButton
                                >
                                <PageButton go disabled={busy || !draft.trim()} testId="sharedFactSave" on:click={save}
                                    >{$LL.chat.brick.shared.saveEdit()}</PageButton
                                >
                            </div>
                        </div>
                    {:else}
                        <div class="bkg-tap" data-testid="sharedFactRow">
                            <span class="bkg-mtx"><span class="bkg-t" dir="auto">{fact.text}</span></span>
                            <PageButton disabled={busy} testId="sharedFactEdit" on:click={() => edit(fact)}
                                >{$LL.chat.brick.shared.edit()}</PageButton
                            >
                            <PageButton disabled={busy} testId="sharedFactForget" on:click={() => forget(fact)}
                                >{$LL.chat.brick.shared.forget()}</PageButton
                            >
                        </div>
                    {/if}
                {/each}
                <p class="bkg-note">
                    <IconSparkles font-size="14" /><span>{$LL.chat.brick.shared.note()}</span>
                </p>
            {/if}
        </div>
    </PageGroup>
{/if}

<style>
    .sf-edit {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 0 4px 4px;
    }
    .sf-row {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
    }
</style>
