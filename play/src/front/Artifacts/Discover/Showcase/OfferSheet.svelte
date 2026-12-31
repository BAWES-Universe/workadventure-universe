<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../../i18n/discover";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { showcaseWords } from "../../../../i18n/showcase";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import Cover from "../Cover.svelte";
    import { yoursAsked } from "../open";
    import { sameSubject } from "../Saved/api";
    import Sheet from "../Saved/Sheet.svelte";
    import { signIn } from "../target";
    import {
        changeShowcase,
        getCandidates,
        getShowcase,
        refusal,
        seenBy,
        type Refusal,
        type ShowcaseCandidate,
        type ShowcaseView,
    } from "./api";
    import { rememberOffer } from "./state";
    import { IconCheck } from "@wa-icons";

    export let view: ShowcaseView;
    export let collectionId: string | undefined = undefined;
    export let done: (view: ShowcaseView | null) => void;
    export let close: () => void;

    $: w = showcaseWords($locale);
    $: collection = view.collections.find((one) => one.id === collectionId);
    $: to = collection?.title ?? w.name.replace("{universe}", () => view.universeName);
    $: audience = seenBy(view, collection);

    const signedIn = localUserStore.isLogged();
    let items: ShowcaseCandidate[] | undefined;
    let total = 0;
    let picked: ShowcaseCandidate | undefined;
    let busy = false;
    let failed: Refusal | "load" | undefined;

    async function load() {
        failed = undefined;
        try {
            const answer = await getCandidates(view.universeId, collectionId);
            items = answer.items;
            total = answer.total;
            picked = items.length === 1 ? items[0] : undefined;
        } catch {
            failed = "load";
        }
    }
    if (signedIn) void load();

    async function reread() {
        try {
            done(await getShowcase({ universeId: view.universeId }));
        } catch {
            // The next refusal tries again
        }
    }

    async function offer() {
        if (!picked || busy) return;
        const { kind, subjectId, version } = picked;
        busy = true;
        failed = undefined;
        try {
            const answer = await changeShowcase(view.universeId, {
                action: "offer",
                kind,
                subjectId,
                audience,
                version,
                ...(collectionId ? { collectionId } : {}),
            });
            done(answer.showcase);
            close();
        } catch (error) {
            failed = refusal(error);
            // What can be offered is not what it was: read it again
            if (failed === "notListed" || failed === "changed") {
                const why = failed;
                // The universe may have turned private or public since: who would see it is read again too
                if (why === "changed") await reread();
                await load();
                // eslint-disable-next-line require-atomic-updates -- busy keeps a second tap out meanwhile.
                failed = why;
            }
        } finally {
            // eslint-disable-next-line require-atomic-updates -- A second tap returns while the first is at work.
            busy = false;
        }
    }
    function sign() {
        rememberOffer(view.universeId, collectionId);
        signIn();
    }
    function toYours() {
        close();
        yoursAsked.set(true);
    }
</script>

<Sheet label={w.offer} {close}>
    <h2>{w.offer}</h2>
    {#if !signedIn}
        <p>{w.signInToOffer}</p>
        <button type="button" class="pill primary wide" data-testid="showcaseSignIn" on:click={sign}
            >{discoverWords($locale).signIn}</button
        >
    {:else}
        <p>{w.to} <strong dir="auto">{to}</strong></p>
        {#if items?.length}
            <div class="stack">
                {#each items as item (item.kind + item.subjectId)}
                    {@const chosen = !!picked && sameSubject(picked, item)}
                    <button
                        type="button"
                        class="row choice"
                        data-testid="showcaseChoice"
                        aria-pressed={chosen}
                        disabled={busy}
                        on:click={() => (picked = item)}
                    >
                        <span class="thumb">
                            <Cover
                                compact
                                title={item.title}
                                format={item.kind === "brick_template" ? item.kind : item.artifactKind ?? "page"}
                            />
                        </span>
                        <span class="words"
                            ><strong><bdi>{item.title}</bdi></strong><small
                                >{audience === "anyone" || item.onDiscover
                                    ? w.onDiscover
                                    : item.justYou
                                    ? w.justYou
                                    : w.notOnDiscover}</small
                            ></span
                        >
                        {#if chosen}<IconCheck font-size="20" />{/if}
                    </button>
                {/each}
            </div>
            <small
                >{audience === "members"
                    ? w.membersNote.replace("{universe}", () => view.universeName)
                    : w.sheetNote}</small
            >
            {#if failed && failed !== "load"}
                <p role="alert">{failed === "notSaved" ? savedWords($locale).notSaved : w[failed]}</p>
            {/if}
            <button
                type="button"
                class="pill primary wide"
                data-testid="showcaseSend"
                disabled={!picked || busy}
                on:click={offer}>{w.offerButton}</button
            >
        {:else if items && !total && audience === "members"}
            <p>{w.nothingMade}</p>
            <button type="button" class="pill wide" data-testid="showcaseYours" on:click={toYours}>{w.goToYours}</button
            >
        {:else if items && !total}
            <p>{w.nothingOnDiscover}</p>
            <button type="button" class="pill wide" data-testid="showcaseYours" on:click={toYours}>{w.goToYours}</button
            >
        {:else if items}
            <p>{audience === "members" ? w.allThereMade : w.allThere}</p>
        {:else if failed}
            <p role="alert">{savedWords($locale).failed}</p>
            <button type="button" on:click={load}>{savedWords($locale).retry}</button>
        {:else}
            <progress aria-label={w.offer} />
        {/if}
    {/if}
</Sheet>

<style>
    h2,
    p {
        margin: 0;
    }
    .choice {
        min-height: 72px;
    }
    .choice[aria-pressed="true"] {
        border-color: #a78bfa !important;
        background: #8b3dff33 !important;
    }
    .thumb {
        flex: none;
        width: 60px;
    }
    .words {
        flex: 1;
    }
    .words strong {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .wide {
        min-height: 48px;
    }
</style>
