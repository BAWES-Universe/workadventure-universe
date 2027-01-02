<script lang="ts">
    import { onDestroy, tick } from "svelte";
    import type { Words } from "../../../i18n/dailyPublishing";
    import { brickCalled } from "../artifactCredit";
    import { type Day, type Draft, type Item, type Pin, saveNote, savePin } from "./api";
    import { NOTE_MAX, WHY_MAX } from "./limits";
    import ProfilePins from "./ProfilePins.svelte";

    export let day: Day;
    export let pins: Pin[];
    export let words: Words;
    export let account: string | undefined = undefined;
    export let onNote: (date: string, note: string) => void;
    export let onPins: (pins: Pin[]) => void;
    export let onOpen: (item: Item) => void;
    // Tells the view around the editor that there is writing it must not throw away.
    export let onDraft: (unsaved: boolean) => void = () => {};
    // Writing left unsaved here comes back when the same person opens the same day again.
    export let kept: Draft | undefined = undefined;
    export let onKeep: (date: string, owner: string | undefined, draft: Draft | undefined) => void = () => {};

    type SaveState = "idle" | "saving" | "saved" | "failed";
    let loadedNote = day.note ?? "";
    let note = kept?.note ?? loadedNote;
    let noteState: SaveState = "idle";
    let pinState: SaveState = "idle";
    let editing: Item | undefined = kept?.editing;
    let explanation = kept?.explanation ?? "";
    let field: HTMLTextAreaElement | undefined;
    let generation = 0;

    // A delayed answer must never put yesterday's writing on a different day or another person's screen.
    let date = day.date;
    let owner = account;
    $: if (date !== day.date || owner !== account) {
        generation++;
        date = day.date;
        owner = account;
        loadedNote = day.note ?? "";
        note = loadedNote;
        noteState = "idle";
        pinState = "idle";
        editing = undefined;
        explanation = "";
    } else if (loadedNote !== (day.note ?? "")) {
        // A fresh read of this date may replace the old text only while it is still untouched.
        if (note === loadedNote && noteState !== "saving") {
            note = day.note ?? "";
            noteState = "idle";
        }
        loadedNote = day.note ?? "";
    }
    onDestroy(() => {
        generation++;
        const written: Draft = {};
        if (noteUnsaved) written.note = note;
        if (pinUnsaved) Object.assign(written, { editing, explanation });
        onKeep(date, owner, noteUnsaved || pinUnsaved ? written : undefined);
        onDraft(false);
    });

    function sameVersion(a: Item, b: Item): boolean {
        return a.artifactId === b.artifactId && a.version === b.version;
    }

    function mayPin(item: Item) {
        return item.canPin === true && !item.teamCopyId;
    }

    function editPin(item: Item, text = "") {
        editing = item;
        explanation = text;
        pinState = "idle";
        void tick().then(() => field?.focus());
    }

    function writeNote() {
        if (noteState === "saving") return;
        const request = generation;
        noteState = "saving";
        return saveNote(date, note, account)
            .then((result) => {
                if (request !== generation) return;
                note = result.note;
                onNote(result.date, result.note);
                noteState = "saved";
            })
            .catch(() => {
                if (request === generation) noteState = "failed";
            });
    }

    function changePin(item: Item, text: string | null) {
        if (pinState === "saving") return;
        const request = generation;
        pinState = "saving";
        return savePin(item, text, account)
            .then((result) => {
                if (request !== generation) return;
                onPins(result.pins);
                // Removing another pin leaves the reason being typed alone.
                if (editing && sameVersion(editing, item)) {
                    editing = undefined;
                    explanation = "";
                }
                pinState = "saved";
            })
            .catch(() => {
                if (request === generation) pinState = "failed";
            });
    }

    // An item can become unavailable while its pin form is open.
    $: available =
        editing &&
        (day.items.some((item) => editing && sameVersion(item, editing) && mayPin(item)) ||
            pins.some((pin) => editing && sameVersion(pin, editing)))
            ? editing
            : undefined;

    function savedReason(item: Item) {
        return pins.find((pin) => sameVersion(pin, item))?.why ?? "";
    }
    $: noteUnsaved = note !== (day.note ?? "");
    $: pinUnsaved = !!available && explanation.trim() !== "" && explanation !== savedReason(available);
    $: onDraft(noteUnsaved || pinUnsaved);
