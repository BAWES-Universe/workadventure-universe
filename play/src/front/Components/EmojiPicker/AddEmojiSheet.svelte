<script lang="ts">
    import { onDestroy } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import { MAX_EMOJI_UPLOAD_BYTES } from "../../../common/CustomEmoji";
    import { addUniverseEmoji, CustomEmojiError, fullKinds, universeEmojis, whoCanMakeRoom } from "./customEmoji";
    import type { UniverseEmojis } from "./customEmoji";
    import { IconPhoto } from "@wa-icons";

    export let universeName: string;
    /** Called once it is added, with its name. */
    export let onAdded: (name: string) => void;
    export let onCancel: () => void;

    const MAX_NAME = 32;
    const usable = /^[a-z0-9_]{2,32}$/;

    let picture: File | undefined;
    let preview = "";
    let name = "";
    let problem = "";
    let saving = false;
    let gone = false;
    let input: HTMLInputElement;
    // What had no room for the picture that was refused: another picture may be of the other kind
    let refused: "all" | "still" | "moving" | undefined;

    $: full = fullKinds($universeEmojis) === "all" ? "all" : refused;
    $: noRoom = full ? noRoomWords(full, $universeEmojis) : "";

    function noRoomWords(kind: "all" | "still" | "moving", universe: UniverseEmojis | undefined): string {
        const words = $LL.chat.emojiPicker.add;
        const held = { all: words.noRoomAll, still: words.noRoomStill, moving: words.noRoomMoving };
        const toDo = { any: words.removeOne, own: words.removeOwn, none: words.askAdmin };
        return `${held[kind]()} ${toDo[whoCanMakeRoom(universe, kind)]()}`;
    }

    /** A name as it may be typed: lower case letters, numbers and underscores, without the colons. */
    function cleaned(typed: string): string {
        return typed
            .toLowerCase()
            .replace(/:/g, "")
            .replace(/[^a-z0-9_]/g, "_")
            .slice(0, MAX_NAME);
    }

    function choose(event: Event) {
        const chosen = (event.currentTarget as HTMLInputElement).files?.[0];
        if (!chosen) return;
        problem = "";
        refused = undefined;
        if (chosen.size > MAX_EMOJI_UPLOAD_BYTES) {
            problem = $LL.chat.emojiPicker.add.tooBig();
            return;
        }
        picture = chosen;
        if (preview) URL.revokeObjectURL(preview);
        preview = URL.createObjectURL(chosen);
        // A start for the name, from the file's own
        if (name === "") name = cleaned(chosen.name.replace(/\.[^.]*$/, "")).replace(/^_+|_+$/g, "");
    }

    function onName(event: Event) {
        name = cleaned((event.currentTarget as HTMLInputElement).value);
        problem = "";
    }

    function problemOf(code: string): string {
        const words = $LL.chat.emojiPicker.add;
        switch (code) {
            case "bad_name":
                // A name of the right shape that is refused is one a standard emoji has
                return usable.test(name) ? words.nameStandard({ name }) : words.nameRules();
            case "name_taken":
                return words.nameTaken({ name });
            case "too_many":
                return words.tooMany();
            case "too_big":
                return words.tooBig();
            case "not_a_picture":
                return words.notAPicture();
            case "forbidden":
                return words.forbidden();
            default:
                return words.failed();
        }
    }

    function add() {
        if (!picture || saving || noRoom) return;
        if (!usable.test(name)) {
            problem = $LL.chat.emojiPicker.add.nameRules();
            return;
        }
        saving = true;
        problem = "";
        const added = name;
        addUniverseEmoji(added, picture)
            .then(() => {
                if (!gone) onAdded(added);
            })
            .catch((error) => {
                const code = error instanceof CustomEmojiError ? error.code : "";
                if (code === "full") refused = fullKinds($universeEmojis) ?? "all";
                else problem = problemOf(code);
                saving = false;
            });
    }

    onDestroy(() => {
        gone = true;
        if (preview) URL.revokeObjectURL(preview);
    });
</script>

