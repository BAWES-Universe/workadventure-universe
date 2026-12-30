<script lang="ts">
    import { createEventDispatcher, onDestroy } from "svelte";
    import type { ChatMessageReaction } from "../../Connection/ChatConnection";
    import LL from "../../../../i18n/i18n-svelte";
    import { emojiNames, loadEmojiNames, typedName } from "../../../Components/EmojiPicker/standardEmoji";
    import { customEmojiName, sharedEmoji } from "../../../../common/CustomEmoji";
    import { emojiIsFromHere, universeEmojis, universeEmojisByName } from "../../../Components/EmojiPicker/customEmoji";
    import EmojiGlyph from "../../../Components/EmojiPicker/EmojiGlyph.svelte";
    import { LONG_PRESS_MS } from "./MessageActions/messageGestures";

    export let reaction: ChatMessageReaction;

    const dispatch = createEventDispatcher<{
        showWho: {
            text: string;
            name: string;
            chip: HTMLElement;
            picture?: string;
            char?: string;
            whileHovered: boolean;
        };
        hideWho: void;
    }>();

    // The message swaps in a fresh reaction object when the reactions change: follow the current one.
    $: ({ reacted, key, users } = reaction);

    // One chip for a name: its picture only when everyone on it meant this universe's emoji
    $: elsewhere =
        !reaction.universeEmoji &&
        customEmojiName(key) !== undefined &&
        Array.from($users.values()).some((user) => !emojiIsFromHere(user.emoji, $universeEmojis));

    // From another universe it is drawn from the copy the reaction carries, when everyone on it meant the same one.
    // One of this universe that is gone reads as its name, copy or not.
    $: meant = elsewhere ? sharedEmoji(Array.from($users.values(), (user) => user.emoji)) : undefined;
    $: holdCopy(meant && meant.universeId !== $universeEmojis?.universeId ? meant.mxc : undefined);

    let copy: string | undefined;
    let heldMxc: string | undefined;
    let release: (() => void) | undefined;

    function holdCopy(mxc: string | undefined) {
        if (mxc === heldMxc) return;
        release?.();
        heldMxc = mxc;
        copy = undefined;
        const hold = mxc ? reaction.holdPicture?.(mxc) : undefined;
        release = hold?.release;
        hold?.url
            .then((url) => {
                if (heldMxc === mxc) copy = url;
            })
            .catch((error) => console.warn(error));
    }

    onDestroy(() => {
        release?.();
        clearTimeout(holdTimer);
        wanted++;
    });

    $: names = Array.from($users.values())
        .map((user) => user.username)
        .filter((name): name is string => !!name)
        .join(", ");
    $: whoReacted =
        customEmojiName(key) === undefined
            ? $LL.chat.messageActions.reactedBy({ emoji: key, names })
            : $LL.chat.messageActions.reactedByName({ emoji: key, names });

    $: name = customEmojiName(key);
    // The picture the chip is drawn with, for the box that says who reacted
    $: picture = name ? (elsewhere ? copy : $universeEmojisByName.get(name)?.url) : undefined;
    /** The box beside the emoji shown large: its ":name:", then who reacted with it. */
    function whoBox() {
        const text = $LL.chat.emojiCard.reactedBy({ names });
        if (name) return { text, name: key, picture };
        return { text, name: typedName($emojiNames, key), char: key };
    }

    // Nobody left on it: its box goes with it
    $: if ($users.size === 0) dispatch("hideWho");

    // Holding a chip on a phone shows who reacted (the reactions bar draws it, outside its scrolling row); a mouse
    // gets it by resting on the chip.
    let chip: HTMLButtonElement;
    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    let held = false;

    // Which hold or rest the box was last asked for by: one that has ended since shows nothing
    let wanted = 0;

    /** Shows the box, once the names standard emojis are typed by are here. */
    function showBox(whileHovered: boolean) {
        const mine = wanted;
        const show = () => {
            if (mine === wanted) dispatch("showWho", { ...whoBox(), chip, whileHovered });
        };
        if (name) show();
        else loadEmojiNames().then(show).catch(console.warn);
    }

    function onPointerDown(event: PointerEvent) {
        if (event.pointerType === "mouse") return;
        held = false;
        cancelHold();
        if (!name) loadEmojiNames().catch(console.warn);
        holdTimer = setTimeout(() => {
            held = true;
            showBox(false);
        }, LONG_PRESS_MS);
    }

    const HOVER_MS = 300;

    function onPointerEnter(event: PointerEvent) {
        if (event.pointerType !== "mouse") return;
        cancelHold();
        if (!name) loadEmojiNames().catch(console.warn);
        holdTimer = setTimeout(() => showBox(true), HOVER_MS);
    }

    function onPointerLeave(event: PointerEvent) {
        cancelHold();
        // A finger "leaves" as it lifts, and the box it asked for stays
        if (event.pointerType !== "mouse") return;
        wanted++;
        dispatch("hideWho");
    }

    function cancelHold() {
        clearTimeout(holdTimer);
    }

    function onClick() {
        if (held) {
            held = false;
            return;
        }
        reaction.react();
    }
</script>

{#if $users.size > 0}
    <button
        bind:this={chip}
        on:click|stopPropagation={onClick}
        on:pointerdown|stopPropagation={onPointerDown}
        on:pointerup={cancelHold}
        on:pointercancel={cancelHold}
        on:pointerenter={onPointerEnter}
        on:pointerleave={onPointerLeave}
        on:contextmenu|preventDefault|stopPropagation
        class="reaction"
        class:reacted={$reacted}
        aria-label={whoReacted}
        aria-pressed={$reacted}
        data-testid={`${key}_reactionButton`}
    >
        <span class="emoji">
            <EmojiGlyph value={key} asName={elsewhere} src={copy} on:error={() => (copy = undefined)} />
        </span>
        <span class="count">{$users.size}</span>
    </button>
{/if}

<style lang="scss">
    @keyframes fall-in {
        0% {
            opacity: 0;
            transform: translateY(12px) scale(0.6);
        }
        60% {
            transform: translateY(0) scale(1.15);
        }
        100% {
            opacity: 1;
            transform: translateY(0) scale(1);
        }
    }

    .reaction {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        height: 24px;
        padding: 0 8px;
        border-radius: 9999px;
        font-size: 12px;
        line-height: 1;
        color: #fff;
        white-space: nowrap;
        background: rgb(28 26 40 / 0.95);
        border: 1px solid rgb(255 255 255 / 0.1);
        animation: fall-in 0.35s cubic-bezier(0.6, 0.02, 0.53, 1.33);
        -webkit-touch-callout: none;
        user-select: none;
    }

    .reaction:hover,
    .reaction:focus-visible {
        border-color: rgb(255 255 255 / 0.25);
        outline: none;
    }

    .reaction.reacted {
        background: rgb(134 41 252 / 0.28);
        border-color: rgb(167 139 250 / 0.5);
    }

    .count {
        font-variant-numeric: tabular-nums;
    }

    .reaction.reacted .count {
        font-weight: 700;
    }

    @media (prefers-reduced-motion: reduce) {
        .reaction {
            animation: none;
        }
    }
</style>
