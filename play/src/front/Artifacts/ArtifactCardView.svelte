<script lang="ts">
    import { getContext, hasContext, onDestroy } from "svelte";
    import { merge } from "rxjs";
    import LL from "../../i18n/i18n-svelte";
    import { IconApps, IconFileText, IconPhoto, IconWorld } from "../Components/Icons";
    import { coWebsites } from "../Stores/CoWebsiteStore";
    import { blackListManager } from "../WebRtc/BlackListManager";
    import { ArtifactCoWebsite } from "../WebRtc/CoWebsite/ArtifactCoWebsite";
    import type { ArtifactChat } from "./ArtifactApi";
    import { artifactKindName } from "./artifactBadge";
    import type { ArtifactCard } from "./artifactCard";
    import { artifactCredit, type ArtifactMakers } from "./artifactCredit";
    import { ARTIFACT_CHAT_CONTEXT, type ArtifactChatOf } from "./artifactChatContext";
    import { refreshLinkedArtifactCard } from "./artifactLinkCard";
    import { openArtifactFromCard } from "./openArtifact";
    import { versionPicture } from "./versionPicture";
    import { whenLabel } from "./whenLabel";

    /** A bot's artifact as a card in the chat: tap it to open the artifact in the window. A card shows with no tap, so
        nothing the artifact holds is read or run here: its picture is an image Orbit took of it. */
    export let card: ArtifactCard;
    /** The name of the bot that sent the message, when the card itself does not say. */
    export let makerName: string | undefined = undefined;
    /** A card for a pasted share link (game #1582): it names its maker instead of when it was made. */
    export let fromLink = false;
    /** On the sender's own (blue) bubble the card is darker, as a link's card is. */
    export let mine = false;
    /** Who sent the message: no picture is shown for someone who is blocked. */
    export let senderUuid: string | undefined = undefined;

    const chatOf: ArtifactChatOf | undefined = hasContext(ARTIFACT_CHAT_CONTEXT)
        ? getContext(ARTIFACT_CHAT_CONTEXT)
        : undefined;

    $: openWindow = $coWebsites.find(
        (coWebsite): coWebsite is ArtifactCoWebsite =>
            coWebsite instanceof ArtifactCoWebsite && coWebsite.artifactId === card.id
    );
    $: shownVersion = openWindow?.version;
    /** A pasted link's card, as asked again on its last tap: the version its window opened at. Everything the card
        shows (title, kind, maker, version) is read from it, so it never names one version and opens another. */
    let tapped: ArtifactCard | undefined;
    $: shownCard = tapped?.id === card.id ? tapped : card;
    $: isOpen = openWindow !== undefined && $shownVersion === shownCard.version;

    let blockChanges = 0;
    const blocks = merge(blackListManager.onBlockStream, blackListManager.onUnBlockStream).subscribe(
        () => blockChanges++
    );
    onDestroy(() => blocks.unsubscribe());
    $: blocked = isBlocked(senderUuid, blockChanges);
    function isBlocked(uuid: string | undefined, _changes: number): boolean {
        return uuid !== undefined && blackListManager.isBlackListed(uuid);
    }

    /* Its picture and date are asked only while the card is on screen or near it. */
    let near = false;
    let answer: { id: string; version: number; date: string | undefined; picture: string | undefined } | undefined;
    /** A picture that would not load, so it is not tried again. */
    let broken: string | undefined;
    let observer: IntersectionObserver | undefined;

    function watch(node: HTMLElement) {
        // A browser that cannot say what is on screen asks at once
        if (typeof IntersectionObserver === "undefined") {
            near = true;
            return;
        }
        observer = new IntersectionObserver(
            (entries) => {
                near = entries[entries.length - 1]?.isIntersecting ?? near;
            },
            { rootMargin: "200px" }
        );
        observer.observe(node);
        return { destroy: () => observer?.disconnect() };
    }

    let asked = 0;
    async function ask(id: string, version: number) {
        const turn = ++asked;
        const found = await versionPicture(id, version, chatOf?.());
        // The card has moved on to another version since: an answer that comes late says nothing about that one
        if (turn !== asked) return;
        const picture = found?.picture && /^https?:\/\//i.test(found.picture) ? found.picture : undefined;
        answer = { id, version, date: found?.createdAt, picture };
    }

    $: linkMaker = shownCard.maker ?? makerName;
    /* A document has no picture, and a pasted link's card names its maker, so that one has nothing to ask. */
    $: pictured = !blocked && (shownCard.kind === "page" || shownCard.kind === "app" || shownCard.kind === "svg");
    $: if (near && (pictured || !(fromLink && linkMaker))) {
        ask(card.id, shownCard.version).catch((error) => console.error(error));
    }

    $: kind = shownCard.kind;
    $: kindName = artifactKindName(kind, $LL);
    $: KindIcon =
        kind === "markdown" ? IconFileText : kind === "svg" ? IconPhoto : kind === "app" ? IconApps : IconWorld;
    $: current = answer?.id === card.id && answer.version === shownCard.version ? answer : undefined;
    $: updatedAt = current?.date;
    $: picture = pictured && current?.picture !== broken ? current?.picture : undefined;
    /** The artifact whose picture has loaded here. */
    let loadedFor: string | undefined;
    /* A plain card until its picture has loaded, so it never opens a place for one that does not come. From then on the
       place stays while a newer version's picture is on its way. */
    $: pictureShown = pictured && loadedFor === shownCard.id && (current === undefined || picture !== undefined);
    $: sub = line(
        kindName,
        fromLink && linkMaker ? { maker: linkMaker, owner: shownCard.owner, yours: shownCard.yours } : undefined,
        updatedAt,
        shownCard.version,
        $LL
    );

    function line(
        kind: string,
        linked: ArtifactMakers | undefined,
        updatedAt: string | undefined,
        version: number,
        texts: typeof $LL
    ): string {
        const words = texts.chat.artifacts;
        if (linked) return words.cardBy({ kind, by: artifactCredit(linked, words) });
        const when = updatedAt ? whenLabel(updatedAt) : "";
        if (!updatedAt || !when) return words.cardVersion({ kind, version });
        if (Date.now() - Date.parse(updatedAt) < 2 * 60_000) return words.cardUpdatedNow({ kind });
        return words.cardUpdated({ kind, when });
    }

    async function open() {
        const chat: ArtifactChat | undefined = chatOf?.();
        if (fromLink) {
            // A link means the latest version: ask again on the tap, since one may have been made since it showed.
            // Refused now (the link was switched off): the window says it can't open it, as for a bot's card.
            const { id } = card;
            const latest = await refreshLinkedArtifactCard(id, chat);
            if (latest) tapped = latest;
            openArtifactFromCard(latest ?? card, chat, makerName);
            return;
        }
        openArtifactFromCard(card, chat, makerName);
    }
