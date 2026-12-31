<script lang="ts">
    import { createEventDispatcher, getContext, hasContext, onDestroy } from "svelte";
    import { v4 as uuid } from "uuid";
    import LL from "../../../i18n/i18n-svelte";
    import Lightbox from "../Components/Room/Message/Lightbox.svelte";
    import ArtifactCardView from "../../Artifacts/ArtifactCardView.svelte";
    import type { ArtifactCard } from "../../Artifacts/artifactCard";
    import { ARTIFACT_CHAT_CONTEXT, type ArtifactChatOf } from "../../Artifacts/artifactChatContext";
    import { artifactIdOfLink, linkedArtifactCard } from "../../Artifacts/artifactLinkCard";
    import type { LinkKind } from "./LinkKind";
    import { APP_ICONS, youtubeSvg } from "./appIcons";
    import { classifyChatLink, previewedLinkOf } from "./ChatLinkKind";
    import { cardedAlready, type RoomLink } from "./RoomCard";
    import { isGifSiteImage } from "./LinkKind";
    import type { WebPreview, YoutubePreview } from "./LinkPreviewFetcher";
    import { fetchWebPreview, fetchYoutubePreview, playingChatVideoStore } from "./LinkPreviewFetcher";
    import { isPlainClick, opensHere } from "./EmbeddableLinks";
    import { openChatLinkHere } from "./openChatLinkHere";
    import { roomLinkOfChat } from "./roomLinkOfChat";
    import RoomLinkCard from "./RoomLinkCard.svelte";
    import { IconExternalLink, IconPlayerPlayFilled } from "@wa-icons";

    /** The message text: its first link gets a preview, unless it was sent without one (<link>). */
    export let body: string | undefined;
    /** On the sender's own (blue) bubble the card is darker. */
    export let mine = false;
    /** The card is the whole message: the link it shows was the message's only text. */
    export let alone = false;
    /** A room's card with no bubble around it (see Message). */
    export let bare = false;
    /** A Brick's message in a direct chat: the card asks no outside site for a picture or a title on its own (reply cards, F9). */
    export let brick = false;
    /** Who sent the message, for an artifact link's card: it shows no picture for someone who is blocked. */
    export let senderUuid: string | undefined = undefined;
    /** The message's own room card (a Brick's reply names its room): a link to that room gets no second card. */
    export let cardedRoomUrl: string | undefined = undefined;
    /** The message text above was shown without the link, for the card to stand for it. */
    export let linkHidden = false;

    // Lets a video in a frame autoplay, go fullscreen and keep playing in picture-in-picture.
    const VIDEO_POLICY = "autoplay; encrypted-media; fullscreen; picture-in-picture;";

    /** `artifactCard`: the message's link turned out to be an artifact this person may open, and its card shows. */
    const dispatch = createEventDispatcher<{ artifactCard: { url: string } }>();

    const previewId = uuid();
    const chatOf: ArtifactChatOf | undefined = hasContext(ARTIFACT_CHAT_CONTEXT)
        ? getContext(ARTIFACT_CHAT_CONTEXT)
        : undefined;

    /** A link to a room of this Universe: it gets the room's card, and no page is looked up. */
    let room: RoomLink | undefined;
    let link: LinkKind | undefined;
    /** A pasted share link of an artifact this person may open from here: its card, as a bot's artifact gets. */
    let artifact: ArtifactCard | undefined;
    let web: WebPreview | undefined;
    let video: YoutubePreview = {};
    let imageFailed = false;
    let pictureOpen = false;
    let loadedFor: string | undefined;

    $: firstLink = previewedLinkOf(body ?? "");
    $: load(firstLink);

    function load(url: string | undefined) {
        if (url === loadedFor) return;
        loadedFor = url;
        room = undefined;
        link = undefined;
        artifact = undefined;
        web = undefined;
        video = {};
        imageFailed = false;
        pictureOpen = false;
        if (!url) return;

        room = roomLinkOfChat(url);
        if (room) return;

        const artifactId = artifactIdOfLink(url);
        if (artifactId) {
            // Nothing shows until Orbit says whether this person may open it: then its card, or else the plain preview.
            linkedArtifactCard(artifactId, chatOf?.())
                .then((card) => {
                    if (loadedFor !== url) return;
                    if (card) {
                        artifact = card;
                        dispatch("artifactCard", { url });
                    } else loadLink(url);
                })
                .catch((error) => console.error(error));
            return;
        }
        loadLink(url);
    }

    function loadLink(url: string) {
        const kind = classifyChatLink(url);
        link = kind;

        if (kind.kind === "youtube") {
            // YouTube's own answer is an outside request: a Brick's video card shows without its title
            if (brick) return;
            fetchYoutubePreview(kind.videoId)
                .then((result) => {
                    if (loadedFor === url) video = result;
                })
                .catch((error) => console.error(error));
        } else if (kind.kind === "app" || kind.kind === "web") {
            // A Brick's link to another site (a web page or an App's page, Google Docs and the like) is not looked up when the message is
            // read: that request is a signal to the site (a read receipt for a tracking link).
            if (brick) {
                // The card is drawn from the address alone, as for any page the game may not show in its window: the site's name, and the
                // whole card is the link (it opens in a new tab). "Open here" needs the page's own answer, so a Brick's card has none.
                if (kind.kind === "web") web = { url: kind.url, siteName: siteOf(kind.url) };
                return;
            }
            fetchWebPreview(kind.url)
                .then((result) => {
                    if (loadedFor === url) web = result;
                })
                .catch((error) => console.error(error));
        }
    }

    function siteOf(url: string): string {
        try {
            return new URL(url).hostname.replace(/^www\./, "");
        } catch {
            return url;
        }
    }

    function youtubeEmbedUrl(videoId: string, start: number | undefined): string {
        const embed = new URL(`https://www.youtube-nocookie.com/embed/${videoId}`);
        embed.searchParams.set("autoplay", "1");
        embed.searchParams.set("rel", "0");
        if (start) embed.searchParams.set("start", String(start));
        return embed.toString();
    }

    function play() {
        playingChatVideoStore.set(previewId);
    }

    function openHere(url: string, allowPolicy?: string) {
        if ($playingChatVideoStore === previewId) playingChatVideoStore.set(undefined);
        openChatLinkHere(url, allowPolicy);
    }

    /** A plain click on a web card the page allows opens it in the window; other clicks follow the link to a new tab. */
    function openWebCard(event: MouseEvent) {
        if (link?.kind !== "web" || !isPlainClick(event)) return;
        event.preventDefault();
        openHere(link.url);
    }

    $: webHere = link?.kind === "web" && web?.embeddable === true && opensHere(link.url);

    /**
     * A plain click on a picture opens the picture viewer, as an uploaded picture does. A Ctrl, Cmd, Shift or Alt click
     * is the way to open a link elsewhere, so it follows the link into a new tab. The link in the message text stays a link.
     */
    function openPicture(event: MouseEvent) {
        if (link?.kind !== "image") return;
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        pictureOpen = true;
    }

    $: playing = $playingChatVideoStore === previewId;

    onDestroy(() => {
        // The message scrolled away or closed: its video stops.
        if ($playingChatVideoStore === previewId) playingChatVideoStore.set(undefined);
    });
