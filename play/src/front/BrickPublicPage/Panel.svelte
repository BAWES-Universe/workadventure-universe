<script lang="ts">
    import { onMount } from "svelte";
    import { get } from "svelte/store";
    import { locale } from "../../i18n/i18n-svelte";
    import { artifactKindOf } from "../Artifacts/artifactCard";
    import { openArtifactFromCard } from "../Artifacts/openArtifact";
    import { openBrickChat } from "../Chat/Bricks/BrickChat";
    import { chatSheetLayoutStore, chatSheetSnapStore } from "../Chat/ChatSheetStore";
    import { minuteClock } from "../Chat/Components/OneList/MinuteClock";
    import { navChat } from "../Chat/Stores/ChatStore";
    import { chatVisibilityStore } from "../Stores/ChatStore";
    import type { ReadPage } from "./api";
    import type { Work } from "./model";
    import Page from "./Page.svelte";

    export let id: string;
    export let read: ReadPage;
    export let back: () => void;

    // The Library viewer lands separately (#2361). Its IDs must never be sent to the artifact viewer.
    const library = import.meta.glob<{
        openTeamCopy: (
            teamId: string,
            itemId: string,
            version: number,
            summary: { title: string; kind: string }
        ) => void;
    }>("../Artifacts/Library/open.ts");
    const viewer = Object.values(library)[0];

    async function openWork(item: Work, maker: string) {
        if (item.teamId) {
            if (viewer)
                (await viewer()).openTeamCopy(item.teamId, item.id, item.version, {
                    title: item.title,
                    kind: item.kind,
                });
            return;
        }
        openArtifactFromCard(
            { id: item.id, title: item.title, version: item.version, kind: artifactKindOf(item.kind), maker },
            undefined
        );
    }

    async function sayHi() {
        if (await openBrickChat(id)) navChat.switchToChat();
        else throw new Error("Chat unavailable");
    }

    onMount(() => {
        const snap = get(chatSheetSnapStore);
        const phone = get(chatSheetLayoutStore);
        if (phone) chatSheetSnapStore.set("full");
        return () => {
            if (phone && get(chatSheetSnapStore) === "full") chatSheetSnapStore.set(snap);
        };
    });
</script>

{#if $chatVisibilityStore}
    {#key id}
        <Page
            {id}
            {read}
            {back}
            {openWork}
            {sayHi}
            language={$locale}
            hasLibrary={!!viewer}
            watch={minuteClock.subscribe}
        />
    {/key}
{/if}
