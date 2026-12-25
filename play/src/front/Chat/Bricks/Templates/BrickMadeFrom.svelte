<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { openModal } from "svelte-modals";
    import LL from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { isOwnApp, joinNames, missingNeeds, siteOf, type MadeFromView, type UpdateField } from "./Template";
    import TemplateUpdateSheet from "./TemplateUpdateSheet.svelte";
    import { readMadeFrom } from "./Templates";
    import { IconExternalLink, IconPlugConnectedX, IconSparkles, IconTemplate } from "@wa-icons";
    import "../BrickGroups.css";
    import "./Templates.css";

    /**
     * On a Brick made from a template (game #2008, mock Part 20 picture 3): "Setup required" until its main job can work,
     * who made the template it started from, routines that came switched off, and "Template updated" as a change to
     * review. Nothing here shows on any other Brick. It never pretends to be ready: the page opens on what is missing.
     */
    export let brickId: string;
    export let name: string;
    /** Opens a group of the Brick's page (the Computer one, for a Brick that needs a computer). */
    export let onOpenGroup: (id: string) => void;
    /** Opens the Apps page looking for this app: "Connect Gmail". */
    export let onConnect: (label: string) => void;
    /** Opens "Add your own app" with this name, for an app the maker added by hand: there is nothing ready to connect. */
    export let onAddApp: (label: string) => void;
    /** Called with the parts the owner took from an update, so the page can show them (its Personality, its line, its look). */
    export let onTaken: (taken: UpdateField[]) => void = () => undefined;
    /** When this changes, the page is read again (a computer was given, a group moved): the setup it shows is never old. */
    export let refreshKey: unknown = undefined;

    let view: MadeFromView | undefined;
    let gone = false;
    onDestroy(() => (gone = true));

    $: t = $LL.chat.brick.templates;
    $: missing = view ? missingNeeds(view.setup.needs) : [];
    $: maker = view?.madeFrom.makerName ?? "";

    // Counts reads: an older answer that comes back after a newer one is not shown
    let reads = 0;
    // The newest read has come back (with a Brick made from a template or without)
    let answered = false;
    function load() {
        const mine = ++reads;
        readMadeFrom(brickId)
            .then((read) => {
                // Answered means Orbit said something: this Brick is made from a template, or it is not. A read that
                // failed says nothing, so the next change of the key reads again.
                // eslint-disable-next-line svelte/infinite-reactive-loop
                if (mine === reads && (read.ok || read.why === "gone")) answered = true;
                // Orbit did not say: the page is as it was. It said it is not made from a template (a Brick that was, and no longer is):
                // the card it had goes, so the page never keeps showing an update that is not there
                if (!gone && mine === reads) {
                    // eslint-disable-next-line svelte/infinite-reactive-loop
                    if (read.ok) view = read.value;
                    // eslint-disable-next-line svelte/infinite-reactive-loop
                    else if (read.why === "gone") view = undefined;
                }
            })
            .catch((error) => console.error(error));
    }

    onMount(load);

    let seenKey = refreshKey;
    $: if (refreshKey !== seenKey) {
        seenKey = refreshKey;
        // Only a Brick that is made from a template (or one whose first read is still on its way) has anything to read again.
        // Once per change of the key, so no loop.
        // eslint-disable-next-line svelte/infinite-reactive-loop
        if (view || !answered) load();
    }

    function openExample(link: string) {
        window.open(link, "_blank", "noopener,noreferrer");
    }

    function review() {
        const update = view?.update;
        if (!update) return;
        openModal(TemplateUpdateSheet, {
            brickId,
            name,
            makerName: maker,
            update,
            onDone: (next: MadeFromView | undefined, taken: UpdateField[] = [], noTemplate = false) => {
                if (gone) return;
                if (noTemplate) {
                    // Orbit said this Brick is not made from a template any more: nothing shows, and nothing is read again
                    reads++;
                    view = undefined;
                    answered = true;
                    return;
                }
                // What a read that is still out says is from before this: it never brings the dismissed update back. A new read
                // starts after the change, so what the page shows is what Orbit holds now
                if (next) view = next;
                load();
                if (taken.length > 0) onTaken(taken);
            },
        });
    }