</script>

{#if room}
    {#if !cardedAlready(cardedRoomUrl, room.url)}
        <RoomLinkCard link={room} {alone} {bare} {linkHidden} />
    {/if}
{:else if artifact}
    <div class="link-artifact" class:link-preview-alone={alone} data-testid="artifactLinkPreview">
        <ArtifactCardView card={artifact} fromLink {mine} {senderUuid} />
    </div>
{:else if link?.kind === "youtube"}
    <div
        class="link-preview"
        class:link-preview-mine={mine}
        class:link-preview-alone={alone}
        data-testid="youtubeLinkPreview"
    >
        <div class="relative w-full aspect-video bg-black">
            {#if playing}
                <iframe
                    class="absolute inset-0 w-full h-full border-0"
                    src={youtubeEmbedUrl(link.videoId, link.start)}
                    title={video.title ?? "YouTube"}
                    allow={VIDEO_POLICY}
                    allowfullscreen
                    data-testid="youtubeLinkPreviewPlayer"
                />
            {:else}
                <button
                    class="absolute inset-0 w-full h-full p-0 m-0 border-0 rounded-none bg-transparent cursor-pointer group"
                    on:click={play}
                    aria-label={$LL.chat.linkPreview.play({ title: video.title ?? "YouTube" })}
                    data-testid="youtubeLinkPreviewPlay"
                >
                    {#if !brick}
                        <img
                            class="w-full h-full object-cover"
                            src={`https://i.ytimg.com/vi/${link.videoId}/hqdefault.jpg`}
                            alt=""
                            loading="lazy"
                            draggable="false"
                        />
                    {/if}
                    <span
                        class="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-14 h-10 rounded-xl bg-[#FF0000] flex items-center justify-center shadow-lg group-hover:scale-110 transition-transform"
                    >
                        <IconPlayerPlayFilled font-size={20} class="text-white" />
                    </span>
                </button>
            {/if}
        </div>
        <div class="link-preview-meta">
            <div class="link-preview-site">
                <img src={youtubeSvg} alt="" class="w-3.5 h-3.5" draggable="false" />
                <span class="truncate">YouTube{video.channel ? ` · ${video.channel}` : ""}</span>
            </div>
            {#if video.title}
                <div class="link-preview-title">{video.title}</div>
            {/if}
        </div>
        <div class="link-preview-actions">
            <button
                class="u-cta-secondary link-preview-button"
                on:click={() =>
                    link?.kind === "youtube" && openHere(youtubeEmbedUrl(link.videoId, link.start), VIDEO_POLICY)}
                data-testid="linkPreviewOpenHere"
            >
                {$LL.chat.linkPreview.openHere()}
            </button>
            <a
                class="u-cta-secondary link-preview-button"
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={$LL.chat.linkPreview.openOn({ site: "YouTube" })}
            >
                YouTube
                <IconExternalLink font-size={13} />
            </a>
        </div>
    </div>
{:else if link?.kind === "app"}
    <div
        class="link-preview"
        class:link-preview-mine={mine}
        class:link-preview-alone={alone}
        data-testid="appLinkPreview"
    >
        <div class="flex items-center gap-2.5 px-2.5 pt-2.5">
            {#if brick ? APP_ICONS[link.app] : link.icon ?? APP_ICONS[link.app]}
                <img
                    src={brick ? APP_ICONS[link.app] : link.icon ?? APP_ICONS[link.app]}
                    alt=""
                    class="w-7 h-7 rounded flex-none"
                    draggable="false"
                />
            {/if}
            <div class="min-w-0">
                <div class="link-preview-title !mt-0 truncate">{web?.title ?? link.name}</div>
                <!-- Without the page's own title, the app's name above says it once. -->
                {#if web?.title}
                    <div class="link-preview-site">{link.name}</div>
                {/if}
            </div>
        </div>
        <div class="link-preview-actions">
            <button
                class="u-cta link-preview-button"
                on:click={() => link?.kind === "app" && openHere(link.embedUrl)}
                data-testid="linkPreviewOpenHere"
            >
                {$LL.chat.linkPreview.openHere()}
            </button>
            <a class="u-cta-secondary link-preview-button" href={link.url} target="_blank" rel="noopener noreferrer">
                {$LL.chat.linkPreview.newTab()}
                <IconExternalLink font-size={13} />
            </a>
        </div>
    </div>
{:else if link?.kind === "image" && !imageFailed && !brick}
    <a
        class="link-preview block"
        class:link-preview-mine={mine}
        class:link-preview-alone={alone}
        href={link.url}
        target="_blank"
        rel="noopener noreferrer"
        on:click={openPicture}
        data-testid="imageLinkPreview"
    >
        <img
            class="block w-full max-h-60 {isGifSiteImage(link.url) ? 'object-contain' : 'object-cover'}"
            src={link.url}
            alt=""
            loading="lazy"
            draggable="false"
            referrerpolicy="no-referrer"
            on:error={() => (imageFailed = true)}
        />
    </a>
    <Lightbox src={link.url} alt="" show={pictureOpen} on:close={() => (pictureOpen = false)} />
{:else if link?.kind === "image" && (alone || isGifSiteImage(link.url))}
    <!-- The picture didn't load and its address is not shown above (a lone image link, or a GIF): show it here so it is never lost. -->
    <a class="link-preview-fallback" href={link.url} target="_blank" rel="noopener noreferrer">{link.url}</a>
{:else if link?.kind === "web" && web && (web.title || web.description) && webHere}
    <!-- A page the game may show: today's card, plus Open here and New tab like an app's card. -->
    <div
        class="link-preview"
        class:link-preview-mine={mine}
        class:link-preview-alone={alone}
        data-testid="webLinkPreview"
    >
        <a
            class="link-preview-card block !no-underline !opacity-100"
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            on:click={openWebCard}
            data-testid="webLinkPreviewCard"
        >
            {#if web.image && !imageFailed && !brick}
                <img
                    class="block w-full aspect-[1.91/1] object-cover bg-white/5"
                    src={web.image}
                    alt=""
                    loading="lazy"
                    draggable="false"
                    referrerpolicy="no-referrer"
                    on:error={() => (imageFailed = true)}
                />
            {/if}
            <div class="link-preview-meta">
                <div class="link-preview-site"><span class="truncate">{web.siteName || siteOf(link.url)}</span></div>
                {#if web.title}
                    <div class="link-preview-title">{web.title}</div>
                {/if}
                {#if web.description}
                    <div class="link-preview-description">{web.description}</div>
                {/if}
            </div>
        </a>
        <div class="link-preview-actions">
            <button
                class="u-cta link-preview-button"
                on:click={() => link?.kind === "web" && openHere(link.url)}
                data-testid="linkPreviewOpenHere"
            >
                {$LL.chat.linkPreview.openHere()}
            </button>
            <a class="u-cta-secondary link-preview-button" href={link.url} target="_blank" rel="noopener noreferrer">
                {$LL.chat.linkPreview.newTab()}
                <IconExternalLink font-size={13} />
            </a>
        </div>
    </div>
{:else if link?.kind === "web" && web && (web.title || web.description || brick)}
    <a
        class="link-preview block !no-underline !opacity-100"
        class:link-preview-mine={mine}
        class:link-preview-alone={alone}
        href={link.url}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="webLinkPreview"
    >
        {#if web.image && !imageFailed && !brick}
            <img
                class="block w-full aspect-[1.91/1] object-cover bg-white/5"
                src={web.image}
                alt=""
                loading="lazy"
                draggable="false"
                referrerpolicy="no-referrer"
                on:error={() => (imageFailed = true)}
            />
        {/if}
        <div class="link-preview-meta">
            <div class="link-preview-site"><span class="truncate">{web.siteName || siteOf(link.url)}</span></div>
            {#if web.title}
                <div class="link-preview-title">{web.title}</div>
            {/if}
            {#if web.description}
                <div class="link-preview-description">{web.description}</div>
            {/if}
        </div>
    </a>
{/if}

<style lang="scss">
    .link-preview {
        width: 300px;
        max-width: calc(100% - 16px);
        margin: 2px 8px 8px;
        border-radius: 10px;
        overflow: hidden;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.1);
        color: white;
    }
    /* A pasted artifact link: the bot's artifact card, where a link's card would be. */
    .link-artifact {
        width: 300px;
        max-width: calc(100% - 16px);
        margin: 2px 8px 8px;
    }
    .link-artifact.link-preview-alone {
        margin-top: 8px;
    }
    /* The page's part of a card with buttons under it: the card's own white text, not a link's colour. */
    .link-preview-card,
    .link-preview-card:hover {
        color: inherit;
    }
    .link-preview-alone {
        margin-top: 8px;
    }
    .link-preview-fallback {
        display: block;
        padding: 8px 10px;
        font-size: 13px;
        overflow-wrap: anywhere;
        text-decoration: underline;
    }
    .link-preview-mine {
        background: rgba(0, 0, 0, 0.18);
        border-color: rgba(255, 255, 255, 0.18);
    }
    .link-preview-meta {
        padding: 8px 10px 9px;
    }
    .link-preview-site {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        line-height: 1.3;
        color: rgba(255, 255, 255, 0.6);
        min-width: 0;
    }
    .link-preview-title {
        margin-top: 3px;
        font-size: 13.5px;
        font-weight: 700;
        line-height: 1.3;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
    }
    .link-preview-description {
        margin-top: 3px;
        font-size: 12px;
        line-height: 1.35;
        color: rgba(255, 255, 255, 0.65);
        display: -webkit-box;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
    }
    .link-preview-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        padding: 8px 10px 10px;
    }
    /* The chat's pill buttons (u-cta for the one main action, u-cta-secondary for the rest), as on the ring and
       friend request cards. */
    .link-preview-button {
        display: inline-flex;
        flex: none;
        align-items: center;
        justify-content: center;
        gap: 4px;
        height: 32px;
        margin: 0;
        padding: 0 12px;
        border-radius: 9999px;
        font-size: 12px;
        font-weight: 700;
        line-height: 1;
        white-space: nowrap;
        color: white;
        text-decoration: none;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
        &:hover {
            text-decoration: none;
        }
    }
    /* On a touch screen each button is a full 44px tap target. */
    @media (pointer: coarse) {
        .link-preview-button {
            height: 44px;
            padding: 0 16px;
            font-size: 13px;
        }
    }
</style>
