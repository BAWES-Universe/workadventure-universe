<script lang="ts">
    // Where a Brick's computer screen opens (Watch, game #2000). On a phone, or when the chat takes the width, it covers the
    // chat panel. On a computer it is a window beside the chat, so the chat stays in view and the screen has room: the same
    // as the mock (desktop pictures c-d-watch and c-d-control). It reads where the chat is, and follows it when the window changes.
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
    let resizeFrame: number | undefined;

    function place() {
        resizeFrame = undefined;
        const width = document.documentElement.clientWidth;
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
    function giveFocusBack(back: HTMLElement | undefined) {
        const active = document.activeElement;
        if (active && active !== document.body) return;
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
        window.removeEventListener("resize", schedule);
        if (resizeFrame !== undefined) cancelAnimationFrame(resizeFrame);
    });

    // One window for both layouts. When the width changes it is moved, not rebuilt, so a Stop still on its way (and the jobs it named)
    // belongs to the same Watch and can still close it (#2252). Beside the chat it sits at the page's top level, so nothing in the chat
    // (a slide, a transform) holds it in; otherwise it stays where it was drawn, over the chat. It is taken off the page again when the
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
            use:seat={!!beside}
            class="bsh"
            class:beside={!!beside}
            class:over={!beside}
            style={beside
                ? `inset-inline-start: ${beside.start}px; inset-inline-end: ${GAP_PX}px; top: ${TOP_PX}px; bottom: ${GAP_PX}px;`
                : undefined}
            data-testid="brickScreenHost"
        >
            <BrickScreen brick={$brickScreenStore} onClose={closeBrickScreen} />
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
    .beside {
        position: fixed;
        z-index: 2000;
        border-radius: 18px;
        overflow: hidden;
        box-shadow: inset 0 0 0 1px rgb(134 41 252 / 0.28), 0 18px 48px -18px rgb(0 0 0 / 0.7);
    }
</style>
