<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import { universeEmojisByName } from "../../../Components/EmojiPicker/customEmoji";
    import { composerWords, drawComposerEmojis } from "./ComposerEmojis";
    import EmojiNames from "./EmojiNames.svelte";

    export let message: string;
    export let inputClass = "";
    export let dataText = "";
    export let dataTestid = "";
    export let messageInput: HTMLDivElement;
    export let onKeyDown: ((event: KeyboardEvent) => void) | undefined = undefined;
    export let onInput = () => {};
    export let disabled = false;
    export let focusin = (event: FocusEvent) => {
        console.info("Not used focusin", event);
    };
    export let focusout = (event: FocusEvent) => {
        console.info("Not used focusout", event);
    };

    const dispatch = createEventDispatcher<{
        pasteFiles: FileList;
    }>();

    // Deleting the last character can leave a lone <br> (or a zero-width space) behind on iPhones. The field is then
    // no longer :empty, so its "Enter your message..." hint never comes back. Such a field is emptied again.
    function isBlank(html: string): boolean {
        return html.replace(/<br\s*\/?>|&nbsp;|[\s\u200B-\u200D\uFEFF]/gi, "") === "";
    }

    function emptyIfBlank(event: Event) {
        const inputType = event instanceof InputEvent ? event.inputType : "";
        if (inputType.startsWith("delete") && messageInput && messageInput.innerHTML !== "") {
            if (isBlank(messageInput.innerHTML)) {
                // The innerHTML binding empties the field itself.
                message = "";
            }
        }
    }

    // Words being composed by a keyboard are left alone until they are finished
    let composing = false;

    // The box follows `message`, and draws the universe's own emojis in it, also once their list arrives
    $: if (messageInput) show(message, $universeEmojisByName);

    function show(value: string, emojis: typeof $universeEmojisByName) {
        // The box is edited by hand: Svelte has no children of its own in it
        // eslint-disable-next-line svelte/no-dom-manipulating
        if (composerWords(messageInput) !== (value ?? "")) messageInput.innerHTML = value ?? "";
        if (!composing) drawComposerEmojis(messageInput, (name) => emojis.get(name)?.url);
    }

    function onCompositionEnd() {
        composing = false;
        show(composerWords(messageInput), $universeEmojisByName);
    }

    /** Copied or cut words take each emoji along as ":name:". */
    function onCopy(event: ClipboardEvent) {
        const selection = window.getSelection();
        if (!event.clipboardData || !selection?.rangeCount) return;
        const part = selection.getRangeAt(0).cloneContents();
        const pictures = part.querySelectorAll("img[data-composer-emoji]");
        if (pictures.length === 0) return;
        for (const picture of pictures) picture.replaceWith(picture.getAttribute("alt") ?? "");
        for (const line of part.querySelectorAll("br")) line.replaceWith("\n");
        event.clipboardData.setData("text/plain", part.textContent ?? "");
        event.preventDefault();
        if (event.type !== "cut" || disabled) return;
        selection.deleteFromDocument();
        message = composerWords(messageInput);
        onInput();
    }

    // ":sm" lists emoji names and ":smile:" becomes the emoji, in every box words are written in
    let emojiNames: EmojiNames | undefined;

    function takeEmojiName() {
        message = composerWords(messageInput);
        onInput();
    }

    const handleInput = (event: Event) => {
        composing = event instanceof InputEvent && event.isComposing;
        message = composerWords(messageInput);
        emptyIfBlank(event);
        onInput();
        emojiNames?.readTyping(event instanceof InputEvent && event.isComposing);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
        // While the emoji names are listed they take the arrows, Enter, Tab and Esc
        if (emojiNames?.handleKey(event)) return;
        if (onKeyDown) {
            onKeyDown(event);
        }
    };
    function onPasteHandler(event: ClipboardEvent) {
        if (event.clipboardData?.files && event.clipboardData.files.length > 0) {
            dispatch("pasteFiles", event.clipboardData.files);
        }

        if (!event.clipboardData) return;

        const text = event.clipboardData.getData("text");

        insertTextAtCursor(text);
        message = composerWords(messageInput);
        event.preventDefault();
        // The paste is put in by hand, so no input event follows: it still counts as typing.
        onInput();
    }
    function insertTextAtCursor(text: string) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) {
            return;
        }

        const range = selection.getRangeAt(0);
        range.deleteContents();

        const lines = text.split("\n").reverse();
        let textNode: Text | undefined;
        let lastBrNode: HTMLBRElement | undefined;
        for (const line of lines) {
            const br = document.createElement("br");
            range.insertNode(br);
            if (textNode === undefined) {
                lastBrNode = br;
            }
            textNode = document.createTextNode(line);
            // Insertion in a range object is done in reverse order.
            range.insertNode(textNode);
        }

        selection.removeAllRanges();
        selection.addRange(range);
        // Move the cursor to the end of the inserted text
        selection.collapseToEnd();
        // The code above is adding on purpose an additional <br> at the end of the message.
        // This way, the field can scroll to the end of the message.
        // Scroll the field itself, only as far as it takes to show the end of what was pasted: scrollIntoView() also
        // scrolls every box around it, even the ones that don't show a scrollbar, and moved the whole game when
        // pasting a picture in the installed computer app.
        if (lastBrNode && messageInput) {
            const field = messageInput.getBoundingClientRect();
            const end = lastBrNode.getBoundingClientRect();
            if (end.bottom > field.bottom) messageInput.scrollTop += end.bottom - field.bottom;
            else if (end.top < field.top) messageInput.scrollTop -= field.top - end.top;
        }
        // Once we have scrolled, we can remove the last <br> tag
        lastBrNode?.remove();
    }
</script>

{#if !disabled}
    <div
        data-testid={dataTestid}
        contenteditable="true"
        bind:this={messageInput}
        on:keydown={handleKeyDown}
        on:input={handleInput}
        on:compositionstart={() => (composing = true)}
        on:compositionend={() => {
            onCompositionEnd();
            emojiNames?.readTyping();
        }}
        on:copy={onCopy}
        on:cut={onCopy}
        on:paste={onPasteHandler}
        on:focusin={focusin}
        on:focusout={focusout}
        class={inputClass}
        data-text={dataText}
        role="textbox"
        tabindex="0"
        dir="auto"
        lang=""
    />
    <EmojiNames bind:this={emojiNames} box={messageInput} onReplace={takeEmojiName} />
{:else}
    <div
        data-testid={dataTestid}
        contenteditable="false"
        bind:this={messageInput}
        class={`${inputClass} opacity-70/50 cursor-not-allowed`}
    />
{/if}

<style lang="scss">
    .message-input::before {
        content: attr(data-text);
        color: rgba(211, 211, 211, 0.5);
        pointer-events: none;
        z-index: 0;
        transition: opacity 0.3s ease;
    }

    .message-input:focus::before,
    .message-input:not(:empty)::before {
        content: "";
    }
</style>