</script>

<div class="artifact-card" class:open={isOpen} class:mine use:watch>
    {#if picture || pictureShown}
        <div class="picture" hidden={!pictureShown}>
            {#if picture}
                <img
                    src={picture}
                    alt=""
                    draggable="false"
                    data-testid="artifactCardPicture"
                    on:load={() => (loadedFor = shownCard.id)}
                    on:error={() => (broken = picture)}
                />
            {/if}
        </div>
    {/if}
    <!-- Its hit area covers the whole card, the picture too -->
    <button
        type="button"
        class="foot"
        class:open={isOpen}
        aria-label={$LL.chat.artifacts.cardAria({ title: shownCard.title, version: shownCard.version })}
        data-testid="artifactCard"
        on:click={open}
    >
        <span class="text">
            <span class="name" dir="auto">{shownCard.title}</span>
            <span class="sub">
                <span class="kind" aria-hidden="true"><svelte:component this={KindIcon} font-size="1em" /></span>
                <span class="line">{sub}</span>
            </span>
        </span>
        <span class="cta">{$LL.chat.artifacts.cardOpen()}</span>
    </button>
</div>

<style>
    .artifact-card {
        position: relative;
        display: flex;
        flex-direction: column;
        container-type: inline-size;
        width: 100%;
        min-width: 230px;
        box-sizing: border-box;
        overflow: hidden;
        border: 1px solid rgba(167, 139, 250, 0.26);
        border-radius: 20px;
        background: #211d30;
        box-shadow: 0 14px 34px -14px rgba(0, 0, 0, 0.7);
        color: #fff;
    }
    /* Soft violet when it is the one that is open. */
    .artifact-card.open {
        border-color: rgba(167, 139, 250, 0.75);
        background: #2a2244;
    }
    .artifact-card.mine {
        border-color: rgba(255, 255, 255, 0.24);
    }
    .artifact-card:focus-within {
        outline: 2px solid #c4b5fd;
        outline-offset: 2px;
    }
    /* One shape whatever the card's width, as Orbit takes it */
    .picture {
        aspect-ratio: 370 / 221;
        overflow: hidden;
        background: linear-gradient(150deg, #2f2845, #1d1a2a);
    }
    .picture[hidden] {
        display: none;
    }
    .picture img {
        display: block;
        width: 100%;
        height: 100%;
        object-fit: cover;
        object-position: top;
    }
    .foot {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        box-sizing: border-box;
        margin: 0;
        padding-block: 12px;
        padding-inline: 14px 12px;
        border: 0;
        background: transparent;
        color: inherit;
        font: inherit;
        text-align: start;
        cursor: pointer;
    }
    .foot::after {
        content: "";
        position: absolute;
        inset: 0;
        z-index: 1;
    }
    .foot:focus-visible {
        outline: none;
    }
    .text {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
    }
    .name {
        font-size: 15.5px;
        font-weight: 700;
        line-height: 1.25;
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        overflow: hidden;
        overflow-wrap: anywhere;
        text-align: start;
    }
    .sub {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-top: 2px;
        font-size: 13.5px;
        line-height: 1.38;
        color: rgba(255, 255, 255, 0.62);
    }
    .kind {
        flex: none;
        font-size: 15px;
        display: grid;
        place-items: center;
    }
    /* A long name with no spaces breaks rather than running under Open. */
    .line {
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .cta {
        flex: none;
        display: inline-flex;
        align-items: center;
        height: 36px;
        padding: 0 16px;
        border-radius: 99px;
        background: linear-gradient(90deg, #8629fc, #4156f6);
        box-shadow: 0 8px 24px -10px rgba(134, 41, 252, 0.7);
        font-size: 13.5px;
        font-weight: 700;
        white-space: nowrap;
    }
    @media (pointer: fine) {
        .cta {
            height: 32px;
            padding: 0 14px;
        }
    }
    /* A narrow chat leaves the card less room: tighter, so the line under the title stays on one line. */
    @container (max-width: 279px) {
        .foot {
            gap: 8px;
            padding-inline: 10px 8px;
        }
        .name {
            font-size: 14.5px;
        }
        .sub {
            gap: 4px;
            font-size: 12.5px;
        }
        .cta {
            padding: 0 11px;
        }
    }
    /* On a computer the chat's own text is 14px: the title is no larger than that at any width, and the rest is smaller. */
    @media (pointer: fine) {
        .name {
            font-size: 14px;
        }
        .sub,
        .cta {
            font-size: 12px;
        }
        .kind {
            font-size: 13px;
        }
    }
</style>
