<script lang="ts" context="module">
    const picker = () => import("../EmojiPicker/EmojiPicker.svelte");

    /** Gets the panel's code and emoji list ready before anyone asks for it, so the first press opens at once. */
    export function warmEmojiPicker(): void {
        const warm = () => {
            picker().catch((error) => console.warn(error));
            loadEmojis().catch((error) => console.warn(error));
        };
        if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(warm, { timeout: 2000 });
        else setTimeout(warm, 200);
    }
</script>

<script lang="ts">
    import Lazy from "../Lazy.svelte";
    import { loadEmojis } from "../EmojiPicker/emojiData";
    import type { PickedEmoji } from "../EmojiPicker/emojiData";

    export let onPick: (picked: PickedEmoji) => void = () => {};
    export let onClose: (event?: Event) => void = () => {};
    export let isShown: () => boolean = () => true;
    export let anchor: HTMLElement | undefined = undefined;

    // Pressed before the list was warmed: it is fetched beside the panel's code, not after it. A failure is left to
    // the panel, which says so and offers to try again.
    loadEmojis().catch((error) => console.warn(error));
</script>

<Lazy when={true} component={picker} {onPick} {onClose} {isShown} {anchor} />
