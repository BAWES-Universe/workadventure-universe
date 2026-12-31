<script lang="ts">
    import { tick } from "svelte";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { itemCount, publicAddress, type Collection } from "./api";
    import Mosaic from "./Mosaic.svelte";
    import Sheet from "./Sheet.svelte";
    import { IconCheck, IconLock, IconShare2, IconWorld } from "@wa-icons";

    export let collection: Collection;
    export let owner: boolean;
    export let busy = false;
    export let error: string | undefined = undefined;
    export let publish: () => void;
    export let close: () => void;
    export let anchor: HTMLElement | undefined = undefined;
    // For a page that is not a person's collection (a universe's Showcase): its own address and who it is by
    export let address: (() => Promise<string>) | undefined = undefined;
    export let byline: string | undefined = undefined;
    // For a link that asks who the reader is: what to say in place of "anyone with the link"
    export let members: string | undefined = undefined;

    $: w = savedWords($locale);
    $: shown = w.shareTitle.replace("{title}", () => collection.title);
    $: by = byline
        ? byline
        : collection.curated
        ? w.byTeam
        : collection.ownerName
        ? w.collectionBy.replace("{name}", () => collection.ownerName ?? "")
        : w.collection;

    let link = "";
    let copy: "ready" | "copied" | "byHand" = "ready";
    let failed = false;
    let field: HTMLElement | undefined;
    // What the share sheet of the phone itself can do; the button is left out where there is none.
    const canPassOn = typeof navigator !== "undefined" && typeof navigator.share === "function";
    const touch = typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;
    const keys = typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.userAgent) ? "⌘C" : "Ctrl+C";

    let asked = "";
    // The link is up front, so it is asked for as soon as the collection is public
    $: if (collection.state === "public" && asked !== collection.id) void find(collection);
    async function find(wanted: Collection) {
        asked = wanted.id;
        failed = false;
        try {
            link = await (address ? address() : publicAddress({ collection: wanted }));
        } catch {
            failed = true;
        }
    }
    async function put() {
        try {
            await navigator.clipboard.writeText(link);
            copy = "copied";
        } catch {
            // Not an error to report: the whole link is shown, already selected
            copy = "byHand";
            await tick();
            if (field) window.getSelection()?.selectAllChildren(field);
        }
    }
    function passOn() {
        // Closing the phone's sheet without picking anything is not a failure
        navigator.share({ title: collection.title, url: link }).catch(() => undefined);
    }
</script>

<Sheet label={shown} {close} {anchor}>
    <h2><bdi>{shown}</bdi></h2>
    <div class="preview" data-testid="sharePreview">
        <span class="small"><Mosaic entries={collection.entries} /></span>
        <span class="words">
            <strong dir="auto">{collection.title}</strong>
            <small>{by} · {itemCount(collection, $locale)}</small>
        </span>
    </div>
    {#if collection.state === "public"}
        <p class="who">
            {#if members}<IconLock font-size="18" />{members}{:else}<IconWorld font-size="18" />{w.anyone}{/if}
        </p>
        {#if failed}
            <p role="alert">{w.failed}</p>
            <button type="button" on:click={() => find(collection)}>{w.retry}</button>
        {:else if !link}
            <progress aria-label={w.copy} />
        {:else if copy === "byHand"}
            <code class="whole" dir="ltr" data-testid="savedAddress" bind:this={field}>{link}</code>
            <p class="hint how" role="status">{touch ? w.holdToCopy : w.keysToCopy.replace("{keys}", keys)}</p>
        {:else}
            <div class="field">
                <span dir="ltr" data-testid="savedAddress">{link.replace(/^https?:\/\//, "")}</span>
                <button type="button" class="pill primary" class:done={copy === "copied"} on:click={put}>
                    {#if copy === "copied"}<IconCheck font-size="18" />{w.linkCopied}{:else}{w.copyLink}{/if}
                </button>
            </div>
        {/if}
        {#if canPassOn && touch && link}
            <button type="button" class="pill wide" on:click={passOn}><IconShare2 font-size="18" />{w.otherApp}</button>
        {/if}
    {:else}
        <p class="who">
            <IconLock font-size="18" />{collection.state === "private" ? w.onlyYou : w[collection.state]}
        </p>
        {#if collection.state === "checking"}<p class="hint">{w.linkAfterCheck}</p>{/if}
        {#if error}<p role="alert">{error}</p>{/if}
        {#if owner && collection.state === "private"}
            <button
                type="button"
                class="pill wide primary"
                disabled={busy || !collection.entries.length}
                on:click={publish}>{w.publish}</button
            >
            <p class="hint">{collection.entries.length ? w.publicRule : w.empty}</p>
        {/if}
    {/if}
</Sheet>

<style>
    h2 {
        margin: 0;
    }
    .preview {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 12px;
        border-radius: 16px;
        background: #ffffff0d;
    }
    .small {
        --size: 52px;
        display: flex;
    }
    .words {
        display: grid;
        min-width: 0;
    }
    strong {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .who {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .hint {
        color: #c2bed0;
        font-size: 13px;
    }
    .field {
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 56px;
        padding: 6px 6px 6px 14px;
        border: 1px solid #ffffff24;
        border-radius: 16px;
        background: #0f0c19;
    }
    .field span {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .whole {
        display: block;
        padding: 13px 14px;
        border: 1px solid #a78bfacc;
        border-radius: 16px;
        background: #0f0c19;
        font-size: 13px;
        line-height: 1.75;
        word-break: break-all;
        user-select: all;
    }
    .field button,
    .wide {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 7px;
        flex: none;
    }
    /* Also under the pointer, which is where it is right after the click */
    .field button.done,
    .field button.done:hover:not(:disabled) {
        background: #16a34a38;
        color: #86efac;
    }
    .hint.how {
        color: #fff;
        font-weight: 600;
    }
</style>
