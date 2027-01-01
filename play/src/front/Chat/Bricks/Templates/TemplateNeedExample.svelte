<script lang="ts">
    import { onDestroy } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { siteOf, type TemplateNeed } from "./Template";
    import { IconPlugConnected } from "@wa-icons";
    import "../BrickGroups.css";

    /**
     * An app the maker added by hand, under "They will need": people run or add their own, so the maker may add a page that
     * shows them how. Edited in place, like "First thing to try". `onSave` answers with what is wrong with the link, when
     * something is, and the field stays open with it.
     */
    export let brickId: string;
    export let need: TemplateNeed;
    /** What the row says when there is no example. */
    export let hint: string;
    export let onSave: (link: string) => Promise<string | undefined>;
    /** "Not needed" and "Needed": only before the first share, where the other choices are. */
    export let onToggle: (() => void) | undefined = undefined;

    let editing = false;
    let draft = "";
    let problem: string | undefined;
    let saving = false;
    let gone = false;
    onDestroy(() => (gone = true));

    $: t = $LL.chat.brick.templates;
    $: fieldId = `template-example-${brickId}-${need.key}`;

    function edit() {
        draft = need.example ?? "";
        problem = undefined;
        editing = true;
    }

    async function save() {
        if (saving) return;
        saving = true;
        const wrong = await onSave(draft.trim());
        if (gone) return;
        // eslint-disable-next-line require-atomic-updates
        saving = false;
        problem = wrong;
        if (!wrong) editing = false;
    }

    function onKey(event: KeyboardEvent) {
        // A link is one line
        if (event.key !== "Enter") return;
        event.preventDefault();
        save().catch((error) => console.error(error));
    }
</script>

{#if editing}
    <div class="bkg-tap" data-testid="templateExampleEdit">
        <span class="bkg-ico"><IconPlugConnected font-size="20" /></span>
        <span class="bkg-mtx">
            <label class="bkg-t" for={fieldId}>{t.exampleFor({ label: need.label })}</label>
            <textarea
                id={fieldId}
                class="bkg-field"
                rows="2"
                maxlength="500"
                inputmode="url"
                autocapitalize="off"
                spellcheck="false"
                bind:value={draft}
                on:keydown={onKey}
                data-testid="templateExampleField"
            />
            {#if problem}
                <span class="bkg-cn tx-bad" role="alert" data-testid="templateExampleProblem">{problem}</span>
            {/if}
            <span class="bkg-cn">{t.exampleHint()}</span>
            <span class="bkg-acts">
                <PageButton testId="templateExampleSave" disabled={saving} on:click={save}>{t.save()}</PageButton>
                <PageButton testId="templateExampleCancel" on:click={() => (editing = false)}
                    >{$LL.mapEditor.edit.bots.page.create.cancel()}</PageButton
                >
            </span>
        </span>
    </div>
{:else}
    <div class="bkg-tap" data-testid="templateRowNeed">
        <span class="bkg-ico"><IconPlugConnected font-size="20" /></span>
        <span class="bkg-mtx">
            <span class="bkg-t">{t.appOfTheirOwn({ label: need.label })}</span>
            <span class="bkg-cn"
                >{need.example && !onToggle ? t.exampleSite({ site: siteOf(need.example) }) : hint}</span
            >
            {#if need.example && onToggle}
                <span class="bkg-cn">{t.exampleSite({ site: siteOf(need.example) })}</span>
            {/if}
            <span class="bkg-acts">
                <PageButton testId="templateExampleChange" on:click={edit}
                    >{need.example ? t.changeExample() : t.addExample()}</PageButton
                >
                {#if onToggle}
                    <PageButton testId="templateToggleNeed" on:click={onToggle}
                        >{need.required ? t.notNeeded() : t.needed()}</PageButton
                    >
                {/if}
            </span>
        </span>
    </div>
{/if}

<style>
    .tx-bad {
        color: #ff8a7a;
    }
</style>
