<script lang="ts">
    import { onDestroy, onMount, tick } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import { emoteMenuStore } from "../../Stores/EmoteStore";
    import { pickerWidthFor } from "../../Chat/Gif/GifLayout";
    import { outsideClick } from "../../Chat/Gif/GifOutsideClick";
    import type { Emoji, PickedEmoji, SkinTone } from "./emojiData";
    import { loadedEmojis, loadEmojis, searchEmojis, withTone } from "./emojiData";
    import { chooseSkinTone, frequentEmojis, importOldChoices, recordUse, skinTone } from "./emojiUsage";
    import { emojiNeighbour, layoutEmojiList, rowsBetween, sectionAt } from "./emojiLayout";
    import type { EmojiListLayout, EmojiListRow, EmojiMove, EmojiPosition, EmojiSection } from "./emojiLayout";
    import { EMOJI_FONT } from "./emojiSupport";
    import { asPanelEmoji, refreshStaleUniverseEmojis, universeEmojis } from "./customEmoji";
    import AddEmojiSheet from "./AddEmojiSheet.svelte";
    import {
        IconApple,
        IconBallFootball,
        IconBulb,
        IconCat,
        IconClock,
        IconFlag,
        IconHeart,
        IconMoodSmile,
        IconPlane,
        IconPlanet,
        IconPlus,
        IconSearch,
    } from "@wa-icons";

    export let onPick: (picked: PickedEmoji) => void = () => {};
    /** Called on "Esc", or with the click when someone clicks outside the picker. */
    export let onClose: (event?: Event) => void = () => {};
    /** A picker kept on the page while hidden (the chat's) is not showing: its clicks and keys are not about it. */
    export let isShown: () => boolean = () => true;
    /** The chat panel the picker sits on: it is as wide as that panel. Without one it has its own width. */
    export let anchor: HTMLElement | undefined = undefined;

    /** The categories, in the order shown: the emoji groups each holds, its title and its tab's picture. */
    const CATEGORIES = [
        { id: "smileysPeople", groups: [0, 1], icon: IconMoodSmile },
        { id: "animalsNature", groups: [3], icon: IconCat },
        { id: "foodDrink", groups: [4], icon: IconApple },
        { id: "travelPlaces", groups: [5], icon: IconPlane },
        { id: "activities", groups: [6], icon: IconBallFootball },
        { id: "objects", groups: [7], icon: IconBulb },
        { id: "symbols", groups: [8], icon: IconHeart },
        { id: "flags", groups: [9], icon: IconFlag },
    ] as const;
    const TONES: SkinTone[] = [0, 1, 2, 3, 4, 5];
    const HANDS = ["🖐️", "🖐🏻", "🖐🏼", "🖐🏽", "🖐🏾", "🖐🏿"];
    const TONE_NAMES = ["default", "light", "mediumLight", "medium", "mediumDark", "dark"] as const;
    /** How far above and below what is in view is drawn too, so a flick doesn't show empty rows. */
    const OVERSCAN = 160;

    // A phone's finger needs a bigger cell than a mouse.
    const coarse = window.matchMedia?.("(pointer: coarse)").matches ?? false;
    const wanted = coarse ? 40 : 36;
    const mountedAt = performance.now();

    let emojis: Emoji[] | undefined = loadedEmojis();
    let failed = false;
    let query = "";
    let frequent: Emoji[] = [];
    let pointed: Emoji | undefined;
    // The strip under the list shows the emoji pointed at, and the first one until then.
    $: preview = pointed ?? frequent[0];
    let toneOpen = false;
    let scroller: HTMLDivElement;
    let searchInput: HTMLInputElement;
    let toneButton: HTMLButtonElement;
    let root: HTMLDivElement;
    let scrollTop = 0;

    let anchorWidth = anchor?.getBoundingClientRect().width ?? 0;
    let windowWidth = window.innerWidth;
    $: width = Math.min(anchorWidth > 0 ? pickerWidthFor(anchorWidth) : 352, Math.max(0, windowWidth - 16));

    // The list's own size, once it is on the page. Until then it is worked out from the panel's width.
    let listWidth = 0;
    let listHeight = 320;
    $: innerWidth = listWidth > 0 ? listWidth : width - 20;
    $: columns = Math.max(6, Math.floor(innerWidth / wanted));
    $: cell = Math.floor(innerWidth / columns);

    // The universe's own come first, so they rank first in a search and can be among the often used
    $: universe = $universeEmojis;
    $: own = (universe?.emojis ?? []).map(asPanelEmoji);
    $: everything = emojis && [...own, ...emojis];
    $: showsUniverse = !!universe && (own.length > 0 || universe.canAdd);
    $: refreshFrequent(everything);
    let adding = false;

    $: results = everything && query.trim() !== "" ? searchEmojis(everything, query) : undefined;
    $: sections = sectionsFor(emojis, results, frequent, columns, $LL, own, showsUniverse ? universe : undefined);
    // Where the first category's tab is among the sections
    $: firstCategory = showsUniverse ? 2 : 1;
    $: list = layoutEmojiList(sections, columns, cell);
    $: [first, end] = rowsBetween(list.rows, scrollTop - OVERSCAN, scrollTop + listHeight + OVERSCAN);
    $: visibleRows = list.rows.slice(first, end);
    $: currentSection = results ? -1 : sectionAt(list.tops, scrollTop);

    // The one emoji the Tab key reaches: the last one moved to while it is drawn, else the first one in view.
    let active: EmojiPosition = { line: 0, column: 0 };
    $: tabbable = tabbableIn(visibleRows, list, active);

    function tabbableIn(rows: EmojiListRow[], layout: EmojiListLayout, wantedPosition: EmojiPosition): string {
        const drawn = rows.some((row) => row.kind === "emojis" && row.line === wantedPosition.line);
        if (drawn && wantedPosition.column < layout.lines[wantedPosition.line].emojis.length) {
            return `${wantedPosition.line}:${wantedPosition.column}`;
        }
        const inView = layout.lines.find((row) => row.top >= scrollTop);
        return inView ? `${inView.line}:0` : "0:0";
    }

    function sectionsFor(
        all: Emoji[] | undefined,
        found: Emoji[] | undefined,
        often: Emoji[],
        perRow: number,
        LLNow: typeof $LL,
        ownEmojis: Emoji[],
        ofUniverse: { universeName: string; canAdd: boolean } | undefined
    ): EmojiSection[] {
        if (!all) return [];
        const words = LLNow.chat.emojiPicker;
        if (found) return found.length > 0 ? [{ id: "results", title: words.results(), emojis: found }] : [];
        return [
            { id: "frequent", title: words.frequentlyUsed(), emojis: often.slice(0, perRow) },
            ...(ofUniverse
                ? [{ id: "universe", title: ofUniverse.universeName, emojis: ownEmojis, addable: ofUniverse.canAdd }]
                : []),
            ...CATEGORIES.map((category) => ({
                id: category.id,
                title: words.groups[category.id](),
                emojis: all.filter((emoji) => (category.groups as readonly number[]).includes(emoji.group)),
            })),
        ];
    }

    function refreshFrequent(from: Emoji[] | undefined) {
        if (from) frequent = frequentEmojis(from, 16);
    }

    function load() {
        failed = false;
        Promise.all([loadEmojis(), importOldChoices().catch((error) => console.warn(error))])
            .then(([all]) => {
                // After the choices brought over from the picker before, so that they count among the often used
                emojis = all;
            })
            .catch((error) => {
                console.error(error);
                failed = true;
            });
    }

    load();
    refreshStaleUniverseEmojis();

    function scrollTo(top: number) {
        if (!scroller) return;
        scroller.scrollTop = top;
        scrollTop = scroller.scrollTop;
    }

    function onSearch() {
        scrollTo(0);
        active = { line: 0, column: 0 };
    }

    function showSection(index: number) {
        if (query !== "") {
            query = "";
        }
        // The list may have just changed from results back to the categories.
        tick()
            .then(() => {
                scrollTo(list.tops[index] ?? 0);
                const line = list.lines.find((row) => row.section === index)?.line ?? 0;
                active = { line, column: 0 };
            })
            .catch((error) => console.error(error));
    }

    function pick(emoji: Emoji) {
        recordUse(emoji.char);
        onPick({ emoji: withTone(emoji, $skinTone), name: emoji.label });
    }

    function emojiAt(target: EventTarget | null): { emoji: Emoji; position: EmojiPosition } | undefined {
        const button = target instanceof Element ? target.closest<HTMLElement>("[data-pos]") : null;
        if (!button?.dataset.pos) return undefined;
        const [line, column] = button.dataset.pos.split(":").map(Number);
        const emoji = list.lines[line]?.emojis[column];
        return emoji && { emoji, position: { line, column } };
    }

    function onListClick(event: MouseEvent) {
        const at = emojiAt(event.target);
        if (at) pick(at.emoji);
    }

    function onListPoint(event: Event) {
        const at = emojiAt(event.target);
        if (at) pointed = at.emoji;
    }

    function onListKey(event: KeyboardEvent) {
        const at = emojiAt(event.target);
        if (!at) return;
        const rtl = getComputedStyle(scroller).direction === "rtl";
        const moves: Record<string, EmojiMove> = {
            ArrowLeft: rtl ? "right" : "left",
            ArrowRight: rtl ? "left" : "right",
            ArrowUp: "up",
            ArrowDown: "down",
            Home: "rowStart",
            End: "rowEnd",
        };
        const move = moves[event.key];
        if (!move) return;
        event.preventDefault();
        const next = emojiNeighbour(list.lines, at.position, move);
        if (next === "search") searchInput.focus();
        else if (next) focusEmoji(next);
    }

    function focusEmoji(position: EmojiPosition) {
        const row = list.lines[position.line];
        if (!row) return;
        active = position;
        if (row.top < scroller.scrollTop) scrollTo(row.top);
        else if (row.top + row.height > scroller.scrollTop + listHeight) scrollTo(row.top + row.height - listHeight);
        tick()
            .then(() =>
                scroller
                    .querySelector<HTMLElement>(`[data-pos="${position.line}:${position.column}"]`)
                    ?.focus({ preventScroll: true })
            )
            .catch((error) => console.error(error));
    }

    function onSearchKey(event: KeyboardEvent) {
        if (event.isComposing) return;
        if (event.key === "ArrowDown") {
            event.preventDefault();
            focusEmoji({ line: 0, column: 0 });
        } else if (event.key === "Enter") {
            event.preventDefault();
            if (results?.[0]) pick(results[0]);
        }
    }

    function onTabKey(event: KeyboardEvent) {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const tabs = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("[role=tab]")];
        const rtl = getComputedStyle(root).direction === "rtl";
        const step = (event.key === "ArrowRight") !== rtl ? 1 : -1;
        const index = tabs.indexOf(event.target as HTMLElement);
        tabs[(index + step + tabs.length) % tabs.length]?.focus();
    }

    function openTones() {
        toneOpen = !toneOpen;
        if (!toneOpen) return;
        tick()
            .then(() => root.querySelector<HTMLElement>("[role=option][aria-selected=true]")?.focus())
            .catch((error) => console.error(error));
    }

    function setTone(tone: SkinTone) {
        chooseSkinTone(tone);
        toneOpen = false;
        toneButton.focus();
    }

    function onToneKey(event: KeyboardEvent) {
        const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const options = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("[role=option]")];
        const index = options.indexOf(event.target as HTMLElement);
        options[(index + step + options.length) % options.length]?.focus();
    }

    function added(name: string) {
        adding = false;
        query = "";
        // To the universe's section, where it now is
        tick()
            .then(() => showSection(1))
            .then(() => (pointed = own.find((emoji) => emoji.names[0] === name)))
            .catch((error) => console.error(error));
    }

    function close(event?: Event) {
        // Opened again, the panel starts on its list
        adding = false;
        if (!isShown()) return;
        emoteMenuStore.closeEmoteMenu();
        onClose(event);
    }

    function onOutside(event: Event) {
        // The click that opened the picker can still be on its way to the page when the picker is already there.
        if (event.timeStamp > mountedAt) close(event);
    }

    function onWindowKey(event: KeyboardEvent) {
        if (event.key !== "Escape" || !isShown()) return;
        if (adding) {
            adding = false;
            return;
        }
        if (toneOpen) {
            toneOpen = false;
            toneButton.focus();
            return;
        }
        close();
    }

    /** Follows the size of the list and of the chat panel. */
    function follow(node: HTMLElement) {
        const measure = () => {
            // A hidden picker has no size: it keeps the one it had.
            if (node.clientWidth === 0) {
                listWidth = 0;
                return;
            }
            // Shown again after being hidden: what was picked since is now among the often used.
            if (listWidth === 0) {
                refreshFrequent(everything);
                refreshStaleUniverseEmojis();
                node.scrollTop = scrollTop;
            }
            listWidth = node.clientWidth - 8;
            listHeight = node.clientHeight;
            if (anchor) anchorWidth = anchor.getBoundingClientRect().width;
        };
        measure();
        if (typeof ResizeObserver === "undefined") return {};
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        if (anchor) observer.observe(anchor);
        return { destroy: () => observer.disconnect() };
    }

    onMount(() => {
        // Closed again while its code was still loading: it mounts hidden, and must not hold the game's keys.
        if (isShown()) emoteMenuStore.openEmoteMenu();
    });

    onDestroy(() => {
        if (isShown()) emoteMenuStore.closeEmoteMenu();
    });
