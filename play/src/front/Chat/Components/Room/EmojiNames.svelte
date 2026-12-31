<script context="module" lang="ts">
    let lists = 0;
</script>

<script lang="ts">
    import { onDestroy, onMount, tick } from "svelte";
    import { get } from "svelte/store";
    import LL from "../../../../i18n/i18n-svelte";
    import { loadedEmojis, loadEmojis, withTone } from "../../../Components/EmojiPicker/emojiData";
    import { recordUse, skinTone, useCounts } from "../../../Components/EmojiPicker/emojiUsage";
    import {
        asPanelEmoji,
        refreshStaleUniverseEmojis,
        universeEmojis,
    } from "../../../Components/EmojiPicker/customEmoji";
    import type { Emoji } from "../../../Components/EmojiPicker/emojiData";
    import { emojiCalled, emojisMatching, replaceTypedName, typedName } from "./EmojiNameTyping";
    import type { NamedEmoji, TypedName } from "./EmojiNameTyping";

    /**
     * Emoji names in a message box: the list that opens above it as ":sm" is typed, and ":smile:" turning into the
     * emoji. The box hands over what is typed and its keys; a tap on a row picks.
     */
    export let box: HTMLDivElement | undefined;
    /** The box's words were changed here. */
    export let onReplace: () => void;

    const id = `emoji-names-${++lists}`;

    // The universe's own come first, as in the panel
    $: own = ($universeEmojis?.emojis ?? []).map(asPanelEmoji);

    let typed: TypedName | undefined;
    let rows: NamedEmoji[] = [];
    let active = 0;
    let list: HTMLDivElement | undefined;
    // Closed with Esc: stays closed for that colon
    let dismissed: { node: Node; start: number } | undefined;
    let destroyed = false;

    export function close() {
        typed = undefined;
        rows = [];
    }

    /** Reads what stands before the cursor and shows the names it could be. */
    function read(): TypedName | undefined {
        const found = box && document.activeElement === box ? typedName(box) : undefined;
        if (!found) dismissed = undefined;
        if (!found || found.finished) {
            close();
            return found;
        }
        if (dismissed && dismissed.node === found.node && dismissed.start === found.offset - found.length) {
            close();
            return undefined;
        }
        const emojis = loadedEmojis();
        if (!emojis) {
            close();
            // Asked for as the chat opens; an edit box can be the first to need it
            loadEmojis()
                .then(() => !destroyed && readTyping())
                .catch((error) => console.warn(error));
            return found;
        }
        // One added a moment ago is listed too
        if (!typed) refreshStaleUniverseEmojis();
        if (found.query !== typed?.query) active = 0;
        typed = found;
        rows = emojisMatching([...own, ...emojis], found.query, useCounts());
        if (active >= rows.length) active = 0;
        return found;
    }

    function put(emoji: Emoji, at: TypedName, after = "") {
        replaceTypedName(at, withTone(emoji, get(skinTone)) + after);
        recordUse(emoji.char);
        close();
        onReplace();
    }

    /**
     * After the box's words changed by typing: a finished name turns into its emoji, an unfinished one opens the list.
     * Words still being composed by a keyboard are not replaced.
     */
    export function readTyping(composing = false) {
        const found = read();
        if (!found?.finished || composing) return;
        const emojis = loadedEmojis();
        if (!emojis) {
            loadEmojis()
                .then(() => !destroyed && readTyping())
                .catch((error) => console.warn(error));
            return;
        }
        // The box draws the universe's own ":name:" itself
        if (own.some((emoji) => emoji.names[0] === found.query)) return;
        const emoji = emojiCalled(emojis, found.query);
        if (emoji) put(emoji, found);
    }

    function pick(row: NamedEmoji) {
        if (!typed) return;
        // A space follows, so that the next words can be typed at once
        put(row.emoji, typed, "\u00a0");
        box?.focus();
    }

    /** The keys of the list while it is open. True when the key was the list's. */
    export function handleKey(event: KeyboardEvent): boolean {
        if (rows.length === 0 || event.isComposing) return false;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            active = (active + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length;
        } else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
            // What was typed a moment ago may not have reached the list yet (fast typing): the box is read again
            read();
            if (rows.length === 0) return false;
            pick(rows[active]);
        } else if (event.key === "Escape") {
            if (typed) dismissed = { node: typed.node, start: typed.offset - typed.length };
            close();
        } else {
            return false;
        }
        event.preventDefault();
        event.stopPropagation();
        return true;
    }

    // The keys move the highlight while the focus stays in the box, so the row is brought into view by hand:
    // scrollIntoView() would also scroll every box around the list
    async function showActive(index: number) {
        await tick();
        const row = list?.children[index] as HTMLElement | undefined;
        if (!list || !row) return;
        if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
        else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
            list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
        }
    }
    $: if (rows.length > 0) void showActive(active);

    // Screen readers follow the highlighted row from the box
    $: if (box) {
        if (rows.length > 0) {
            box.setAttribute("aria-controls", id);
            box.setAttribute("aria-activedescendant", `${id}-${active}`);
        } else {
            box.removeAttribute("aria-controls");
            box.removeAttribute("aria-activedescendant");
        }
    }

    // A tap picks without taking the focus from the box, so the keyboard stays up on a phone
    function keepFocus(event: Event) {
        event.preventDefault();
    }

    // The cursor moving decides whether the list still belongs there; only typing replaces words
    function cursorMoved() {
        read();
    }

    function focusLeft(event: FocusEvent) {
        if (event.target === box) close();
    }

    onMount(() => {
        document.addEventListener("selectionchange", cursorMoved);
        document.addEventListener("focusout", focusLeft);
    });

    onDestroy(() => {
        destroyed = true;
        document.removeEventListener("selectionchange", cursorMoved);
        document.removeEventListener("focusout", focusLeft);
    });