</script>

<div class="day-editor">
    {#each day.items as item (item.artifactId + ":" + item.version)}
        <div class="item">
            <button class="project" type="button" on:click={() => onOpen(item)}>
                <bdi>{item.title}</bdi>
                <small><bdi>{brickCalled(item.makerName)}</bdi> · {words.version} {item.version}</small>
            </button>
            {#if mayPin(item) && !pins.some((pin) => sameVersion(pin, item))}
                <button type="button" disabled={pinState === "saving"} on:click={() => editPin(item)}
                    >{words.pin}</button
                >
            {/if}
        </div>
    {:else}
        <small>{words.inaccessible}</small>
    {/each}

    {#if available}
        <form on:submit|preventDefault={() => available && changePin(available, explanation.trim())}>
            <bdi>{available.title}</bdi>
            <small>{words.pinNotice}</small>
            <label>
                {words.why}
                <textarea
                    bind:this={field}
                    bind:value={explanation}
                    disabled={pinState === "saving"}
                    dir="auto"
                    maxlength={WHY_MAX}
                    required
                />
            </label>
            <div class="actions">
                <button type="submit" class="primary" disabled={!explanation.trim() || pinState === "saving"}>
                    {pinState === "saving" ? words.saving : words.savePin}
                </button>
                <button
                    type="button"
                    disabled={pinState === "saving"}
                    on:click={() => {
                        editing = undefined;
                        explanation = "";
                        pinState = "idle";
                    }}>{words.cancel}</button
                >
            </div>
        </form>
    {/if}
    {#if pinState === "failed"}
        <small role="alert">{words.saveFailed}</small>
    {:else if pinState === "saved" && !available}
        <small role="status">{words.saved}</small>
    {/if}

    <form on:submit|preventDefault={writeNote}>
        <label>
            {words.privateNote}
            <textarea
                bind:value={note}
                disabled={noteState === "saving"}
                maxlength={NOTE_MAX}
                on:input={() => (noteState = "idle")}
                placeholder={words.notePrompt}
                dir="auto"
            />
        </label>
        <div class="actions">
            <button type="submit" class="primary" disabled={noteState === "saving" || note === (day.note ?? "")}>
                {noteState === "saving" ? words.saving : words.saveNote}
            </button>
            {#if noteState === "failed"}
                <small role="alert">{words.saveFailed}</small>
            {:else if noteState === "saved"}
                <small role="status">{words.saved}</small>
            {/if}
        </div>
    </form>
    <ProfilePins
        {pins}
        {words}
        {onOpen}
        busy={pinState === "saving"}
        onEdit={(pin) => editPin(pin, pin.why)}
        onRemove={(pin) => changePin(pin, null)}
    />
</div>

<style>
    .day-editor,
    form,
    label {
        display: grid;
        gap: 10px;
        min-width: 0;
    }
    .day-editor {
        color: #fff;
        font-size: 14px;
        text-align: start;
        overflow-wrap: anywhere;
    }
    .item,
    .actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
    }
    .item {
        border-bottom: 1px solid #ffffff1f;
        padding-block-end: 6px;
    }
    form {
        padding: 12px;
        background: #ffffff08;
        border: 1px solid #ffffff1f;
        border-radius: 14px;
    }
    small {
        color: #c9c4dc;
        font-size: 12px;
    }
    button,
    textarea {
        font: inherit;
        padding: 8px 12px;
        color: #eee9ff;
        background: #a78bfa22;
        border: 0;
        border-radius: 10px;
        min-height: 44px;
    }
    button {
        cursor: pointer;
    }
    button.project {
        flex: 1;
        display: grid;
        gap: 4px;
        background: transparent;
        text-align: start;
        min-width: 8em;
        padding-inline: 0;
        font-weight: 600;
    }
    .primary {
        background: linear-gradient(120deg, #7029d9, #4156df);
    }
    textarea {
        width: 100%;
        box-sizing: border-box;
        font-size: 16px;
        border: 1px solid #ffffff30;
        background: #0a0814;
        resize: vertical;
    }
    button:focus-visible,
    textarea:focus-visible {
        outline: 2px solid #c4b5fd;
    }
    button:disabled {
        opacity: 0.55;
        cursor: default;
    }
</style>
