<script lang="ts">
    import { locale } from "../../../i18n/i18n-svelte";
    import { accessFor } from "./CallDoorAccess";
    import { callTarget } from "./CallDoorRules";
    import { doorWords } from "./CallDoorWords";
    import { startCall } from "./PrivateCallStore";
    import { IconPhoneCall } from "@wa-icons";

    export let target: string;
    export let name: string;
    export let row = false;

    // Only ask for the rows actually in view. The small marker stays in place while access is unknown.
    let visible = false;
    function watch(node: HTMLElement) {
        if (typeof IntersectionObserver === "undefined") {
            visible = true;
            return;
        }
        const observer = new IntersectionObserver(([entry]) => (visible = entry.isIntersecting));
        observer.observe(node);
        return { destroy: () => observer.disconnect() };
    }

    $: access = accessFor(!row || visible ? target : undefined);
    $: uuid = callTarget($access.check, false);
    $: words = doorWords($locale);
</script>

{#if row}<span class="marker" use:watch aria-hidden="true" />{/if}
{#if uuid}
    <button
        type="button"
        class:row
        data-testid={row ? "friend-call" : "direct-chat-call"}
        aria-label={words.callPerson(name)}
        title={words.call}
        on:click|stopPropagation={() => uuid && startCall(target)}
    >
        <IconPhoneCall font-size="20" aria-hidden="true" />
    </button>
{/if}

<style>
    .marker {
        width: 1px;
        height: 1px;
        margin-inline-end: -5px;
    }
    button {
        display: grid;
        place-items: center;
        flex: none;
        width: 44px;
        height: 44px;
        border: 0;
        margin: 0;
        padding: 0;
        border-radius: 50%;
        background: transparent;
        color: #fff;
    }
    button.row {
        border-radius: 8px;
        background: rgb(255 255 255 / 5%);
    }
    button:hover {
        background: rgb(255 255 255 / 15%);
    }
    button:focus-visible {
        outline: 2px solid #c4b5fd;
    }
</style>
