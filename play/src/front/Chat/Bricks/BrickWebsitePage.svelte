<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import PanelHeader from "../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import { canOpenOrbit, openOrbitPage } from "../../external-modules/admin-api/index";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import PageSwitch from "../../external-modules/bots/components/page/PageSwitch.svelte";
    import { modalVisibilityStore } from "../../Stores/ModalStore";
    import { ensureBrickChat } from "./BrickChat";
    import BrickWebsiteNumbers from "./BrickWebsiteNumbers.svelte";
    import {
        ago,
        brickWebsite,
        isLink,
        lines,
        saveProblem,
        wholeNumber,
        type WebsiteChange,
        type WebsitePayer,
        type WebsiteView,
    } from "./Website";
    import { IconTrash } from "@wa-icons";
    import "./BrickGroups.css";
    import "./BrickWebsite.css";

    /**
     * A Brick's "Website" screen (item 73): where its bubble shows, the line to paste, what it may use for visitors, what
     * visitors see, who pays for their answers, and the limits. Owners can change the starting limit for one visitor.
     * They must choose who pays and enter the total before visitors can get answers.
     */
    export let botId: string;
    export let name: string;
    export let onBack: () => void;

    const website = brickWebsite(botId);
    const { data } = website;

    type Editor =
        | ""
        | "instructions"
        | "material"
        | "company"
        | "hello"
        | "questions"
        | "link"
        | "privacy"
        | "total"
        | "files";
    let editing: Editor = "";
    // A new payer and any missing limits go to Orbit in one change.
    let pendingPay: WebsiteChange | null = null;
    let visitorReplies: string | undefined;
    let visitorSeconds: string | undefined;
    // The key shown as picked: the one waiting to be saved, else the saved one
    $: pickedKey = pendingPay ? pendingPay.keyId : view?.payer === "own-key" ? view.keyId : null;
    let text = "";
    let second = "";
    let notes: string[] = [];
    let newSite = "";
    let busy = false;
    // Saves under way: the screen stays held until the last of them is answered
    let saving = 0;
    let problem = "";
    let copied = false;
    let asking = false;
    let checking = new Set<string>();
    // "Your own key" tapped with several keys or none: its part is shown before anything is saved
    let ownKeyPicked = false;
    // A change Orbit refused is drawn back as Orbit has it
    let redraw = 0;
    let now = Date.now();
    // The chat a visitor's request is told in: asked for again after a change until it is there
    let chat: "none" | "making" | "made" = "none";
    let payerPart: HTMLElement | undefined;

    $: view = $data.view;
    // Match Orbit on first setup. A missing limit on an existing site still needs the owner's input.
    $: startingReplies = view?.perVisitorReplies ?? (view?.saved === false ? 20 : null);
    $: startingSeconds = view?.perVisitorSeconds ?? (view?.saved === false ? 240 : null);
    $: selected = pendingPay?.payer ?? (ownKeyPicked ? "own-key" : view?.payer ?? null);
    $: out = !!view && view.allowance.out && view.payer === "universe-ai";
    // A visitor who asks for a person is told to the owner in their chat with the Brick: it has to exist before then
    $: if (view && view.sites.length > 0) makeChat();

    function makeChat() {
        if (chat !== "none") return;
        chat = "making";
        ensureBrickChat(botId)
            .then((made) => (chat = made ? "made" : "none"))
            .catch((error) => {
                chat = "none";
                console.error(error);
            });
    }

    async function save(change: WebsiteChange): Promise<WebsiteView | undefined> {
        saving += 1;
        busy = true;
        problem = "";
        try {
            const answer = await website.save(change);
            now = Date.now();
            return answer;
        } catch (error) {
            console.warn("Could not save a Brick's website", error);
            problem = saveProblem(error, $LL);
            redraw += 1;
            return undefined;
        } finally {
            saving -= 1;
            busy = saving > 0;
        }
    }

    function edit(which: Editor, value = "", other = "") {
        if (pendingPay) dropPick();
        editing = which;
        problem = "";
        text = value;
        second = other;
        notes = which === "material" && view ? [...view.notes] : [];
    }

    function closeOnSave(change: WebsiteChange) {
        // Only the editor that was saved closes: another may have been opened while Orbit answered
        const saving = editing;
        save(change)
            .then((saved) => {
                if (saved && editing === saving) editing = "";
            })
            .catch((error) => console.error(error));
    }

    function saveEditor() {
        let change: WebsiteChange;
        switch (editing) {
            case "instructions":
                change = { instructions: text };
                break;
            case "material":
                change = { pages: lines(text), notes: notes.map((note) => note.trim()).filter(Boolean) };
                break;
            case "company":
                change = { companyName: text.trim() };
                break;
            case "hello":
                change = { hello: text.trim() };
                break;
            case "questions":
                change = { questions: lines(text).slice(0, 10) };
                break;
            case "link":
                if (!isLink(second)) {
                    problem = $LL.chat.brick.website.badLink();
                    return;
                }
                change = { linkLabel: text.trim(), linkUrl: second.trim() };
                break;
            case "privacy":
                if (!isLink(text)) {
                    problem = $LL.chat.brick.website.badLink();
                    return;
                }
                change = { privacyUrl: text.trim() };
                break;
            default:
                return;
        }
        closeOnSave(change);
    }

    function dropPick() {
        pendingPay = null;
        visitorReplies = undefined;
        visitorSeconds = undefined;
        ownKeyPicked = false;
        editing = "";
        redraw += 1;
    }

    function cancelNumbers() {
        if (pendingPay) dropPick();
        else edit("");
    }

    async function saveNumbers(change: WebsiteChange) {
        const saving = editing;
        const pick = pendingPay;
        if (!(await save(change))) return;
        if (editing === saving) editing = "";
        if (!pick || pendingPay !== pick) return;
        pendingPay = null;
        visitorReplies = undefined;
        visitorSeconds = undefined;
        ownKeyPicked = false;
    }

    function visitorLimit() {
        const perVisitorReplies = wholeNumber(visitorReplies ?? startingReplies ?? "", 1_000_000);
        const perVisitorSeconds = wholeNumber(visitorSeconds ?? startingSeconds ?? "", 31 * 24 * 3600);
        if (perVisitorReplies === null || perVisitorSeconds === null) return null;
        if (perVisitorReplies === view?.perVisitorReplies && perVisitorSeconds === view?.perVisitorSeconds) return {};
        return { perVisitorReplies, perVisitorSeconds };
    }

    async function saveVisitorLimit() {
        // While choosing who pays the Save button handles all four fields together.
        if (!view || pendingPay) return;
        if (visitorReplies === undefined && startingReplies === null) return;
        if (visitorSeconds === undefined && startingSeconds === null) return;
        const replies = visitorReplies;
        const seconds = visitorSeconds;
        const limits = visitorLimit();
        if (!limits) {
            problem = $LL.chat.brick.website.badNumber();
        } else if (limits.perVisitorReplies !== undefined) {
            await save(limits);
        }
        if (visitorReplies !== replies || visitorSeconds !== seconds) return;
        visitorReplies = undefined;
        visitorSeconds = undefined;
    }

    function saveTotal(typedReplies: string, typedHours: string) {
        const replies = wholeNumber(typedReplies, 1_000_000_000);
        const hours = wholeNumber(typedHours, 366 * 24);
        if (replies === null || hours === null) {
            problem = $LL.chat.brick.website.badNumber();
            return;
        }
        const limits = pendingPay ? visitorLimit() : {};
        if (!limits) {
            problem = $LL.chat.brick.website.badNumber();
            return;
        }
        saveNumbers({ ...pendingPay, ...limits, totalReplies: replies, totalHours: hours }).catch((error) =>
            console.error(error)
        );
    }

    function saveFileSpace(typedVisitor: string, typedTotal: string) {
        const fileMbPerVisitor = wholeNumber(typedVisitor, 1_000_000);
        const fileMbTotal = wholeNumber(typedTotal, 1_000_000);
        if (fileMbPerVisitor === null || fileMbTotal === null) {
            problem = $LL.chat.brick.website.badNumber();
            return;
        }
        // Only the first time turns them on: changing the space of files that are on never touches the switch
        const turnOn = view?.filesOn ? {} : { filesOn: true };
        saveNumbers({ ...turnOn, fileMbPerVisitor, fileMbTotal }).catch((error) => console.error(error));
    }

    function switchFiles(filesOn: boolean) {
        if (filesOn && (!view?.fileMbPerVisitor || !view.fileMbTotal)) {
            // Asked first how much space they may take: the switch goes on with that
            edit("files");
            redraw += 1;
            return;
        }
        // Switched off: a space left open would be saved as if files were still wanted
        if (!filesOn && editing === "files") edit("");
        save({ filesOn }).catch((error) => console.error(error));
    }

    /** Previously saved limits stay in effect when changing the payer. */
    async function savePayer(change: WebsiteChange) {
        if (view && (!view.perVisitorReplies || !view.perVisitorSeconds || !view.totalReplies || !view.totalHours)) {
            edit("total");
            pendingPay = change;
            return;
        }
        // Saved or refused, what is drawn from here is what Orbit has
        await save(change);
        ownKeyPicked = false;
    }

    async function check(site: string) {
        if (checking.has(site)) return;
        checking = new Set([...checking, site]);
        problem = "";
        try {
            await website.check(site);
        } catch (error) {
            console.warn("Could not check a site for the bubble", error);
            problem = $LL.chat.brick.website.checkFailed();
        } finally {
            now = Date.now();
            checking = new Set([...checking].filter((one) => one !== site));
        }
    }

    function addSite() {
        const typed = newSite.trim();
        if (!typed || !view || busy) return;
        const before = view.sites.map((one) => one.site);
        save({ sites: [...before, typed] })
            .then((answer) => {
                if (!answer) return;
                // What was typed while this was being saved stays in the field
                if (newSite.trim() === typed) newSite = "";
                // Looked at once as it is added: a site that already has the line says so at once
                for (const added of answer.sites.filter((one) => !before.includes(one.site))) {
                    check(added.site).catch((error) => console.error(error));
                }
            })
            .catch((error) => console.error(error));
    }

    function removeSite(site: string) {
        if (!view) return;
        save({ sites: view.sites.map((one) => one.site).filter((one) => one !== site) }).catch((error) =>
            console.error(error)
        );
    }

    async function copy(snippet: string) {
        try {
            await navigator.clipboard.writeText(snippet);
            copied = true;
        } catch (error) {
            console.warn("Could not copy the website line", error);
        }
    }

    async function pay(payer: WebsitePayer) {
        if (!view) return;
        if (payer === "universe-ai") {
            if (pendingPay) dropPick();
            ownKeyPicked = false;
            await savePayer({ payer });
            return;
        }
        // One key: choosing "Your own key" is choosing that key. Several or none: the person picks or connects one first
        if (pendingPay && view.keys.length !== 1) dropPick();
        ownKeyPicked = true;
        if (view.keys.length === 1) await payWith(view.keys[0].id);
    }

    async function payWith(keyId: string) {
        await savePayer({ payer: "own-key", keyId });
    }

    function useMyKey() {
        ownKeyPicked = true;
        payerPart?.scrollIntoView({ block: "start", behavior: "smooth" });
        if (view?.keys.length === 1) payWith(view.keys[0].id).catch((error) => console.error(error));
    }

    function askForMore() {
        if (asking) return;
        asking = true;
        problem = "";
        website
            .askForMore($locale.startsWith("ar") ? "ar" : "en")
            .catch((error: unknown) => {
                console.warn("Could not ask for more replies", error);
                problem = $LL.chat.brick.website.askFailed();
            })
            .finally(() => (asking = false));
    }

    function setMonths(value: string) {
        const number = wholeNumber(value, 120);
        if (number === null) {
            problem = $LL.chat.brick.website.badNumber();
            redraw += 1;
            return;
        }
        if (view?.keepMonths === number) return;
        save({ keepMonths: number }).catch((error) => console.error(error));
    }

    // A key connected in Orbit is here when the person comes back to this screen
    let connecting = false;
    let orbitOpen = false;
    function connectKey() {
        connecting = true;
        openOrbitPage("/admin/you/ai-keys");
    }
    function readAgain() {
        // Coming back to the window with Orbit still open is not the end of it
        if (!connecting || orbitOpen) return;
        connecting = false;
        website.load().catch((error) => console.error(error));
    }
    const unsubscribeOrbit = modalVisibilityStore.subscribe((visible) => {
        const closed = orbitOpen && !visible;
        orbitOpen = visible;
        if (closed) readAgain();
    });
    onDestroy(unsubscribeOrbit);

    onMount(() => {
        website.load().catch((error) => console.error(error));
    });