<form class="add" data-testid="addEmojiSheet" on:submit|preventDefault={add}>
    <h3>{$LL.chat.emojiPicker.add.title({ universe: universeName })}</h3>

    <div class="picture-row">
        <button
            type="button"
            class="picture-box"
            aria-label={$LL.chat.emojiPicker.add.choosePicture()}
            on:click={() => input.click()}
        >
            {#if preview}<img src={preview} alt="" />{:else}<IconPhoto font-size={28} />{/if}
        </button>
        <div class="picture-words">
            <button type="button" class="pill" on:click={() => input.click()}>
                <IconPhoto font-size={16} />
                {picture ? $LL.chat.emojiPicker.add.changePicture() : $LL.chat.emojiPicker.add.choosePicture()}
            </button>
            <p>{$LL.chat.emojiPicker.add.pictureHint()}</p>
        </div>
        <input
            bind:this={input}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            tabindex="-1"
            aria-hidden="true"
            data-testid="addEmojiPicture"
            on:change={choose}
        />
    </div>

    <label class="name-row">
        <span class="label">{$LL.chat.emojiPicker.add.name()}</span>
        <span class="name-box" dir="ltr">
            <span aria-hidden="true">:</span>
            <!-- As wide as what is typed, so that the closing colon stays beside it -->
            <span class="sizer" data-value={name}>
                <input
                    type="text"
                    size="1"
                    value={name}
                    maxlength={MAX_NAME}
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    data-testid="addEmojiName"
                    on:input={onName}
                />
            </span>
            <span aria-hidden="true">:</span>
        </span>
    </label>

    {#if preview}
        <div>
            <span class="label">{$LL.chat.emojiPicker.add.howItLooks()}</span>
            <div class="looks">
                <span class="bubble">{$LL.chat.emojiPicker.add.previewMessage()} <img src={preview} alt="" /></span>
                <span class="chip"><img src={preview} alt="" /> 2</span>
            </div>
        </div>
    {/if}

    {#if noRoom || problem}
        <p class="problem" role="alert">{noRoom || problem}</p>
    {/if}

    <div class="buttons">
        <button type="button" class="cancel" on:click|stopPropagation={onCancel}
            >{$LL.chat.emojiPicker.add.cancel()}</button
        >
        <button
            type="submit"
            class="save"
            disabled={!picture || name.length < 2 || saving || !!noRoom}
            data-testid="addEmojiSave"
        >
            {saving ? $LL.chat.emojiPicker.add.adding() : $LL.chat.emojiPicker.addEmoji()}
        </button>
    </div>
</form>

<style>
    .add {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 12px;
        min-height: 0;
        overflow-y: auto;
        margin: 0;
        padding: 4px 4px 14px;
        font-size: 13px;
    }
    h3 {
        margin: 0;
        font-size: 16px;
        font-weight: 700;
        text-transform: none;
    }
    button {
        box-sizing: border-box;
        margin: 0;
        border: 0;
        box-shadow: none;
        color: inherit;
        cursor: pointer;
    }
    .picture-row {
        display: flex;
        align-items: center;
        gap: 14px;
    }
    .picture-row input {
        position: absolute;
        width: 1px;
        height: 1px;
        opacity: 0;
        pointer-events: none;
    }
    .add .picture-box {
        display: grid;
        flex: none;
        place-items: center;
        width: 80px;
        height: 80px;
        padding: 0;
        border: 1px dashed rgba(167, 139, 250, 0.7);
        border-radius: 16px;
        background: rgba(134, 41, 252, 0.12);
    }
    .picture-box img {
        width: 56px;
        height: 56px;
        object-fit: contain;
    }
    .picture-words {
        display: grid;
        justify-items: start;
        gap: 6px;
        min-width: 0;
    }
    .picture-words p {
        margin: 0;
        color: rgba(255, 255, 255, 0.6);
    }
    .add .pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 36px;
        padding: 0 14px;
        border-radius: 9999px;
        background: rgba(255, 255, 255, 0.1);
        font-weight: 600;
    }
    .name-row {
        display: grid;
        gap: 4px;
        margin: 0;
    }
    .label {
        display: block;
        margin-bottom: 4px;
        font-weight: 700;
        color: rgba(255, 255, 255, 0.75);
    }
    .name-box {
        display: flex;
        align-items: center;
        gap: 1px;
        height: 42px;
        padding: 0 12px;
        border: 2px solid rgba(255, 255, 255, 0.12);
        border-radius: 14px;
        color: rgba(255, 255, 255, 0.55);
    }
    .name-box:focus-within {
        border-color: rgba(167, 139, 250, 0.9);
    }
    .sizer {
        display: inline-grid;
        min-width: 0;
        font-size: 16px;
    }
    .sizer::after {
        content: attr(data-value);
        min-width: 1ch;
        padding-inline-end: 1px;
        grid-area: 1 / 1;
        visibility: hidden;
        white-space: pre;
    }
    .name-box input {
        grid-area: 1 / 1;
        width: 100%;
        min-width: 0;
        margin: 0;
        padding: 0;
        border: 0;
        outline: none;
        box-shadow: none;
        background: transparent;
        color: white;
        /* 16px: a phone does not zoom in when the box is tapped. */
        font-size: 16px;
    }
    .looks {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 10px;
        padding: 10px;
        border-radius: 14px;
        background: rgba(0, 0, 0, 0.25);
    }
    .bubble,
    .chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
    }
    .bubble {
        padding: 8px 12px;
        border-radius: 14px;
        background: rgba(64, 86, 246, 0.25);
    }
    .bubble img {
        width: 22px;
        height: 22px;
        object-fit: contain;
    }
    .chip {
        height: 24px;
        padding: 0 8px;
        border-radius: 9999px;
        background: rgba(134, 41, 252, 0.28);
        border: 1px solid rgba(167, 139, 250, 0.5);
        font-weight: 700;
    }
    .chip img {
        width: 16px;
        height: 16px;
        object-fit: contain;
    }
    .problem {
        margin: 0;
        color: #fca5a5;
    }
    .buttons {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
        margin-top: auto;
    }
    .add .cancel,
    .add .save {
        height: 42px;
        border-radius: 9999px;
        font-weight: 700;
    }
    .add .cancel {
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.15);
    }
    .add .save {
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .add .save:disabled {
        opacity: 0.5;
        cursor: default;
    }
</style>