</script>

{#if view}
    <div class="mf" class:warn={missing.length > 0} data-testid="brickMadeFrom">
        {#if missing.length > 0}
            <div class="bkg-tap" data-testid="brickSetupRequired">
                <span class="bkg-ico tp-warn"><IconPlugConnectedX font-size="20" /></span>
                <span class="bkg-mtx">
                    <span class="bkg-t">{t.setupRequired()}</span>
                    <span class="bkg-cn"
                        >{t.setupLine({
                            name,
                            needs: joinNames(
                                missing.map((need) => (need.kind === "computer" ? t.aComputer() : need.label)),
                                t.and()
                            ),
                        })}</span
                    >
                </span>
            </div>
            <div class="mf-acts">
                {#each missing as need (need.key)}
                    {#if need.kind === "computer"}
                        <PageButton tall go testId="brickSetupComputer" on:click={() => onOpenGroup("computer")}
                            >{t.giveComputer()}</PageButton
                        >
                    {:else if isOwnApp(need)}
                        {#if need.example}
                            <PageButton
                                tall
                                go
                                testId="brickSetupExample"
                                on:click={() => need.example && openExample(need.example)}
                                >{t.openExample({ label: need.label })}<IconExternalLink font-size="16" /></PageButton
                            >
                            <span class="bkg-cn" data-testid="brickSetupExampleSite"
                                >{maker
                                    ? t.opensSite({ site: siteOf(need.example), maker })
                                    : t.opensSiteNoMaker({ site: siteOf(need.example) })}</span
                            >
                        {/if}
                        <PageButton
                            tall
                            go={!need.example}
                            testId="brickSetupAddApp"
                            on:click={() => onAddApp(need.label)}>{t.addOwnApp()}</PageButton
                        >
                    {:else}
                        <PageButton tall go testId="brickSetupConnect" on:click={() => onConnect(need.label)}
                            >{t.connect({ label: need.label })}</PageButton
                        >
                    {/if}
                {/each}
            </div>
            <div class="mf-hr" />
        {/if}
        <div class="bkg-tap" data-testid="brickMadeFromLine">
            <span class="bkg-ico"><IconTemplate font-size="20" /></span>
            <span class="bkg-mtx">
                <span class="bkg-t"
                    >{maker
                        ? t.madeFrom({ template: view.madeFrom.templateName, maker })
                        : t.madeFromNoMaker({ template: view.madeFrom.templateName })}</span
                >
                <span class="bkg-cn"
                    >{view.madeFrom.shared
                        ? t.madeFromHint({ maker: maker || t.theMaker(), name })
                        : t.madeFromStopped({ maker: maker || t.theMaker(), name })}</span
                >
            </span>
        </div>
        {#if view.setup.routinesOff > 0}
            <div class="bkg-tap" data-testid="brickRoutinesOff">
                <span class="bkg-ico"><IconSparkles font-size="20" /></span>
                <span class="bkg-mtx">
                    <span class="bkg-t">{t.routinesCame({ count: view.setup.routinesOff })}</span>
                    <span class="bkg-cn">{t.routinesCameHint()}</span>
                </span>
            </div>
        {/if}
        {#if view.update}
            <div class="bkg-tap" data-testid="brickTemplateUpdated">
                <span class="bkg-ico"><IconSparkles font-size="20" /></span>
                <span class="bkg-mtx">
                    <span class="bkg-t">{t.updatedRow()}</span>
                    <span class="bkg-cn">{t.updatedRowHint({ count: view.update.changes.length })}</span>
                </span>
                <PageButton testId="brickTemplateReview" on:click={review}>{t.review()}</PageButton>
            </div>
        {/if}
    </div>
{/if}

<style>
    .mf {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 8px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.05);
    }
    .mf.warn {
        box-shadow: inset 0 0 0 1px rgba(251, 191, 36, 0.35);
    }
    .mf-acts {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 8px;
        margin: 0 0 6px 44px;
    }
    .mf-hr {
        height: 1px;
        margin: 4px 0;
        background: rgba(255, 255, 255, 0.1);
    }
</style>