</script>

<svelte:window bind:innerWidth={windowWidth} on:keydown={onWindowKey} />

<div
    class="ep u-surface pointer-events-auto"
    style="width: {width}px; --emoji-font: {EMOJI_FONT}"
    data-testid="emojiPicker"
    data-emoji-picker
    role="dialog"
    aria-label={$LL.chat.emojiPicker.title()}
    bind:this={root}
    use:outsideClick={onOutside}
>
    {#if adding && universe}
        <AddEmojiSheet universeName={universe.universeName} onAdded={added} onCancel={() => (adding = false)} />
    {:else}
        <div class="ep-search-row">
            <label class="ep-search">
                <IconSearch font-size={18} />
                <input
                    bind:this={searchInput}
                    bind:value={query}
                    type="text"
                    inputmode="search"
                    enterkeyhint="search"
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    placeholder={$LL.chat.emojiPicker.search()}
                    aria-label={$LL.chat.emojiPicker.search()}
                    data-testid="emojiPickerSearch"
                    on:input={onSearch}
                    on:keydown={onSearchKey}
                />
            </label>
            <button
                type="button"
                class="ep-tone-button"
                bind:this={toneButton}
                aria-label={$LL.chat.emojiPicker.skinTone()}
                title={$LL.chat.emojiPicker.skinTone()}
                aria-haspopup="listbox"
                aria-expanded={toneOpen}
                data-testid="emojiSkinTone"
                on:click={openTones}>{HANDS[$skinTone]}</button
            >
            {#if toneOpen}
                <!-- svelte-ignore a11y-interactive-supports-focus -->
                <div
                    class="ep-tones u-surface"
                    role="listbox"
                    aria-label={$LL.chat.emojiPicker.skinTone()}
                    on:keydown={onToneKey}
                >
                    {#each TONES as tone (tone)}
                        <button
                            type="button"
                            role="option"
                            aria-selected={$skinTone === tone}
                            aria-label={$LL.chat.emojiPicker.skinTones[TONE_NAMES[tone]]()}
                            title={$LL.chat.emojiPicker.skinTones[TONE_NAMES[tone]]()}
                            data-testid="emojiSkinTone-{tone}"
                            on:click={() => setTone(tone)}>{HANDS[tone]}</button
                        >
                    {/each}
                </div>
            {/if}
        </div>

        <!-- svelte-ignore a11y-interactive-supports-focus -->
        <div class="ep-tabs" role="tablist" aria-label={$LL.chat.emojiPicker.title()} on:keydown={onTabKey}>
            <button
                type="button"
                role="tab"
                class:ep-on={currentSection === 0}
                aria-selected={currentSection === 0}
                tabindex={currentSection <= 0 ? 0 : -1}
                aria-label={$LL.chat.emojiPicker.frequentlyUsed()}
                title={$LL.chat.emojiPicker.frequentlyUsed()}
                on:click={() => showSection(0)}><IconClock font-size={20} /></button
            >
            {#if showsUniverse && universe}
                <button
                    type="button"
                    role="tab"
                    class:ep-on={currentSection === 1}
                    aria-selected={currentSection === 1}
                    tabindex={currentSection === 1 ? 0 : -1}
                    aria-label={universe.universeName}
                    title={universe.universeName}
                    data-testid="emojiTab-universe"
                    on:click={() => showSection(1)}><IconPlanet font-size={20} /></button
                >
            {/if}
            {#each CATEGORIES as category, index (category.id)}
                <button
                    type="button"
                    role="tab"
                    class:ep-on={currentSection === index + firstCategory}
                    aria-selected={currentSection === index + firstCategory}
                    tabindex={currentSection === index + firstCategory ? 0 : -1}
                    aria-label={$LL.chat.emojiPicker.groups[category.id]()}
                    title={$LL.chat.emojiPicker.groups[category.id]()}
                    data-testid="emojiTab-{category.id}"
                    on:click={() => showSection(index + firstCategory)}
                    ><svelte:component this={category.icon} font-size={20} /></button
                >
            {/each}
        </div>

        <!-- svelte-ignore a11y-no-static-element-interactions a11y-mouse-events-have-key-events -->
        <div
            class="ep-scroller"
            bind:this={scroller}
            use:follow
            on:scroll={() => (scrollTop = scroller.scrollTop)}
            on:click={onListClick}
            on:pointerover={onListPoint}
            on:focusin={onListPoint}
            on:keydown={onListKey}
        >
            {#if !emojis}
                <div class="ep-state" role="status">
                    {#if failed}
                        <span>{$LL.chat.emojiPicker.loadError()}</span>
                        <button type="button" class="ep-retry" on:click|stopPropagation={load}
                            >{$LL.chat.emojiPicker.retry()}</button
                        >
                    {:else}
                        <span>{$LL.chat.emojiPicker.loading()}</span>
                    {/if}
                </div>
            {:else if results && results.length === 0}
                <div class="ep-state" role="status">{$LL.chat.emojiPicker.noResults()}</div>
            {:else}
                <div
                    class="ep-list"
                    role="menu"
                    aria-label={$LL.chat.emojiPicker.title()}
                    style="height: {list.height}px"
                >
                    {#each visibleRows as row (row.key)}
                        {#if row.kind === "heading"}
                            <div class="ep-heading" role="presentation" style="top: {row.top}px">
                                <span class="ep-heading-words">{row.title}</span>
                                {#if row.addable}
                                    <button
                                        type="button"
                                        class="ep-add"
                                        data-testid="emojiAdd"
                                        on:click|stopPropagation={() => (adding = true)}
                                        ><IconPlus font-size={14} />{$LL.chat.emojiPicker.addEmoji()}</button
                                    >
                                {/if}
                            </div>
                        {:else}
                            <div
                                class="ep-row"
                                role="presentation"
                                style="top: {row.top}px; height: {row.height}px; grid-template-columns: repeat({columns}, 1fr)"
                            >
                                {#each row.emojis as emoji, column (emoji.char)}
                                    <button
                                        type="button"
                                        class="ep-emoji"
                                        role="menuitem"
                                        tabindex={tabbable === `${row.line}:${column}` ? 0 : -1}
                                        aria-label={emoji.label}
                                        title=":{emoji.names[0]}:"
                                        data-pos="{row.line}:{column}"
                                        >{#if emoji.url}<img class="ep-own" src={emoji.url} alt="" />{:else}{withTone(
                                                emoji,
                                                $skinTone
                                            )}{/if}</button
                                    >
                                {/each}
                            </div>
                        {/if}
                    {/each}
                </div>
            {/if}
        </div>

        {#if !coarse}
            <div class="ep-footer" aria-hidden="true">
                {#if preview}
                    <span class="ep-big"
                        >{#if preview.url}<img class="ep-own" src={preview.url} alt="" />{:else}{withTone(
                                preview,
                                $skinTone
                            )}{/if}</span
                    >
                    <span class="ep-name">:{preview.names[0]}:</span>
                {/if}
            </div>
        {/if}
    {/if}
</div>

<style>
    /* Tall enough for several rows, and part of the screen on a phone so the chat stays in view. */
    .ep {
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        gap: 6px;
        height: min(420px, 60vh);
        min-height: 240px;
        padding: 10px 10px 0;
        border-radius: 20px;
        overflow: hidden;
        color: white;
    }
    .ep button {
        box-sizing: border-box;
        margin: 0;
        padding: 0;
        border: 0;
        background: transparent;
        box-shadow: none;
        color: inherit;
        cursor: pointer;
    }
    .ep-search-row {
        position: relative;
        display: flex;
        align-items: center;
        gap: 6px;
        flex: none;
    }
    .ep-search {
        box-sizing: border-box;
        display: flex;
        flex: 1;
        align-items: center;
        gap: 8px;
        min-width: 0;
        height: 42px;
        margin: 0;
        padding: 0 12px;
        border-radius: 9999px;
        background: rgba(255, 255, 255, 0.08);
        border: 2px solid transparent;
        color: rgba(255, 255, 255, 0.7);
    }
    .ep-search:focus-within {
        border-color: rgba(167, 139, 250, 0.9);
    }
    .ep-search input {
        flex: 1;
        min-width: 0;
        margin: 0;
        padding: 0;
        border: 0;
        outline: none;
        box-shadow: none;
        background: transparent;
        color: white;
        /* 16px: a phone does not zoom in when the search box is tapped. */
        font-size: 16px;
    }
    .ep-search input::placeholder {
        color: rgba(255, 255, 255, 0.55);
    }
    .ep .ep-tone-button {
        flex: none;
        width: 40px;
        height: 40px;
        border-radius: 9999px;
        font-size: 20px;
        font-family: var(--emoji-font);
    }
    .ep-tones {
        position: absolute;
        z-index: 2;
        inset-inline-end: 0;
        top: 44px;
        display: flex;
        gap: 2px;
        padding: 4px;
        border-radius: 14px;
    }
    .ep .ep-tones button {
        width: 36px;
        height: 36px;
        border-radius: 10px;
        font-size: 22px;
        font-family: var(--emoji-font);
    }
    .ep .ep-tones button[aria-selected="true"] {
        background: rgba(255, 255, 255, 0.16);
    }
    .ep-tabs {
        display: flex;
        flex: none;
        border-bottom: 1px solid rgba(255, 255, 255, 0.09);
    }
    .ep .ep-tabs button {
        display: grid;
        flex: 1;
        place-items: center;
        min-width: 0;
        height: 36px;
        color: rgba(255, 255, 255, 0.55);
        border-bottom: 2px solid transparent;
        margin-bottom: -1px;
    }
    .ep .ep-tabs button.ep-on {
        color: white;
        border-color: #8b5cf6;
    }
    .ep-scroller {
        position: relative;
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        margin: 0 -4px;
        scrollbar-width: thin;
        scrollbar-color: rgba(255, 255, 255, 0.25) transparent;
    }
    .ep-list {
        position: relative;
    }
    .ep-heading {
        position: absolute;
        left: 8px;
        right: 8px;
        height: 32px;
        display: flex;
        align-items: center;
        font-size: 12px;
        font-weight: 700;
        color: rgba(255, 255, 255, 0.65);
    }
    .ep-heading-words {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .ep .ep-add {
        display: inline-flex;
        flex: none;
        align-items: center;
        gap: 4px;
        height: 26px;
        margin-inline-start: auto;
        padding: 0 10px;
        border-radius: 9999px;
        background: rgba(255, 255, 255, 0.1);
        color: white;
        font-size: 12px;
        font-weight: 600;
    }
    img.ep-own {
        width: 26px;
        height: 26px;
        object-fit: contain;
    }
    .ep-row {
        position: absolute;
        left: 4px;
        right: 4px;
        display: grid;
        contain: layout style;
    }
    .ep .ep-emoji {
        display: grid;
        place-items: center;
        min-width: 0;
        height: 100%;
        font-size: 25px;
        line-height: 1;
        border-radius: 10px;
        font-family: var(--emoji-font);
    }
    .ep .ep-emoji:hover,
    .ep .ep-emoji:focus-visible {
        background: rgba(255, 255, 255, 0.12);
    }
    .ep .ep-emoji:active {
        transform: scale(0.88);
    }
    .ep-footer {
        display: flex;
        flex: none;
        align-items: center;
        gap: 10px;
        height: 44px;
        margin: 0 -10px;
        padding: 0 14px;
        border-top: 1px solid rgba(255, 255, 255, 0.09);
        font-size: 14px;
        font-weight: 600;
        overflow: hidden;
        white-space: nowrap;
    }
    .ep-footer .ep-big {
        font-size: 26px;
        line-height: 1;
        font-family: var(--emoji-font);
    }
    .ep-footer .ep-name {
        overflow: hidden;
        text-overflow: ellipsis;
        direction: ltr;
    }
    .ep-state {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
        padding: 36px 10px;
        text-align: center;
        color: rgba(255, 255, 255, 0.6);
    }
    .ep .ep-retry {
        height: 32px;
        padding: 0 14px;
        border-radius: 9999px;
        background: rgba(255, 255, 255, 0.12);
        color: white;
    }
</style>