</script>

<svelte:window on:focus={readAgain} />

<div class="dp bw flex h-full min-h-0 flex-col" data-testid="brickWebsitePage">
    <PanelHeader title={$LL.chat.brick.website.title()} {onBack} backLabel={name} canHide={false} />
    <div class="bw-body">
        {#if !view}
            {#if $data.state === "failed"}
                <div class="bkg-retry">
                    <p class="bkg-lead" data-testid="websiteFailed">{$LL.chat.brick.website.loadFailed()}</p>
                    <PageButton testId="websiteRetry" on:click={() => website.load()}
                        >{$LL.chat.brick.website.retry()}</PageButton
                    >
                </div>
            {:else if $data.state === "hidden"}
                <p class="bkg-lead" data-testid="websiteUnavailable">{$LL.chat.brick.website.unavailable()}</p>
            {:else}
                <p class="bkg-lead" data-testid="websiteLoading">{$LL.chat.brick.loading()}</p>
            {/if}
        {:else}
            <!-- The owner's replies are used up (mock: allowance used up): only they see this -->
            {#if out}
                <section class="bw-out" data-testid="websiteOut">
                    {#if view.allowance.asked}
                        <b>{$LL.chat.brick.website.askedTitle()}</b>
                        <p>{$LL.chat.brick.website.askedBody()}</p>
                    {:else}
                        <b>{$LL.chat.brick.website.outTitle()}</b>
                        <p>{$LL.chat.brick.website.outBody({ name })}</p>
                        <button
                            type="button"
                            class="bw-wide go"
                            data-testid="websiteAskMore"
                            disabled={asking}
                            on:click={askForMore}>{$LL.chat.brick.website.askMore()}</button
                        >
                    {/if}
                    <button type="button" class="bw-wide" data-testid="websiteUseKey" on:click={useMyKey}
                        >{$LL.chat.brick.website.useKey()}</button
                    >
                    <small
                        >{view.allowance.asked
                            ? $LL.chat.brick.website.onlyYou()
                            : $LL.chat.brick.website.onlyYouVisitors({ name })}</small
                    >
                </section>
                {#if view.allowance.asked}
                    <p class="bw-lead">{$LL.chat.brick.website.askedAfter({ name })}</p>
                {/if}
            {:else}
                <p class="bw-lead">{$LL.chat.brick.website.lead({ name })}</p>
            {/if}
            {#if view.problem === "off"}
                <p class="bw-warn" data-testid="websiteOff">{$LL.chat.brick.website.offNote({ name })}</p>
            {:else if view.problem === "no-key"}
                <p class="bw-warn" data-testid="websiteNoKey">{$LL.chat.brick.website.keyGone()}</p>
            {/if}
            {#if problem && editing !== "total"}
                <p class="bw-bad" role="alert" data-testid="websiteProblem">{problem}</p>
            {/if}

            <h3 class="bw-sec">{$LL.chat.brick.website.sites()}</h3>
            {#each view.sites as site (site.site)}
                <div class="bw-site" data-testid="websiteSite">
                    <span class="bw-site-words">
                        <span class="bw-host" dir="ltr">{site.host}</span>
                        <button
                            type="button"
                            class="bw-state"
                            class:found={site.check?.found}
                            data-testid="websiteCheck"
                            disabled={checking.has(site.site)}
                            on:click={() => check(site.site)}
                        >
                            {#if checking.has(site.site)}
                                {$LL.chat.brick.website.checking()}
                            {:else if site.check?.found}
                                {$LL.chat.brick.website.siteFound({ when: ago(site.check.at, now, $locale) })}
                            {:else if site.check}
                                {$LL.chat.brick.website.siteNotFound()}
                            {:else}
                                {$LL.chat.brick.website.siteNotChecked()}
                            {/if}
                        </button>
                    </span>
                    <button
                        type="button"
                        class="bw-icon"
                        data-testid="websiteRemoveSite"
                        aria-label={$LL.chat.brick.website.removeSite({ site: site.host })}
                        title={$LL.chat.brick.website.removeSite({ site: site.host })}
                        disabled={busy}
                        on:click={() => removeSite(site.site)}><IconTrash font-size="16" /></button
                    >
                </div>
            {/each}
            <form class="bw-add" on:submit|preventDefault={addSite}>
                <input
                    class="bw-input"
                    dir="ltr"
                    data-testid="websiteNewSite"
                    aria-label={$LL.chat.brick.website.addSite()}
                    placeholder={$LL.chat.brick.website.sitePlaceholder()}
                    maxlength="300"
                    bind:value={newSite}
                />
                <button type="submit" class="bw-small" data-testid="websiteAddSite" disabled={busy || !newSite.trim()}
                    >{$LL.chat.brick.website.addSite()}</button
                >
            </form>

            <h3 class="bw-sec">{$LL.chat.brick.website.paste()}</h3>
            {#if view.snippet && view.sites.length > 0}
                <pre class="bw-code" dir="ltr" data-testid="websiteSnippet">{view.snippet}</pre>
                <button
                    type="button"
                    class="bw-small"
                    data-testid="websiteCopy"
                    on:click={() => copy(view.snippet ?? "")}
                    >{copied ? $LL.chat.brick.website.copied() : $LL.chat.brick.website.copy()}</button
                >
            {:else}
                <p class="bw-lead">{$LL.chat.brick.website.pasteNone()}</p>
            {/if}

            <h3 class="bw-sec">{$LL.chat.brick.website.mayUse({ name })}</h3>
            <div class="bw-row">
                <span class="bw-k">{$LL.chat.brick.website.instructions()}</span>
                <button
                    type="button"
                    class="bw-v bw-link"
                    data-testid="websiteEditInstructions"
                    on:click={() => edit("instructions", view?.instructions)}>{$LL.chat.brick.website.edit()}</button
                >
            </div>
            {#if editing === "instructions"}
                <form class="bw-editor" on:submit|preventDefault={saveEditor}>
                    <p class="bw-hint">{$LL.chat.brick.website.instructionsHint({ name })}</p>
                    <textarea
                        class="bw-input"
                        rows="6"
                        dir="auto"
                        data-testid="websiteInstructions"
                        aria-label={$LL.chat.brick.website.instructions()}
                        maxlength="100000"
                        bind:value={text}
                        readonly={busy}
                    />
                    <div class="bw-acts">
                        <button type="submit" class="bw-small go" data-testid="websiteSave" disabled={busy}
                            >{$LL.chat.brick.website.save()}</button
                        >
                        <button type="button" class="bw-small" on:click={() => edit("")}
                            >{$LL.chat.brick.website.cancel()}</button
                        >
                    </div>
                </form>
            {/if}
            <button
                type="button"
                class="bw-row bw-tap"
                data-testid="websiteEditMaterial"
                on:click={() => edit("material", view?.pages.map((page) => page.url).join("\n"))}
            >
                <span class="bw-k">{$LL.chat.brick.website.material()}</span>
                <span class="bw-v"
                    >{$LL.chat.brick.website.pagesCount({ count: view.pages.filter((page) => !page.failed).length })} · {$LL.chat.brick.website.notesCount(
                        { count: view.notes.length }
                    )}</span
                >
            </button>
            {#each view.pages.filter((page) => page.failed) as page (page.url)}
                <p class="bw-warn" data-testid="websitePageFailed">
                    {$LL.chat.brick.website.pageFailed()} <bdi dir="ltr">{page.url}</bdi>
                </p>
            {/each}
            {#if editing === "material"}
                <form class="bw-editor" on:submit|preventDefault={saveEditor}>
                    <label class="bw-label" for="bw-pages">{$LL.chat.brick.website.pagesLabel()}</label>
                    <textarea
                        id="bw-pages"
                        class="bw-input"
                        rows="4"
                        dir="ltr"
                        data-testid="websitePages"
                        bind:value={text}
                        readonly={busy}
                    />
                    {#each notes as _, index (index)}
                        <label class="bw-label" for="bw-note-{index}"
                            >{$LL.chat.brick.website.note({ number: index + 1 })}</label
                        >
                        <textarea
                            id="bw-note-{index}"
                            class="bw-input"
                            rows="3"
                            dir="auto"
                            maxlength="20000"
                            data-testid="websiteNote"
                            bind:value={notes[index]}
                            readonly={busy}
                        />
                        <button
                            type="button"
                            class="bw-small"
                            data-testid="websiteRemoveNote"
                            disabled={busy}
                            on:click={() => (notes = notes.filter((_one, at) => at !== index))}
                            >{$LL.chat.brick.website.removeNote()}</button
                        >
                    {/each}
                    <button
                        type="button"
                        class="bw-small"
                        data-testid="websiteAddNote"
                        disabled={busy || notes.length >= 200}
                        on:click={() => (notes = [...notes, ""])}>{$LL.chat.brick.website.addNote()}</button
                    >
                    <div class="bw-acts">
                        <button type="submit" class="bw-small go" data-testid="websiteSave" disabled={busy}
                            >{busy ? $LL.chat.brick.website.reading() : $LL.chat.brick.website.save()}</button
                        >
                        <button type="button" class="bw-small" on:click={() => edit("")}
                            >{$LL.chat.brick.website.cancel()}</button
                        >
                    </div>
                </form>
            {/if}
            <label class="bw-row" for="website-files-{botId}">
                <span class="bw-k"
                    >{$LL.chat.brick.website.files()}<small>{$LL.chat.brick.website.filesSmall()}</small></span
                >
                <span class="bw-v">{view.filesOn ? $LL.chat.brick.website.on() : $LL.chat.brick.website.off()}</span>
                {#key redraw}
                    <PageSwitch
                        checked={view.filesOn}
                        label={$LL.chat.brick.website.files()}
                        disabled={busy}
                        testId="websiteFiles"
                        id="website-files-{botId}"
                        onChange={switchFiles}
                    />
                {/key}
            </label>
            {#if view.filesOn}
                <button
                    type="button"
                    class="bw-row bw-tap"
                    data-testid="websiteEditFileSpace"
                    on:click={() => edit("files")}
                >
                    <span class="bw-k">{$LL.chat.brick.website.fileSpace()}</span>
                    <span class="bw-v"
                        >{view.fileMbPerVisitor !== null && view.fileMbTotal !== null
                            ? $LL.chat.brick.website.fileSpaceIs({
                                  visitor: view.fileMbPerVisitor,
                                  total: view.fileMbTotal,
                              })
                            : $LL.chat.brick.website.none()}</span
                    >
                </button>
            {/if}
            {#if editing === "files"}
                <BrickWebsiteNumbers
                    hint={$LL.chat.brick.website.fileSpaceHint()}
                    first={{
                        label: $LL.chat.brick.website.mbPerVisitor(),
                        unit: $LL.chat.brick.website.mbPerVisitor(),
                        testId: "websiteFileMbPerVisitor",
                        value: view.fileMbPerVisitor,
                    }}
                    second={{
                        label: $LL.chat.brick.website.mbTotal(),
                        unit: $LL.chat.brick.website.mbTotal(),
                        testId: "websiteFileMbTotal",
                        value: view.fileMbTotal,
                    }}
                    {busy}
                    onSave={saveFileSpace}
                    onCancel={cancelNumbers}
                />
            {/if}
            <div class="bw-row">
                <span class="bw-k">{$LL.chat.brick.website.person()}</span>
                <span class="bw-v">{$LL.chat.brick.website.personGoes()}</span>
            </div>

            <h3 class="bw-sec">{$LL.chat.brick.website.visitorsSee()}</h3>
            <button
                type="button"
                class="bw-row bw-tap"
                data-testid="websiteEditCompany"
                on:click={() => edit("company", view?.companyName)}
            >
                <span class="bw-k">{$LL.chat.brick.website.company()}</span>
                <span class="bw-v" dir="auto">{view.companyName || view.defaultCompanyName}</span>
            </button>
            {#if editing === "company"}
                <form class="bw-editor" on:submit|preventDefault={saveEditor}>
                    <input
                        class="bw-input"
                        dir="auto"
                        maxlength="100"
                        aria-label={$LL.chat.brick.website.company()}
                        placeholder={view.defaultCompanyName}
                        data-testid="websiteCompany"
                        bind:value={text}
                        readonly={busy}
                    />
                    <div class="bw-acts">
                        <button type="submit" class="bw-small go" data-testid="websiteSave" disabled={busy}
                            >{$LL.chat.brick.website.save()}</button
                        >
                        <button type="button" class="bw-small" on:click={() => edit("")}
                            >{$LL.chat.brick.website.cancel()}</button
                        >
                    </div>
                </form>
            {/if}
            <button
                type="button"
                class="bw-row bw-tap"
                data-testid="websiteEditHello"
                on:click={() => edit("hello", view?.hello)}
            >
                <span class="bw-k">{$LL.chat.brick.website.hello()}</span>
                <span class="bw-v bw-cut" dir="auto">{view.hello || $LL.chat.brick.website.standard()}</span>
            </button>
            {#if editing === "hello"}
                <form class="bw-editor" on:submit|preventDefault={saveEditor}>
                    <textarea
                        class="bw-input"
                        rows="3"
                        dir="auto"
                        maxlength="300"
                        aria-label={$LL.chat.brick.website.hello()}
                        data-testid="websiteHello"
                        bind:value={text}
                        readonly={busy}
                    />
                    <div class="bw-acts">
                        <button type="submit" class="bw-small go" data-testid="websiteSave" disabled={busy}
                            >{$LL.chat.brick.website.save()}</button
                        >
                        <button type="button" class="bw-small" on:click={() => edit("")}
                            >{$LL.chat.brick.website.cancel()}</button
                        >
                    </div>
                </form>
            {/if}
            <button
                type="button"
                class="bw-row bw-tap"
                data-testid="websiteEditQuestions"
                on:click={() => edit("questions", view?.questions.join("\n"))}
            >
                <span class="bw-k">{$LL.chat.brick.website.questions()}</span>
                <span class="bw-v"
                    >{view.questions.length
                        ? $LL.chat.brick.website.questionsCount({ count: view.questions.length })
                        : $LL.chat.brick.website.none()}</span
                >
            </button>
            {#if editing === "questions"}
                <form class="bw-editor" on:submit|preventDefault={saveEditor}>
                    <label class="bw-label" for="bw-questions">{$LL.chat.brick.website.questionsLabel()}</label>
                    <textarea
                        id="bw-questions"
                        class="bw-input"
                        rows="5"
                        dir="auto"
                        data-testid="websiteQuestions"
                        bind:value={text}
                        readonly={busy}
                    />
                    <div class="bw-acts">
                        <button type="submit" class="bw-small go" data-testid="websiteSave" disabled={busy}
                            >{$LL.chat.brick.website.save()}</button
                        >
                        <button type="button" class="bw-small" on:click={() => edit("")}
                            >{$LL.chat.brick.website.cancel()}</button
                        >
                    </div>
                </form>
            {/if}
            <button
                type="button"
                class="bw-row bw-tap"
                data-testid="websiteEditLink"
                on:click={() => edit("link", view?.linkLabel, view?.linkUrl)}
            >
                <span class="bw-k">{$LL.chat.brick.website.linkButton()}</span>
                <span class="bw-v bw-cut" dir="auto">{view.linkLabel || $LL.chat.brick.website.none()}</span>
            </button>
            {#if editing === "link"}
                <form class="bw-editor" on:submit|preventDefault={saveEditor}>
                    <label class="bw-label" for="bw-link-label">{$LL.chat.brick.website.linkLabel()}</label>
                    <input
                        id="bw-link-label"
                        class="bw-input"
                        dir="auto"
                        maxlength="60"
                        data-testid="websiteLinkLabel"
                        bind:value={text}
                        readonly={busy}
                    />
                    <label class="bw-label" for="bw-link-url">{$LL.chat.brick.website.linkUrl()}</label>
                    <input
                        id="bw-link-url"
                        class="bw-input"
                        dir="ltr"
                        maxlength="500"
                        placeholder="https://"
                        data-testid="websiteLinkUrl"
                        bind:value={second}
                        readonly={busy}
                    />
                    <div class="bw-acts">
                        <button type="submit" class="bw-small go" data-testid="websiteSave" disabled={busy}
                            >{$LL.chat.brick.website.save()}</button
                        >
                        <button type="button" class="bw-small" on:click={() => edit("")}
                            >{$LL.chat.brick.website.cancel()}</button
                        >
                    </div>
                </form>
            {/if}
            <button
                type="button"
                class="bw-row bw-tap"
                data-testid="websiteEditPrivacy"
                on:click={() => edit("privacy", view?.privacyUrl)}
            >
                <span class="bw-k">{$LL.chat.brick.website.privacy()}</span>
                <span class="bw-v bw-cut" dir="ltr">{view.privacyUrl || $LL.chat.brick.website.none()}</span>
            </button>
            {#if editing === "privacy"}
                <form class="bw-editor" on:submit|preventDefault={saveEditor}>
                    <input
                        class="bw-input"
                        dir="ltr"
                        maxlength="500"
                        placeholder="https://"
                        aria-label={$LL.chat.brick.website.privacy()}
                        data-testid="websitePrivacy"
                        bind:value={text}
                        readonly={busy}
                    />
                    <div class="bw-acts">
                        <button type="submit" class="bw-small go" data-testid="websiteSave" disabled={busy}
                            >{$LL.chat.brick.website.save()}</button
                        >
                        <button type="button" class="bw-small" on:click={() => edit("")}
                            >{$LL.chat.brick.website.cancel()}</button
                        >
                    </div>
                </form>
            {/if}

            <h3 class="bw-sec" bind:this={payerPart}>{$LL.chat.brick.website.who()}</h3>
            {#key redraw}
                <div class="bw-radios" role="radiogroup" aria-label={$LL.chat.brick.website.who()}>
                    <label class="bw-radio" class:on={selected === "universe-ai"}>
                        <input
                            type="radio"
                            name="website-payer-{botId}"
                            data-testid="websitePayUniverse"
                            checked={selected === "universe-ai"}
                            disabled={busy}
                            on:change={() => pay("universe-ai")}
                        />
                        <span
                            >{$LL.chat.brick.website.universe()}
                            {#if out}
                                <small class="out">{$LL.chat.brick.website.usedUp()}</small>
                            {:else}
                                <small>{$LL.chat.brick.website.universeSmall()}</small>
                            {/if}
                        </span>
                    </label>
                    <label class="bw-radio" class:on={selected === "own-key"}>
                        <input
                            type="radio"
                            name="website-payer-{botId}"
                            data-testid="websitePayKey"
                            checked={selected === "own-key"}
                            disabled={busy}
                            on:change={() => pay("own-key")}
                        />
                        <span
                            >{$LL.chat.brick.website.ownKey()}<small>{$LL.chat.brick.website.ownKeySmall()}</small
                            ></span
                        >
                    </label>
                </div>
            {/key}
            {#if selected === "own-key"}
                {#if view.keys.length === 0}
                    <div class="bw-site" data-testid="websiteNoKeys">{$LL.chat.brick.website.noKey()}</div>
                    {#if canOpenOrbit()}
                        <button type="button" class="bw-wide go" data-testid="websiteConnectKey" on:click={connectKey}
                            >{$LL.chat.brick.website.connectKey()}</button
                        >
                    {/if}
                {:else}
                    {#key redraw}
                        <div class="bw-radios" role="radiogroup" aria-label={$LL.chat.brick.website.whichKey()}>
                            {#each view.keys as key (key.id)}
                                <label class="bw-radio" class:on={pickedKey === key.id}>
                                    <input
                                        type="radio"
                                        name="website-key-{botId}"
                                        data-testid="websiteKey"
                                        checked={pickedKey === key.id}
                                        disabled={busy}
                                        on:change={() => payWith(key.id)}
                                    />
                                    <span dir="auto"
                                        >{key.name}
                                        {#if key.down}
                                            <small class="out">{$LL.chat.brick.website.keyDown()}</small>
                                        {:else if key.model}
                                            <small dir="ltr">{key.model}</small>
                                        {/if}
                                    </span>
                                </label>
                            {/each}
                        </div>
                    {/key}
                {/if}
                <p class="bw-lead">
                    {out
                        ? $LL.chat.brick.website.keyAnswersAgain({ name })
                        : $LL.chat.brick.website.keyAnswers({ name })}
                </p>
            {:else}
                <p class="bw-lead">
                    {selected === null ? $LL.chat.brick.website.whoNone() : $LL.chat.brick.website.whoSwitch()}
                </p>
            {/if}

            {#if !pendingPay && view.problem === "no-total"}
                <p class="bw-warn" data-testid="websiteNoTotal">{$LL.chat.brick.website.totalNeeded()}</p>
            {/if}

            <h3 class="bw-sec">{$LL.chat.brick.website.limits()}</h3>
            {#key redraw}
                <div class="bw-row">
                    <span class="bw-k">{$LL.chat.brick.website.perVisitor()}</span>
                    <span class="bw-v">
                        <input
                            class="bw-num"
                            type="number"
                            min="1"
                            max="1000000"
                            data-testid="websitePerVisitorReplies"
                            aria-label={$LL.chat.brick.website.perVisitor()}
                            value={visitorReplies ?? startingReplies ?? ""}
                            on:input={(e) => (visitorReplies = e.currentTarget.value)}
                            readonly={busy}
                            on:change={saveVisitorLimit}
                        />
                        {$LL.chat.brick.website.messagesIn()}
                        <input
                            class="bw-num"
                            type="number"
                            min="1"
                            max="2678400"
                            data-testid="websitePerVisitorSeconds"
                            aria-label={$LL.chat.brick.website.seconds()}
                            value={visitorSeconds ?? startingSeconds ?? ""}
                            on:input={(e) => (visitorSeconds = e.currentTarget.value)}
                            readonly={busy}
                            on:change={saveVisitorLimit}
                        />
                        {$LL.chat.brick.website.seconds()}
                    </span>
                </div>
                <div class="bw-row">
                    <span class="bw-k">{$LL.chat.brick.website.total()}</span>
                    <span class="bw-v" data-testid="websiteTotal">
                        {view.totalReplies !== null && view.totalHours !== null
                            ? $LL.chat.brick.website.totalIs({ replies: view.totalReplies, hours: view.totalHours })
                            : $LL.chat.brick.website.totalNone()}
                    </span>
                    {#if editing !== "total"}
                        <button type="button" class="bw-small" data-testid="websiteEditTotal" on:click={() => edit("total")}
                            >{view.totalReplies === null
                                ? $LL.chat.brick.website.totalSet()
                                : $LL.chat.brick.website.edit()}</button
                        >
                    {/if}
                </div>
            {/key}
            <!-- Outside the redraw: what was typed stays when Orbit turns the save down -->
            {#if editing === "total"}
                {#if problem}
                    <p class="bw-bad" role="alert" data-testid="websiteProblem">{problem}</p>
                {/if}
                <BrickWebsiteNumbers
                    hint={selected === "own-key"
                        ? $LL.chat.brick.website.totalHintOwnKey()
                        : $LL.chat.brick.website.totalHint()}
                    first={{
                        label: $LL.chat.brick.website.total(),
                        unit: $LL.chat.brick.website.repliesIn(),
                        testId: "websiteTotalReplies",
                        value: view.totalReplies,
                    }}
                    second={{
                        label: $LL.chat.brick.website.hours(),
                        unit: $LL.chat.brick.website.hours(),
                        testId: "websiteTotalHours",
                        value: view.totalHours,
                    }}
                    {busy}
                    onSave={saveTotal}
                    onCancel={cancelNumbers}
                />
            {/if}
            {#key redraw}
                <div class="bw-row">
                    <span class="bw-k">{$LL.chat.brick.website.keep()}</span>
                    <span class="bw-v">
                        <input
                            class="bw-num"
                            type="number"
                            min="1"
                            max="120"
                            data-testid="websiteKeepMonths"
                            aria-label={$LL.chat.brick.website.keep()}
                            value={view.keepMonths}
                            readonly={busy}
                            on:change={(e) => setMonths(e.currentTarget.value)}
                        />
                        {$LL.chat.brick.website.months()}
                    </span>
                </div>
            {/key}
        {/if}
    </div>
</div>
