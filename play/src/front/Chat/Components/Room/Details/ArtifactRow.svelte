<script lang="ts">
    import LL, { locale } from "../../../../../i18n/i18n-svelte";
    import { coWebsites } from "../../../../Stores/CoWebsiteStore";
    import { ArtifactCoWebsite } from "../../../../WebRtc/CoWebsite/ArtifactCoWebsite";
    import type { ArtifactChat, ChatArtifact } from "../../../../Artifacts/ArtifactApi";
    import Cover from "../../../../Artifacts/Discover/Cover.svelte";
    import { artifactBadge, artifactKindName } from "../../../../Artifacts/artifactBadge";
    import { artifactKindOf, songKey } from "../../../../Artifacts/artifactCard";
    import { artifactCredit } from "../../../../Artifacts/artifactCredit";
    import { publishLineOf } from "../../../../Artifacts/publishState";
    import { openArtifactFromCard } from "../../../../Artifacts/openArtifact";
    import { FileViewerCoWebsite } from "../../../../WebRtc/CoWebsite/FileViewerCoWebsite";
    import { sentLabel } from "./SharedItems";

    /**
     * An artifact made in the chat, as a file row (game #1474): its type tile, title, kind, version, whose it is when it
     * isn't yours, and when it last changed. A tap opens its latest version in the window, as its card does.
     */
    export let artifact: ChatArtifact;
    /** The chat the row shows in; none in Your artifacts, where every row is the person's own. */
    export let chat: ArtifactChat | undefined = undefined;
    /** Your artifacts come from every bot, so each row says which made it. */
    export let showMaker = false;

    $: kind = artifactKindOf(artifact.kind);
    // Your artifacts say who sees each one (Publish round 2): "By Scout · Published · Unpublished changes", "By Scout · Just you"
    $: publishKind = showMaker
        ? publishLineOf({
              openScope: artifact.openScope,
              published: artifact.published,
              followsLatest: artifact.followsLatest,
              version: artifact.version,
          })
        : undefined;
    $: publishText =
        publishKind === "justYou"
            ? $LL.chat.artifacts.justYou()
            : publishKind === "live"
            ? $LL.chat.artifacts.liveLink()
            : publishKind === "notPublished"
            ? $LL.chat.artifacts.notPublishedShort()
            : publishKind === "published" || publishKind === "publishedChanges"
            ? $LL.chat.artifacts.tagPublished()
            : $LL.chat.artifacts.openChat();
    $: details = showMaker
        ? [
              artifactCredit(
                  { maker: artifact.makerName, owner: artifact.owner?.name, yours: artifact.yours },
                  $LL.chat.artifacts
              ),
              publishText,
          ].join(" · ")
        : [
              artifactKindName(kind, $LL),
              $LL.chat.artifacts.versionRow({ version: artifact.version }),
              artifact.yours ? undefined : artifact.owner?.name ?? undefined,
              sentLabel(new Date(artifact.updatedAt), $locale),
          ]
              .filter(Boolean)
              .join(" · ");
    // A song is open in the music player, every other kind in its own window
    $: isOpen = $coWebsites.some(
        (coWebsite) =>
            (coWebsite instanceof ArtifactCoWebsite && coWebsite.artifactId === artifact.id) ||
            (coWebsite instanceof FileViewerCoWebsite && coWebsite.source.key === songKey(artifact.id))
    );

    function open() {
        openArtifactFromCard(
            {
                id: artifact.id,
                version: artifact.version,
                title: artifact.title,
                kind,
                maker: artifact.makerName,
                owner: artifact.owner?.name ?? undefined,
                yours: artifact.yours,
            },
            chat,
            undefined,
            showMaker
        );
    }
</script>

<button
    type="button"
    class="artifact-row m-0 flex min-h-[44px] w-full items-center gap-3 rounded-xl p-2 text-start"
    class:open={isOpen}
    on:click={open}
    data-testid="chatArtifact"
>
    {#if kind === "music"}
        <!-- A song has no picture: it keeps its badge -->
        <span
            class="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-[10px] font-bold tracking-wide text-white"
            style="background: {artifactBadge(kind, $LL).color};"
            aria-hidden="true"
        >
            {artifactBadge(kind, $LL).label}
        </span>
    {:else}
        <span class="thumb">
            <Cover
                chatRow
                compact
                item={{ subjectId: artifact.id, version: artifact.version, pictures: artifact.pictures }}
                format={kind ?? "page"}
                {chat}
            />
        </span>
    {/if}
    <span class="flex min-w-0 flex-1 flex-col">
        <span class="truncate text-sm text-white/90" dir="auto">{artifact.title}</span>
        <span class="text-[11px] text-white/45 [overflow-wrap:anywhere]" data-testid="chatArtifactLine"
            >{details}{#if publishKind === "publishedChanges"}&nbsp;·&nbsp;<span
                    class="dot"
                    aria-hidden="true"
                />{$LL.chat.artifacts.unpublishedChanges()}{/if}</span
        >
    </span>
</button>

<style>
    .thumb {
        display: block;
        width: 40px;
        height: 40px;
        flex: none;
    }
    .thumb :global(.cover) {
        height: 100%;
        aspect-ratio: 1;
    }
    .artifact-row {
        font-family: inherit;
        background: transparent;
        border: 1px solid transparent;
    }
    .artifact-row:hover {
        background: rgba(255, 255, 255, 0.06);
    }
    .artifact-row.open {
        background: rgba(134, 41, 252, 0.16);
        border-color: rgba(167, 139, 250, 0.45);
    }
    .dot {
        display: inline-block;
        width: 7px;
        height: 7px;
        margin-inline-end: 5px;
        border-radius: 50%;
        background: #fbbf24;
        vertical-align: 1px;
    }
    .artifact-row:focus-visible {
        outline: 2px solid rgba(196, 181, 253, 0.9);
        outline-offset: -2px;
    }
</style>
