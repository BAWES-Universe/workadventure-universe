<script lang="ts">
    import { getContext, hasContext } from "svelte";
    import LL from "../../i18n/i18n-svelte";
    import { coWebsites } from "../Stores/CoWebsiteStore";
    import { ArtifactCoWebsite } from "../WebRtc/CoWebsite/ArtifactCoWebsite";
    import type { ArtifactChat } from "./ArtifactApi";
    import { artifactBadge } from "./artifactBadge";
    import type { ArtifactCard } from "./artifactCard";
    import ChatCardButton from "./ChatCardButton.svelte";
    import { ARTIFACT_CHAT_CONTEXT, type ArtifactChatOf } from "./artifactChatContext";
    import { refreshLinkedArtifactCard } from "./artifactLinkCard";
    import { openArtifactFromCard } from "./openArtifact";

    /** A bot's artifact as a card in the chat: tap it to open the artifact in the window. */
    export let card: ArtifactCard;
    /** The name of the bot that sent the message, when the card itself does not say. */
    export let makerName: string | undefined = undefined;
    /** A card for a pasted share link (game #1582): it names its maker instead of a version, and says when it is open.
        The second line never names the kind: the badge already says it (game #1494). */
    export let fromLink = false;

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
    $: badge = artifactBadge(shownCard.kind, $LL);
    $: linkMaker = shownCard.maker ?? makerName;
    $: sub =
        fromLink && linkMaker
            ? (isOpen ? $LL.chat.artifacts.linkCardLineOpen : $LL.chat.artifacts.linkCardLine)({ maker: linkMaker })
            : $LL.chat.artifacts.cardLine({ version: shownCard.version });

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

<ChatCardButton
    {badge}
    title={shownCard.title}
    {sub}
    ariaLabel={$LL.chat.artifacts.cardAria({ title: shownCard.title, version: shownCard.version })}
    open={isOpen}
    testid="artifactCard"
    on:click={open}
/>
