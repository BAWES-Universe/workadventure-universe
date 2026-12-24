<script lang="ts">
    // The phone's way to type on a Brick's computer once the person has taken over: a Keyboard button that opens the phone keyboard, and
    // Esc, Tab and Enter (phone keyboards have none that reach a computer). The phone keyboard types into a hidden box here; what changes
    // in that box is sent to the computer as keys as it changes. Nothing is sent unless the screen hands out its input, which it does
    // only while the person has the keyboard (see ScreenSession.input).
    import { onDestroy } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { pressNamedKey, typeText, typedChange, type NamedKey, type ScreenInput } from "./BrickScreenInput";
    import { IconKeyboard, IconKeyboardOff } from "@wa-icons";

    export let name: string;
    /** The screen's input right now, or nothing when the person does not have the keyboard. */
    export let getInput: () => ScreenInput | undefined;
    /** The phone keyboard is open. */
    export let open = false;
    /** In the side rail of the full screen the keys are laid out two wide. */
    export let rail = false;

    /** What the hidden box always starts with, so a Backspace on an empty box still has something to take back. */
    const SENTINEL = "\u200b";
    /** The box is cleared at the end of a word or line, and when it gets this long, so it never grows. */
    const MAX_KEPT = 40;

    let box: HTMLTextAreaElement;
    // What the computer has of what the box holds
    let mirrored = "";
    let composing = false;

    function reset() {
        if (!box) return;
        box.value = SENTINEL;
        box.setSelectionRange(SENTINEL.length, SENTINEL.length);
        mirrored = "";
    }

    function toggle() {
        if (open) box.blur();
        else {
            reset();
            // Inside the tap itself: phones open their keyboard only then
            box.focus({ preventScroll: true });
        }
    }

    function onInput() {
        const input = getInput();
        if (!input) {
            reset();
            return;
        }
        let value = box.value;
        if (!value.startsWith(SENTINEL)) {
            // The Backspace took the marker: that is one key back, and the box starts over with what is left
            const rest = value;
            value = SENTINEL + rest;
            box.value = value;
            box.setSelectionRange(value.length, value.length);
            if (mirrored.length === 0) {
                pressNamedKey(input, "Backspace");
                const kept = Array.from(rest).join("");
                mirrored = "";
                if (kept) {
                    typeText(input, kept);
                    mirrored = kept;
                }
                return;
            }
        }
        const text = value.slice(SENTINEL.length);
        const change = typedChange(mirrored, text);
        pressNamedKey(input, "Backspace", change.back);
        typeText(input, change.text);
        mirrored = text;
        if (!composing && (/\s$/.test(text) || Array.from(text).length > MAX_KEPT)) reset();
    }

    const NAMED: Record<string, NamedKey> = {
        Escape: "Escape",
        Tab: "Tab",
        ArrowLeft: "ArrowLeft",
        ArrowUp: "ArrowUp",
        ArrowRight: "ArrowRight",
        ArrowDown: "ArrowDown",
        Delete: "Delete",
        Home: "Home",
        End: "End",
        PageUp: "PageUp",
        PageDown: "PageDown",
    };

    // A keyboard joined to the phone: the keys a text box does not take are sent as they are pressed
    function onKeydown(event: KeyboardEvent) {
        if (composing || event.ctrlKey || event.metaKey || event.altKey) return;
        const key = NAMED[event.key];
        if (!key) return;
        const input = getInput();
        if (!input) return;
        event.preventDefault();
        pressNamedKey(input, key);
    }

    function press(key: NamedKey) {
        const input = getInput();
        if (input) pressNamedKey(input, key);
    }

    // The keyboard is the person's only while they hold the screen: when it goes back this strip goes, and the phone keyboard with it
    onDestroy(() => {
        if (box && open) box.blur();
    });
</script>

<div class="bk" class:rail data-testid="brickScreenKeys">
    <!-- The box the phone keyboard types into. It is off to the side and see-through; 16 px so phones do not zoom in on it. -->
    <textarea
        bind:this={box}
        class="bk-box"
        rows="1"
        value={SENTINEL}
        aria-label={$LL.chat.brick.computer.typeBoxLabel({ name })}
        autocapitalize="off"
        autocomplete="off"
        autocorrect="off"
        spellcheck="false"
        enterkeyhint="enter"
        data-testid="brickScreenTypeBox"
        on:input={onInput}
        on:keydown={onKeydown}
        on:compositionstart={() => (composing = true)}
        on:compositionend={() => {
            composing = false;
            onInput();
        }}
        on:focus={() => (open = true)}
        on:blur={() => {
            open = false;
            composing = false;
        }}
    />
    <!-- mousedown is held back so a tap on a key never takes the phone keyboard away from the box -->
    <button
        type="button"
        class="bk-key grow"
        class:on={open}
        data-testid="brickScreenKeyboard"
        on:mousedown|preventDefault
        on:click={toggle}
    >
        {#if open}<IconKeyboardOff font-size="18" />{$LL.chat.brick.computer.keyboardHide()}{:else}<IconKeyboard
                font-size="18"
            />{$LL.chat.brick.computer.keyboard()}{/if}
    </button>
    <button
        type="button"
        class="bk-key"
        data-testid="brickScreenKeyEsc"
        on:mousedown|preventDefault
        on:click={() => press("Escape")}>{$LL.chat.brick.computer.keyEsc()}</button
    >
    <button
        type="button"
        class="bk-key"
        data-testid="brickScreenKeyTab"
        on:mousedown|preventDefault
        on:click={() => press("Tab")}>{$LL.chat.brick.computer.keyTab()}</button
    >
    <button
        type="button"
        class="bk-key"
        class:wide={rail}
        data-testid="brickScreenKeyEnter"
        on:mousedown|preventDefault
        on:click={() => press("Enter")}>{$LL.chat.brick.computer.keyEnter()}</button
    >
</div>

<style>
    .bk {
        display: flex;
        gap: 8px;
    }
    .bk.rail {
        display: grid;
        grid-template-columns: 1fr 1fr;
    }
    .bk.rail .grow,
    .bk.rail .wide {
        grid-column: span 2;
    }
    .bk-box {
        position: fixed;
        top: 0;
        inset-inline-start: 0;
        width: 1px;
        height: 1px;
        padding: 0;
        border: 0;
        opacity: 0.01;
        font-size: 16px;
        resize: none;
        pointer-events: none;
        caret-color: transparent;
    }
    .bk-key {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        height: 42px;
        min-width: 52px;
        margin: 0;
        padding: 0 12px;
        border: 0;
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.09);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
        font: inherit;
        font-size: 13.5px;
        font-weight: 600;
        color: #fff;
        cursor: pointer;
    }
    .bk-key.grow {
        flex: 1;
    }
    .bk-key.on {
        background: rgba(134, 41, 252, 0.35);
        box-shadow: inset 0 0 0 1px #a78bfa;
    }
</style>
