<script lang="ts">
    import { onDestroy } from "svelte";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import { getDetail, type DiscoverCard } from "../api";
    import { onStar } from "../model";
    import Card from "../Card.svelte";
    import { asCard, sameSubject, type Entry } from "./api";

    export let entry: Entry;
    export let onOpen: (item: DiscoverCard) => void;
    export let by: string | undefined = undefined;
    let card = asCard(entry);
    let current = true;
    let gone = false;
    // A public maker page or curated row contains no viewer-specific data.
    // An Orbit that sends this person's star with the list leaves nothing to ask. Otherwise ask only for visible
    // cards, and never undo a newer local star change.
    onDestroy(
        onStar((kind, subjectId) => {
            if (sameSubject(entry, { kind, subjectId })) current = false;
        })
    );
    onDestroy(() => (current = false));
    async function status() {
        if (entry.starred !== undefined || !entry.listingId || !localUserStore.isLogged()) return;
        try {
            const { item } = await getDetail(entry.listingId);
            if (!current) return;
            if (sameSubject(entry, item) && item.version === entry.version) card = item;
            else gone = true;
        } catch (error) {
            if (current && (error as { status?: number })?.status === 404) gone = true;
        }
    }
    function visible(node: HTMLElement) {
        if (typeof IntersectionObserver === "undefined") {
            void status();
            return;
        }
        const observer = new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting)) {
                observer.disconnect();
                void status();
            }
        });
        observer.observe(node);
        return { destroy: () => observer.disconnect() };
    }
</script>

{#if !gone}
    <div use:visible>
        <Card {card} {onOpen} {by} />
    </div>
{/if}
