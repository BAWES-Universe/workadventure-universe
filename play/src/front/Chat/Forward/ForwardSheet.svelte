<script lang="ts">
    import { onDestroy } from "svelte";
    import { currentFileLimits, refreshFileLimits } from "../../FileViewer/FileLimits";
    import LL from "../../../i18n/i18n-svelte";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { requestChatPerson } from "../Stores/ChatPeopleLookup";
    import { showChatDoneToast } from "../../Stores/ChatDoneToastStore";
    import { myBricksByChatId } from "../Bricks/MyBricksStore";
    import AppSheet from "../Bricks/Apps/AppSheet.svelte";
    import { fetchArtifact, type OpenedArtifact } from "../../Artifacts/ArtifactApi";
    import {
        groupSendTargets,
        mayOfferSendTo,
        receiverOf,
        sendLinkChoice,
        sendLinkWords,
    } from "../../Artifacts/sendTo";
    import { createSendRows, type SendRow } from "../../Artifacts/sendToRows";
    import SendTargetRow from "../../Artifacts/SendTargetRow.svelte";
    import type { TranslationFunctions } from "../../../i18n/i18n-types";
    import { unwrapLinks } from "../LinkPreview/ChatLinks";
    import { canForwardInto, forwardEach, wordsTooLong, type ForwardingTarget } from "./forward";
    import type { ForwardRequest } from "./forwardStore";
    import { IconLoader } from "@wa-icons";

    /**
     * Forward: the list of the person's chats fills the sheet, any of up to five can be ticked, and the bar at the foot shows what is
     * being forwarded (small, muted), a field for a note and "Send (n)". Like WhatsApp and Discord. What arrives is the person's own
     * message marked "Forwarded". A document is forwarded as a link to it, and only to a chat where that link would open.
     */
    export let request: ForwardRequest;
    export let onClose: () => void;

    const material = request.material;
    const myChatId = localUserStore.getChatId();
    const { rows: rowsStore, colourOf } = createSendRows();

    let search = "";
    let selectedIds: string[] = [];
    let note = "";
    // The note as it was when Send was first pressed: it goes unchanged to every chat, and again on every try again
    let sentNote: string | undefined;
    let sending = false;
    let destroyed = false;
    let limitHit = false;
    // `failed`: the last try did not go to every chat; only those are tried again
    let step: "pick" | "failed" = "pick";
    let failedIds: string[] = [];
    let failedLine = "";

    // A chat the person may not post in is not offered
    $: rows = $rowsStore.filter((row) => canForwardInto(row.entry.room));
    // Someone outside the world is asked of Orbit (once), for their picture and the name they go by
    $: rows.forEach((row) => requestChatPerson(row.partnerId));
    $: byId = new Map(rows.map((row) => [row.id, row]));
    $: grouped = groupSendTargets(
        rows.map((row) => ({ id: row.id, name: row.title, group: row.group, timestamp: row.entry.timestamp })),
        search
    );
    $: bricks = grouped.bricks.map((target) => byId.get(target.id)).filter((row): row is SendRow => !!row);
    $: chats = grouped.chats.map((target) => byId.get(target.id)).filter((row): row is SendRow => !!row);

    // What a document's link does is asked of Orbit once; nothing else needs it
    let opened: OpenedArtifact | undefined;
    let access: "none" | "checking" | "known" | "unavailable" = material.document ? "checking" : "none";
    if (material.document) {
        fetchArtifact(material.document.id, undefined)
            .then((answer) => {
                if (destroyed) return;
                opened = answer;
                access = "known";
            })
            .catch((error) => {
                console.warn("Could not check who can open a document to forward", error);
                if (!destroyed) access = "unavailable";
            });
    }
    onDestroy(() => {
        destroyed = true;
    });

    type RowView = { sub: string; blocked: boolean };

    /** For a document: whether its link would open in this chat, and the one line that says so. */
    function documentChoice(
        row: SendRow,
        shown: OpenedArtifact | undefined,
        bricks: typeof $myBricksByChatId,
        words: TranslationFunctions
    ): { usable: boolean; line: string } {
        if (!shown) return { usable: false, line: "" };
        const { artifact, you } = shown;
        const receiver = receiverOf(row.entry.room.type, row.entry.memberIds, myChatId, bricks);
        // A "chat only" document opens for the people in the chat it was made in, which is where it is forwarded from: for any other chat its link would open for nobody there
        // (only the person's own Brick reads it, whatever the scope)
        if (artifact.openScope === "chat" && receiver !== "myBrick") {
            return { usable: false, line: words.chat.forward.docChatOnly({ who: row.title }) };
        }
        const choice = sendLinkChoice({
            openScope: artifact.openScope,
            owner: you.owner,
            receiver,
            published: artifact.published,
            followsLatest: artifact.followsLatest,
            latest: artifact.version,
        });
        const usable =
            mayOfferSendTo({
                owner: you.owner,
                openScope: artifact.openScope,
                published: artifact.published,
                followsLatest: artifact.followsLatest,
            }) && choice.usable;
        if (usable) return { usable, line: sendLinkWords(choice.line, row.title, words.chat.sendTo) };
        return {
            usable,
            line:
                choice.line.kind === "nothingPublished"
                    ? words.chat.forward.docNothing()
                    : words.chat.forward.docJustYou({ who: row.title }),
        };
    }

    function viewOf(
        row: SendRow,
        state: "none" | "checking" | "known" | "unavailable",
        shown: OpenedArtifact | undefined,
        bricks: typeof $myBricksByChatId,
        words: TranslationFunctions
    ): RowView {
        if (material.document) {
            const choice = state === "known" ? documentChoice(row, shown, bricks, words) : undefined;
            const blocked = state === "unavailable" || (choice !== undefined && !choice.usable);
            if (choice) return { sub: choice.line, blocked };
            return { sub: subWithoutDocument(row, words), blocked };
        }
        return { sub: subWithoutDocument(row, words), blocked: false };
    }

    function subWithoutDocument(row: SendRow, words: TranslationFunctions): string {
        if (row.group === "brick")
            return row.ownBrick ? words.chat.forward.yourBrick() : words.chat.forward.otherBrick();
        return row.sub;
    }

    // Written so that every row below is drawn again when who can open the document, the person's Bricks or the language change
    $: views = new Map(rows.map((row) => [row.id, viewOf(row, access, opened, $myBricksByChatId, $LL)]));
    const subOf = (row: SendRow, all: Map<string, RowView>): string => all.get(row.id)?.sub ?? "";
    const blocked = (row: SendRow, all: Map<string, RowView>): boolean => all.get(row.id)?.blocked ?? false;

    // A tick on a chat that left the list, or that may not take this, is let go: it must not come back with the chat and push the ticks past five
    $: selectedIds = keepTicked(selectedIds, byId, views);
    // Ticked chats that are still in the list, and may take it
    $: chosen = selectedIds.map((id) => byId.get(id)).filter((row): row is SendRow => !!row && !blocked(row, views));
    // The words alone, and the words with the note as it will be sent (the field and the plain copy hold both)
    void refreshFileLimits();
    $: overFiles = material.files.length > $currentFileLimits.forwardFiles;
    $: overChats = chosen.length > $currentFileLimits.forwardChats;
    const tooLong = wordsTooLong(material);
    $: noteTooLong =
        !tooLong &&
        ((sentNote ?? note).trim().length > $currentFileLimits.forwardNoteChars ||
            wordsTooLong(material, sentNote ?? note));
    $: waiting = access === "checking";
    $: canSend =
        chosen.length > 0 &&
        !overFiles &&
        !overChats &&
        !sending &&
        !tooLong &&
        !noteTooLong &&
        !waiting &&
        access !== "unavailable";

    function keepTicked(ids: string[], all: Map<string, SendRow>, shown: Map<string, RowView>): string[] {
        const kept = ids.filter((id) => all.has(id) && !shown.get(id)?.blocked);
        return kept.length === ids.length ? ids : kept;
    }

    function toggle(row: SendRow) {
        limitHit = false;
        if (selectedIds.includes(row.id)) {
            selectedIds = selectedIds.filter((id) => id !== row.id);
            return;
        }
        if (chosen.length >= $currentFileLimits.forwardChats) {
            limitHit = true;
            return;
        }
        selectedIds = [...selectedIds, row.id];
    }

    // What the bar shows of the message: its words, else what kind of thing it is
    $: previewText = previewOf($LL);
    const thumbnail = material.kind === "photos" ? material.files[0]?.url : undefined;

    function previewOf(words: TranslationFunctions): string {
        if (material.document) return material.document.title;
        const text = unwrapLinks(material.words).trim();
        if (text !== "") return text;
        const count = material.files.length;
        switch (material.kind) {
            case "photos":
                return count > 1 ? words.chat.messageActions.photos({ count }) : words.chat.messageActions.photo();
            case "video":
                return words.chat.messageActions.video();
            case "voice":
                return words.chat.messageActions.voice();
            case "audio":
                return material.files[0]?.name || words.chat.messageActions.audio();
            default:
                return count === 1 ? material.files[0].name : words.chat.messageActions.files({ count });
        }
    }

    async function send(ids: readonly string[]) {
        if (sending || ids.length === 0) return;
        sending = true;
        if (sentNote === undefined) sentNote = note;
        const noteToSend = sentNote;
        // The names are taken now: a chat can leave the list while it is being sent to
        const names = new Map(ids.map((id) => [id, byId.get(id)?.title ?? ""]));
        const rooms = new Map(
            ids.map((id) => [id, byId.get(id)?.entry.room as unknown as ForwardingTarget | undefined])
        );
        try {
            const outcome = await forwardEach(
                ids,
                async (id) => {
                    const room = rooms.get(id);
                    if (!room?.sendForwardOrThrow) throw new Error("This chat cannot take a forward");
                    await room.sendForwardOrThrow(material, noteToSend);
                },
                $currentFileLimits.forwardChats
            );
            const nameList = (list: string[]) => list.map((id) => names.get(id) ?? "").join(", ");
            if (outcome.sent.length > 0 && outcome.failed.length === 0) {
                showChatDoneToast($LL.chat.forward.sent({ who: nameList(outcome.sent) }));
                if (!destroyed) onClose();
                return;
            }
            // A chat that got only some of the files is not "nothing sent", and not "not sent to": it is said apart, and trying again sends the rest
            const notAtAll = outcome.failed.filter((id) => !outcome.partial.includes(id));
            const incomplete =
                outcome.partial.length > 0 ? $LL.chat.forward.incomplete({ who: nameList(outcome.partial) }) : "";
            let line: string = $LL.chat.forward.failed();
            if (outcome.sent.length > 0) {
                const first =
                    notAtAll.length > 0
                        ? $LL.chat.forward.failedPartly({ sent: nameList(outcome.sent), failed: nameList(notAtAll) })
                        : $LL.chat.forward.sent({ who: nameList(outcome.sent) });
                line = [first, incomplete].filter((part) => part !== "").join(" ");
            } else if (incomplete !== "") {
                // Some chat got part of it: the chats it did not reach at all are named too, and not as "nothing was sent"
                const first = notAtAll.length > 0 ? $LL.chat.forward.notForwarded({ who: nameList(notAtAll) }) : "";
                line = [first, incomplete].filter((part) => part !== "").join(" ");
            }
            // The sheet was closed while it sent: the person still hears that it did not all go
            if (destroyed) {
                showChatDoneToast(line);
                return;
            }
            failedIds = outcome.failed;
            failedLine = line;
            step = "failed";
        } finally {
            // eslint-disable-next-line require-atomic-updates -- only this function sets it, and a second send waits for it
            sending = false;
        }
    }

    function onNoteKeydown(event: KeyboardEvent) {
        if (event.key === "Enter" && !event.isComposing && canSend) {
            event.preventDefault();
            send(chosen.map((row) => row.id)).catch((error) => console.error(error));
        }
    }
