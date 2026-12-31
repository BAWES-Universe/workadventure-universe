<script lang="ts">
    import { onDestroy } from "svelte";
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discover";
    import type { ArtifactChat } from "../ArtifactApi";
    import { copyListed, getListedArtifact } from "./api";
    import Actions from "./Actions.svelte";
    import FindMore from "./FindMore.svelte";
    import { openMaker } from "./Saved/navigation";
    import AddButton from "./Saved/AddButton.svelte";
    import { IconCopy, IconLink, IconUser } from "@wa-icons";

    export let id: string;
    export let version: number;
    export let chat: ArtifactChat | undefined = undefined;
    export let canCopy = false;
    export let copyLink: (() => void) | undefined = undefined;
    export let copied: "yes" | "no" | "failed" = "no";

    let copying = false;
    let failed = false;
    let disposed = false;
    $: words = discoverWords($locale);
    $: detail = getListedArtifact(id).catch(() => undefined);
    onDestroy(() => (disposed = true));

    async function makeCopy() {
        if (!canCopy || copying) return;
        copying = true;
        failed = false;
        const source = id;
        const shown = version;
        try {
            const { openArtifactFromCard } = await import("../openArtifact");
            if (disposed || source !== id || shown !== version || !canCopy) return;
            const { artifact } = await copyListed(source, shown);
            if (disposed || source !== id || shown !== version) return;
            openArtifactFromCard(
                {
                    id: artifact.id,
                    title: artifact.title,
                    version: artifact.version,
                    kind: artifact.kind,
                    maker: artifact.makerName,
                },
                undefined
            );
        } catch {
            if (source === id && shown === version) failed = true;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- This button stays disabled through the request.
            copying = false;
        }
    }
</script>

{#await detail then result}
    {#if result?.item.version === version && result.item.subjectId === id && result.item.kind === "artifact"}
        <FindMore card={result.item} />
        <Actions card={result.item}>
            <svelte:fragment slot="before">
                {#if canCopy}
                    <button type="button" disabled={copying} data-testid="discoverCopy" on:click={makeCopy}>
                        <IconCopy font-size="18" />
                        <span>{words.myCopy}<small>{words.copyHelp}</small></span>
                    </button>
                {/if}
            </svelte:fragment>
            <svelte:fragment slot="extra">
                <AddButton item={{ kind: "artifact", subjectId: id, version }} {chat} />
                {#if result.item.makerHandle}
                    {@const handle = result.item.makerHandle}
                    {@const maker = result.item.makerName || handle}
                    <button type="button" on:click={() => openMaker(handle)}>
                        <IconUser font-size="17" />
                        <bdi>{words.makerPage.replace("{name}", () => maker)}</bdi>
                    </button>
                {/if}
                {#if copyLink}
                    <button type="button" on:click={copyLink}>
                        <IconLink font-size="17" />
                        {copied === "yes" ? words.copied : copied === "failed" ? words.linkFailed : words.link}
                    </button>
                {/if}
            </svelte:fragment>
        </Actions>
        {#if failed}<small role="alert">{words.copyFailed}</small>{/if}
    {:else}
        <AddButton item={{ kind: "artifact", subjectId: id, version }} {chat} />
    {/if}
{/await}

<style>
    button {
        font: inherit;
        color: inherit;
        background: none;
        border: 0;
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 9px;
        padding: 10px;
        min-height: 44px;
        text-align: start;
        overflow-wrap: anywhere;
    }
    button:disabled {
        opacity: 0.6;
        cursor: wait;
    }
    small {
        display: block;
        font-size: 12px;
        color: #c2bed0;
    }
</style>
