<script lang="ts">
    // Where a Brick's computer screen opens (Watch, game #2000). On a phone, or when the chat takes the width, it covers the
    // chat panel. On a computer it is a window beside the chat, so the chat stays in view and the screen has room: the same
    // as the mock (desktop pictures c-d-watch and c-d-control). It reads where the chat is, and follows it when the window changes.
    // On a phone it fills the whole window edge to edge, whatever width the chat panel has (game #2172, mock approved 16 Dec): Restore
    // draws it inside the chat panel again and Expand fills the window again.
    import { onDestroy, onMount, tick } from "svelte";
    import { brickScreenStore, closeBrickScreen } from "./BrickScreenStore";
    import BrickScreen from "./BrickScreen.svelte";

    /** From this width the screen can sit beside the chat. */
    const BESIDE_FROM_PX = 1024;
    /** The chat is a side panel, not the whole window, when it takes less than this share of the width. */
    const PANEL_SHARE = 0.6;
    const GAP_PX = 16;
    /** Under the bar at the top of the game, as the mock has it. */
    const TOP_PX = 76;

    let beside: { start: number } | undefined;
    /** The window is narrower than the width a screen can sit beside the chat from: a phone, or a tablet held upright. */
    let narrow = false;
    /** The person tapped Restore: the screen sits in the chat panel until Watch closes. Each Watch opens full width again. */
    let restored = false;
    $: if (!$brickScreenStore) restored = false;
    $: layout = beside ? "beside" : narrow && !restored ? "full" : "over";
    let resizeFrame: number | undefined;

    function place() {
        resizeFrame = undefined;
        const width = document.documentElement.clientWidth;
        narrow = width < BESIDE_FROM_PX;
        const chat = document.getElementById("chat");
        if (!chat || width < BESIDE_FROM_PX) {
            beside = undefined;
            return;
        }
        const box = chat.getBoundingClientRect();
        const rtl = document.documentElement.dir === "rtl";
        if (box.width === 0 || box.width > width * PANEL_SHARE) {
            beside = undefined;
            return;
        }
        beside = { start: rtl ? width - box.left + GAP_PX : box.right + GAP_PX };
    }

    function schedule() {
        if (resizeFrame === undefined) resizeFrame = requestAnimationFrame(place);
    }

    // Opened or closed: look again where the chat is
    $: if ($brickScreenStore) schedule();

    // Closing the screen gives the keyboard back to the chat (#2252): to what had it when the screen opened (Watch), or to the chat itself when that is gone
    // (the job ended, so its button did too). Nothing is taken from a person who has already put the keyboard somewhere else.
    let opener: HTMLElement | undefined;
    let wasOpen = false;
    $: syncFocus(!!$brickScreenStore);
    function syncFocus(open: boolean) {
        if (open === wasOpen) return;
        wasOpen = open;
        if (open) {
            const active = document.activeElement;
            opener = active instanceof HTMLElement && active !== document.body ? active : undefined;
            return;
        }
        const back = opener;
        opener = undefined;
        void tick().then(() => giveFocusBack(back));
    }
    let focusTimer: ReturnType<typeof setTimeout> | undefined;
    /** How long to wait for a question that was open over the screen to finish leaving: 40 looks, 50 ms apart. */
    const SHEET_LOOKS = 40;
    /** Set when the host itself goes (the chat closed around it): a keyboard that was waiting to be given back is not moved after that. */
    let destroyed = false;
    function giveFocusBack(back: HTMLElement | undefined, looks = 0) {
        if (destroyed) return;
        const active = document.activeElement;
        if (active && active !== document.body) {
            // The keyboard sits in a question that was open over the screen (Stop all, pending) while it fades out. When it is gone it hands the keyboard to the
            // screen's own button, which is gone too, and the keyboard falls to the page: wait for it to leave, then look again
            const sheet = active.closest('[aria-modal="true"]');
            if (sheet?.isConnected && looks < SHEET_LOOKS) {
                if (focusTimer !== undefined) clearTimeout(focusTimer);
                focusTimer = setTimeout(() => giveFocusBack(back, looks + 1), 50);
            }
            return;
        }
        if (back?.isConnected && !(back as HTMLButtonElement).disabled) {
            back.focus();
            if (document.activeElement === back) return;
        }
        const chat = document.getElementById("chat");
        if (!chat) return;
        if (!chat.hasAttribute("tabindex")) chat.setAttribute("tabindex", "-1");
        chat.focus({ preventScroll: true });
    }

    onMount(() => {
        place();
        window.addEventListener("resize", schedule);
    });
    onDestroy(() => {
        destroyed = true;
        window.removeEventListener("resize", schedule);
        if (resizeFrame !== undefined) cancelAnimationFrame(resizeFrame);
        if (focusTimer !== undefined) clearTimeout(focusTimer);
    });

    // One window for both layouts. When the width changes it is moved, not rebuilt, so a Stop still on its way (and the jobs it named)
    // belongs to the same Watch and can still close it (#2252). Beside the chat, or full width on a phone, it sits at the page's top
    // level, so nothing in the chat (a slide, a transform, the panel's width) holds it in; otherwise it stays where it was drawn, over the chat. It is taken off the page again when the
    // host goes, which can be the chat closing around it, where nothing else would remove a window that was moved out.
    function seat(box: HTMLElement, aside: boolean) {
        const home = document.createComment("brick-screen");
        box.before(home);
        function put(toBody: boolean) {
            const active = document.activeElement;
            const held = active instanceof HTMLElement && box.contains(active) ? active : undefined;
            if (toBody) {
                if (box.parentElement !== document.body) document.body.appendChild(box);
            } else if (box.previousSibling !== home && home.parentNode) {
                home.after(box);
            }
            // Moving a box drops the keyboard to the page: give it back to what had it
            if (held && held.isConnected && document.activeElement !== held) held.focus({ preventScroll: true });
        }
        put(aside);
        return {
            update: put,
            destroy() {
                box.remove();
                home.remove();
            },
        };
    }
</script>

{#if $brickScreenStore}
    {#key $brickScreenStore.id}
        <div
            use:seat={layout !== "over"}
            class="bsh"
            class:beside={layout === "beside"}
            class:full={layout === "full"}
            class:over={layout === "over"}
            style={beside
                ? `inset-inline-start: ${beside.start}px; inset-inline-end: ${GAP_PX}px; top: ${TOP_PX}px; bottom: ${GAP_PX}px;`
                : undefined}
            data-testid="brickScreenHost"
        >
            <BrickScreen
                brick={$brickScreenStore}
                onClose={closeBrickScreen}
                expansion={narrow ? { expanded: layout === "full", toggle: () => (restored = !restored) } : undefined}
            />
        </div>
    {/key}
{/if}

<style>
    .bsh {
        display: flex;
        flex-direction: column;
        background: linear-gradient(160deg, rgb(31 28 47), rgb(var(--u-ink)));
    }
    .over {
        position: absolute;
        inset: 0;
        z-index: 60;
    }
    /* A phone: the whole window, edge to edge, under the status bar and the home bar. The screen itself loses the header's side margin. */
    .full {
        position: fixed;
        inset: 0;
        z-index: 2000;
        padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom)
            env(safe-area-inset-left);
    }
    .full :global(.bs-screen) {
        margin-inline: -12px;
        border-radius: 0;
    }
    .beside {
        position: fixed;
        z-index: 2000;
        border-radius: 18px;
        overflow: hidden;
        box-shadow: inset 0 0 0 1px rgb(134 41 252 / 0.28), 0 18px 48px -18px rgb(0 0 0 / 0.7);
    }
</style>