</script>

<AppSheet title={$LL.chat.forward.title()} {onClose} testId="forwardSheet" closeLabel={$LL.chat.forward.close()} fill>
    {#if step === "pick"}
        <input
            class="fw-search"
            type="search"
            inputmode="search"
            autocomplete="off"
            placeholder={$LL.chat.sendTo.search()}
            aria-label={$LL.chat.sendTo.search()}
            data-testid="forwardSearch"
            bind:value={search}
        />
        <div class="fw-list" data-testid="forwardList">
            {#each [{ label: $LL.chat.sendTo.bricks(), list: bricks, key: "bricks" }, { label: $LL.chat.sendTo.chats(), list: chats, key: "chats" }] as section (section.key)}
                {#if section.list.length > 0}
                    <p class="fw-head">{section.label}</p>
                    {#each section.list as row (row.id)}
                        <SendTargetRow
                            {row}
                            colourOf={$colourOf}
                            sub={subOf(row, views)}
                            selected={selectedIds.includes(row.id) && !blocked(row, views)}
                            disabled={blocked(row, views)}
                            onClick={() => toggle(row)}
                        />
                    {/each}
                {/if}
            {/each}
            {#if bricks.length === 0 && chats.length === 0}
                <p class="fw-note-line" data-testid="forwardEmpty">
                    {search.trim() === "" ? $LL.chat.sendTo.none() : $LL.chat.sendTo.noMatch()}
                </p>
            {/if}
        </div>
        {#if limitHit || overChats}
            <p class="fw-note-line" role="status" data-testid="forwardLimit">
                {$LL.chat.forward.limit({ count: $currentFileLimits.forwardChats })}
            </p>
        {/if}
        {#if overFiles}
            <p class="fw-bad" role="alert">
                {$LL.chat.fileAttachment.maxFileCount({ count: $currentFileLimits.forwardFiles })}
            </p>
        {:else if tooLong}
            <p class="fw-bad" role="alert" data-testid="forwardTooLong">{$LL.chat.forward.tooLong()}</p>
        {:else if noteTooLong}
            <p class="fw-bad" role="alert" data-testid="forwardNoteTooLong">{$LL.chat.forward.noteTooLong()}</p>
        {:else if waiting}
            <p class="fw-note-line" role="status" data-testid="forwardChecking">{$LL.chat.forward.checking()}</p>
        {:else if access === "unavailable"}
            <p class="fw-bad" role="alert" data-testid="forwardUnavailable">{$LL.chat.forward.docUnavailable()}</p>
        {/if}
    {:else}
        <p class="fw-bad" role="alert" data-testid="forwardFailed">{failedLine}</p>
    {/if}
    <svelte:fragment slot="buttons">
        {#if step === "pick"}
            <div class="fw-bar">
                <div class="fw-preview" data-testid="forwardPreview">
                    {#if thumbnail}<img class="fw-thumb" src={thumbnail} alt="" />{/if}
                    <span class="fw-preview-text">{previewText}</span>
                </div>
                <div class="fw-send">
                    <input
                        class="fw-note"
                        type="text"
                        autocomplete="off"
                        enterkeyhint="send"
                        maxlength={$currentFileLimits.forwardNoteChars}
                        placeholder={$LL.chat.forward.messageLabel()}
                        aria-label={$LL.chat.forward.messageLabel()}
                        data-testid="forwardNote"
                        disabled={sending}
                        bind:value={note}
                        on:keydown={onNoteKeydown}
                    />
                    <button
                        type="button"
                        class="fw-btn u-cta"
                        disabled={!canSend}
                        data-testid="forwardSend"
                        on:click={() => send(chosen.map((row) => row.id))}
                        >{#if sending}<IconLoader font-size="18" class="animate-spin" />
                            {$LL.chat.forward.sending()}{:else}{$LL.chat.forward.send({
                                count: chosen.length,
                            })}{/if}</button
                    >
                </div>
            </div>
        {:else}
            <button type="button" class="fw-btn u-cta-secondary" data-testid="forwardClose" on:click={onClose}
                >{$LL.chat.forward.close()}</button
            >
            <button
                type="button"
                class="fw-btn u-cta"
                disabled={sending || failedIds.length === 0}
                data-testid="forwardRetry"
                on:click={() => send(failedIds)}
                >{#if sending}<IconLoader font-size="18" class="animate-spin" />
                    {$LL.chat.forward.sending()}{:else}{$LL.chat.forward.tryAgain()}{/if}</button
            >
        {/if}
    </svelte:fragment>
</AppSheet>

<style>
    .fw-search,
    .fw-note {
        width: 100%;
        min-height: 44px;
        padding: 0 14px;
        border: 1px solid rgba(255, 255, 255, 0.18);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        box-sizing: border-box;
        /* 16px keeps a phone from zooming into the field */
        font: inherit;
        font-size: 16px;
        color: #fff;
    }
    .fw-search:focus-visible,
    .fw-note:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 1px;
    }
    /* The list takes whatever room the sheet has and scrolls inside it */
    .fw-list {
        display: flex;
        flex-direction: column;
        flex: 1 1 auto;
        min-height: 120px;
        overflow-y: auto;
        margin: 0 -8px;
    }
    .fw-head {
        margin: 10px 8px 4px;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.1em;
        text-transform: uppercase;
        color: rgba(244, 242, 250, 0.5);
    }
    .fw-note-line {
        margin: 8px;
        font-size: 13.5px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
    }
    .fw-bad {
        margin: 0;
        font-size: 14px;
        line-height: 1.4;
        color: #ff8a7a;
    }
    /* The foot: what is being forwarded, then the note and Send, like WhatsApp and Discord */
    .fw-bar {
        flex: 1 1 100%;
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding-top: 10px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
    }
    .fw-preview {
        display: flex;
        align-items: center;
        gap: 10px;
        padding-inline-start: 10px;
        border-inline-start: 3px solid rgba(255, 255, 255, 0.25);
        color: rgba(244, 242, 250, 0.7);
        font-size: 14px;
        line-height: 1.35;
    }
    .fw-preview-text {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        overflow: hidden;
        overflow-wrap: anywhere;
        white-space: pre-line;
    }
    .fw-thumb {
        flex: none;
        width: 40px;
        height: 40px;
        border-radius: 8px;
        object-fit: cover;
    }
    .fw-send {
        display: flex;
        align-items: center;
        gap: 10px;
    }
    .fw-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        flex: none;
        height: 44px;
        padding: 0 20px;
        border-radius: 999px;
        font: inherit;
        font-size: 15px;
        font-weight: 700;
        cursor: pointer;
    }
    .fw-btn:disabled {
        opacity: 0.5;
        cursor: default;
    }
</style>