</script>

{#if rows.length > 0 && typed}
    <div
        class="emoji-names u-surface absolute bottom-full start-0 end-0 mx-1 mb-2 z-50 flex flex-col p-1.5 pointer-events-auto"
        data-testid="emojiNameList"
    >
        <div class="flex-none truncate px-2.5 pb-1 pt-1 text-xs text-white/55" data-testid="emojiNameHeading">
            <!-- Kept left to right, so the colon stays in front in Arabic -->
            {$LL.chat.emojiPicker.matching({ query: `\u2066:${typed.query}\u2069` })}
        </div>
        <div
            {id}
            bind:this={list}
            role="listbox"
            aria-label={$LL.chat.emojiPicker.title()}
            class="relative min-h-0 overflow-y-auto"
        >
            {#each rows as row, index (row.emoji.char)}
                <!-- svelte-ignore a11y-click-events-have-key-events -->
                <div
                    id="{id}-{index}"
                    role="option"
                    aria-selected={index === active}
                    tabindex="-1"
                    class="flex h-11 flex-none cursor-pointer items-center gap-3 rounded-xl px-2.5 text-[15px] text-white {index ===
                    active
                        ? 'bg-white/[.13]'
                        : ''}"
                    data-testid="emojiNameOption"
                    on:mousedown={keepFocus}
                    on:pointerdown={keepFocus}
                    on:mousemove={() => (active = index)}
                    on:click={() => pick(row)}
                >
                    <span class="w-[26px] flex-none text-center text-[21px] leading-none" aria-hidden="true">
                        {#if row.emoji.url}
                            <img class="mx-auto h-6 w-6 object-contain" src={row.emoji.url} alt="" />
                        {:else}
                            {withTone(row.emoji, $skinTone)}
                        {/if}
                    </span>
                    <bdi dir="ltr" class="min-w-0 truncate">:{row.name}:</bdi>
                    {#if row.emoji.url && $universeEmojis}
                        <bdi class="ms-auto max-w-[40%] flex-none truncate text-xs text-white/50">
                            {$universeEmojis.universeName}
                        </bdi>
                    {/if}
                </div>
            {/each}
        </div>
    </div>
{/if}

<style>
    .emoji-names {
        max-height: min(24.5rem, 45dvh);
        border-radius: 20px;
    }
</style>
