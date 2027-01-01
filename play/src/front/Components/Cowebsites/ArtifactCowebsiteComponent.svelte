<script lang="ts">
    import { onDestroy, onMount, tick } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import type { ArtifactCoWebsite } from "../../WebRtc/CoWebsite/ArtifactCoWebsite";
    import {
        ArtifactRequestError,
        artifactLink,
        fetchArtifact,
        fetchArtifactCode,
        fetchArtifactVersions,
        publishArtifact,
        restoreArtifactVersion,
        shareArtifact,
        unpublishArtifact,
        type ArtifactOpenScope,
        type ArtifactVersionInfo,
        type OpenedArtifact,
        type ArtifactAiApproval,
    } from "../../Artifacts/ArtifactApi";
    import { observeArtifactRender } from "../../Artifacts/artifactRender";
    import { artifactBadge } from "../../Artifacts/artifactBadge";
    import { artifactCredit, brickCalled, personNameToShow } from "../../Artifacts/artifactCredit";
    import {
        ARTIFACT_LEFT,
        ARTIFACT_RELOADED,
        artifactHolderDocument,
        HOLDER_SANDBOX,
        otherSite,
    } from "../../Artifacts/artifactHolder";
    import { pagePayments } from "../../Artifacts/PagePayments";
    import { describePayLine, type PayAction } from "../../Artifacts/payLineView";
    import { pageAi } from "../../Artifacts/PageAi";
    import PageAiSheet from "../../Artifacts/PageAiSheet.svelte";
    import { nearbyPeopleNames } from "../../Artifacts/nearbyPeople";
    import type { ArtifactKind } from "../../Artifacts/artifactCard";
    import { changesSince, publishStateOf, publishWhen } from "../../Artifacts/publishState";
    import { mayOfferSendTo } from "../../Artifacts/sendTo";
    import { openSendTo } from "../../Artifacts/sendToStore";
    import { codeKindOfArtifact, codeLinesOf } from "../../FileViewer/codeHighlight";
    import DocumentText from "../../Artifacts/DocumentText.svelte";
    import TeamCopyBar from "../../Artifacts/Library/TeamCopyBar.svelte";
    import TeamCopyShare from "../../Artifacts/Library/TeamCopyShare.svelte";
    import { renderMarkdown } from "../../FileViewer/textFiles";
    import { versionMenuRoom, VERSION_MENU_MIN_ROOM } from "../../Artifacts/versionMenuRoom";
    import { chatOwnSheetHeightStore } from "../../Chat/ChatSheetStore";
    import { windowSize } from "../../Stores/CoWebsiteStore";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { askOpenHereForRoom } from "../../Stores/OpenHereSheetStore";
    import DiscoverStatus from "../../Artifacts/Discover/DiscoverStatus.svelte";
    import { discoverWords as galleryWords } from "../../../i18n/discover";
    import SharePicture from "../../Artifacts/SharePicture.svelte";
    import { publicVersion, sharePictureWords } from "../../Artifacts/sharePicture";
    import DiscoverShare from "../../Artifacts/Discover/DiscoverShare.svelte";
    import { discoverShare } from "../../Artifacts/Discover/shareState";
    import { publishWarning, statusTitle } from "../../Artifacts/Discover/share";
    import { discoverWords } from "../../../i18n/discoverShare";
    import OpenHereRow from "../EmbedScreens/OpenHereRow.svelte";
    import OpenHereItemIcon from "../EmbedScreens/OpenHereItemIcon.svelte";
    import {
        fileNameOf,
        markdownFile,
        markdownTables,
        saveFile,
        spreadsheetFile,
    } from "../../Artifacts/artifactDownload";
    import CodeView from "./FileViewer/CodeView.svelte";
    import ArtifactLeftScreen from "./ArtifactLeftScreen.svelte";
    import {
        IconAlertTriangle,
        IconCheck,
        IconCode,
        IconCopy,
        IconDownload,
        IconEye,
        IconEyeOff,
        IconHistory,
        IconDots,
        IconLock,
        IconLink,
        IconLoader,
        IconRefresh,
        IconShare,
    } from "@wa-icons";

    export let actualCowebsite: ArtifactCoWebsite;
    export let visible: boolean;

    /** Below this panel width (a phone) the row keeps to Versions. */
    const COMPACT_WIDTH = 440;
    /** The most lines of code drawn at once; a mini app is one file, so this is only a guard. */
    const MAX_CODE_LINES = 4000;
    /** How long Copy link reads "Link copied", as on the invite bar. */
    const COPIED_FOR_MS = 3000;
    /** A "Just you" address is asked for again this long before it stops, or a tenth of its life if that is less. */
    const RENEW_LEAD_MS = 60_000;
    /** Never asked for again sooner than this, however short its life. */
    const RENEW_MIN_WAIT_MS = 10_000;
    /** A new address that could not be fetched is asked for again after this long. */
    const RENEW_RETRY_MS = 30_000;
    /** The longest wait a browser's timer takes. */
    const MAX_TIMER_MS = 2 ** 31 - 1;
    /** How the artifacts' server says its owner keeps one to themselves, to someone in the chat it was made in. */
    const KEPT_PRIVATE = "kept_private";
    /** The code of a 404 that says its owner took the page back; any other 404 only says it is not there (it may never have been, or was removed). */
    const UNPUBLISHED = "unpublished";
    /**
     * How it says "Just you" cannot be had from it as it is: it is set up without what private files need, or it does not
     * know the choice yet. Nothing changed then.
     */
    const NO_PRIVATE_FILES = ["private_files_not_configured", "invalid_open_scope"];

    const id = actualCowebsite.artifactId;
    const versionStore = actualCowebsite.version;
    const summaryStore = actualCowebsite.summary;
    const link = artifactLink(id);

    let panelWidth = 0;
    let panelHeight = 0;
    let phase: "opening" | "ready" | "failed" = "opening";
    /** `private`: its owner keeps it to themselves ("Just you"), said to someone in the chat it was made in. */
    let failure: "gone" | "private" | "offline" = "offline";
    let opened: OpenedArtifact | undefined;
    let everOpened = false;
    let render: ReturnType<typeof observeArtifactRender>;
    let documentElement: HTMLDivElement | undefined;
    let versions: ArtifactVersionInfo[] | undefined;
    let versionsFailed = false;
    /** Another version was asked for and could not be opened; the one that was showing stays. */
    let switchFailed = false;
    let menuOpen = false;
    /** The owner asked to restore the version showing, and the answer is on its way. */
    let restoring = false;
    let restoreFailed = false;
    /** The owner's Share list is open (one list drops down at a time). */
    let shareOpen = false;
    let pickingPicture = false;
    let stoppedSharing = false;
    let noticeTimer: ReturnType<typeof setTimeout> | undefined;
    function explainOldLinks() {
        if (stoppedSharing) return;
        stoppedSharing = true;
        noticeTimer = setTimeout(() => (stoppedSharing = false), 7500);
    }
    onDestroy(() => clearTimeout(noticeTimer));
    let discoverChoice: DiscoverShare | undefined;
    const discovery = discoverShare(id);
    let discoverTimer: ReturnType<typeof setInterval> | undefined;
    /** The Download list is open: only a document with a table has one, any other downloads its file at once. */
    let downloadOpen = false;
    let downloadButton: HTMLButtonElement | undefined;
    let downloadMenu: HTMLElement | undefined;
    /** A file is being made; a second tap waits for it. */
    let downloading = false;
    /** The short line under the document after a download: the file's name, or that it could not be made. */
    let downloadNote: { kind: "saved" | "failed"; name: string } | undefined;
    let downloadNoteTimer: ReturnType<typeof setTimeout> | undefined;
    /** How long the line stays. */
    const DOWNLOAD_NOTE_MS = 3000;
    /** A choice the owner just made, showing at once while it is on its way to be saved. */
    let pendingShare: ArtifactOpenScope | undefined;
    let shareFailed = false;
    /** The owner pressed Publish and the answer is on its way (game #2115). */
    let publishing = false;
    let publishFailed = false;
    /** The owner pressed Unpublish and the answer is on its way. */
    let unpublishing = false;
    let unpublishFailed = false;
    /** The Publish changes sheet is open: what changed since the last publish, who sees it, Preview, Unpublish. */
    let sheetOpen = false;
    /** A question waiting for a yes: take the page back from visitors, or restore the version showing. */
    let confirm: "unpublish" | "restore" | undefined;
    /** Counts the questions asked: a request belongs to the one that started it, and only that one is closed when it answers. */
    let confirmSerial = 0;
    /** Preview of what visitors will see (Published) against the owner's latest (Your changes), with Back and Publish changes. */
    let previewing: "published" | "changes" | undefined;
    /** The latest version the owner had in front of them when the preview opened: Publish changes publishes this one, never a newer one that came in meanwhile. */
    let previewReviewed: number | undefined;
    /** Set once the version in `previewReviewed` has really come on show in this preview: only then may Publish changes send it. */
    let previewSeen = false;
    /** The owner took the page back from visitors in this window (or an earlier look at the versions says it was once published). */
    let unpublishedHere = false;
    /** What the window says it just did: the receipt bar after a publish, and "Published just now" or "Restored just now" in the row. */
    let receipt: "updated" | "live" | undefined;
    let justHappened: "published" | "restored" | undefined;
    let flashTimer: ReturnType<typeof setTimeout> | undefined;
    /** How long the receipt bar and "just now" stay. */
    const FLASH_MS = 15_000;
    /** A visitor with the page open asks this often whether its owner changed what is published. */
    const VISITOR_POLL_MS = 20_000;
    /** A newer page was published while this visitor has it open: told with Load update, never swapped by itself. */
    let updateAvailable: OpenedArtifact | undefined;
    /** The visitor loaded the update just now: a short "You're on the latest." */
    let onLatestToast = false;
    let toastTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let polling = false;
    /** The page on show is a visitor's, at the latest it is shown: it is asked about now and then. */
    let watching = false;
    /** Its owner took the page back while a visitor had it open. */
    let offByOwner = false;
    /** The name the page's owner goes by, kept for the screen that says it is gone. */
    let lastOwnerName = "";
    let copied: "no" | "yes" | "failed" = "no";
    let copiedTimer: ReturnType<typeof setTimeout> | undefined;
    /** Counts the copies asked for and the times what they said was dropped: only the answer to the last copy still wanted is told. */
    let copyRequest = 0;
    /** The device has its own share sheet (phones, and most computers): Share sits beside Copy link, like invites. */
    const canShare = typeof navigator.share === "function";
    let menu: HTMLElement | undefined;
    let versionsButton: HTMLButtonElement | undefined;
    let shareButton: HTMLButtonElement | undefined;
    /** The safe choice of the question that is open (Unpublish, Restore): keyboard focus goes there when it opens, and back to Share when it closes. */
    let confirmCancel: HTMLButtonElement | undefined;
    let confirmWasOpen = false;
    let confirmDialog: HTMLElement | undefined;
    let confirmReturnTo: HTMLElement | null = null;
    /** How tall the list may be, so it ends above the chat where the chat covers the window. */
    let menuRoom: number | undefined;
    let coveredHeight = 0;
    /** The window was asked for room once while the list is open; it is not asked again until the list opens again. */
    let roomAsked = false;
    let codeOn = false;
    let text: { number: number; content: string } | undefined;
    let textFailed = false;
    let request = 0;
    /** Counts the openings that started: a visitor's look at what is published that was on its way when one started is out of date. */
    let lookTurn = 0;
    /** The version showing now; what the version asked for is compared with. Counts the tries to open again. */
    let shownNumber: number | undefined;
    let attempt = 0;
    let textAttempt = 0;
    let destroyed = false;
    /**
     * When the address on show stops working. A "Just you" artifact opens at an address made for that one opening
     * (game #1994); every other address goes on working, and has none.
     */
    let addressEndsAt: number | undefined;
    let renewTimer: ReturnType<typeof setTimeout> | undefined;
    /** Counts the times the version on show was opened again: only the answer to the last one is used. */
    let renewal = 0;
    /**
     * Count the owner's own choices that came back: who can open it, and what was published, each on its own. An answer to
     * opening that was on its way when one came back may be older than it, so it does not write that choice over
     * (`withNewerChoices`); a choice of the other kind is left as the answer says.
     */
    let sharedChoices = 0;
    let publishedChoices = 0;
    /** A renewal was asked for while another opening was on its way, and is still wanted if that one does not come on show. */
    let renewWhenFree = false;
    /** An opening started while a version was on show, and dropped its renewal: set when it starts, cleared when it comes on show. */
    let renewalDropped = false;
    /** Counts the openings that came on show: a checkout asked for by the page of one is never told to the page of another. */
    let opening = 0;
    /** The address on show has stopped and a new one is on its way: nothing is drawn from the old one meanwhile. */
    let addressOver = false;
    // The page tried to go to another website: the screen saying so takes its place until it is asked for again. It belongs
    // to the opening it happened in, so another version comes on show as usual.
    let leftFor: { opening: number; site: ReturnType<typeof otherSite> } | undefined;

    // A page that takes payments asks for its checkout by message (game #2044); only this window's own frame is listened to
    let frameElement: HTMLIFrameElement | null | undefined;
    // Whether the page in the frame on show has loaded: a frame has a window before its page is there, and a payment result
    // sent in that time reaches nobody. Cleared each time the frame is drawn again (a new element, or another address).
    let frameLoaded = false;
    // The version each opening put on show: a page that asks for a checkout says the version of the opening it belongs to (the one on
    // show when it first spoke), so a page still showing while another version comes in never says the newer one
    const openingVersions = new Map<number, number>();
    let frameDrawn: { element: HTMLIFrameElement | null | undefined; url: string | null | undefined } | undefined;
    function watchFrame(element: HTMLIFrameElement | null | undefined, url: string | null | undefined) {
        if (frameDrawn && frameDrawn.element === element && frameDrawn.url === url) return;
        frameDrawn = { element, url };
        frameLoaded = false;
    }
    $: watchFrame(frameElement, opened?.version.url);
    const payments = pagePayments({
        artifactId: id,
        chat: () => actualCowebsite.chat,
        frame: () => frameElement?.contentWindow,
        loaded: () => frameLoaded,
        opening: () => opening,
        openWindow: () => window.open("about:blank", "_blank"),
        // A signed-in buyer's account is the buyer; a guest's own recovery code is (kept in this browser, for this page)
        buyer: () => (localUserStore.isLogged() ? "account" : "guest"),
        // A guest's receipt link opens Orbit's public page, which only exists where the link opens something (`linkOpens`)
        pageUrl: () => (linkOpens ? link : undefined),
        // The version of the page that asked: Orbit never charges terms set on a newer one on it, and makes no new order for a
        // page that does not say which version it shows
        shownVersion: (at) => openingVersions.get(at),
    });
    const payLine = payments.line;
    // The line under the page: what it says and what can be pressed (the approved mock M1)
    let receiptCopied = false;
    // The receipt link, shown to be selected by hand when the browser would not copy it: it is the guest's way back to the purchase on another device
    let receiptByHand: string | undefined;
    let receiptTimer: ReturnType<typeof setTimeout> | undefined;
    $: if (!$payLine.paid) {
        receiptCopied = false;
        receiptByHand = undefined;
    }
    $: payView = describePayLine(
        $payLine,
        {
            copied: receiptCopied,
            locale: $locale,
            owner: opened?.you.owner ? { maker: makerName } : undefined,
            // A receipt link kept on the line is not offered while the page's link opens nothing
            linkOpens,
        },
        $LL.chat.artifacts
    );
    function payAction(action: PayAction) {
        if (action.kind === "check") payments.checkPayment();
        else if (action.kind === "restore") payments.restorePurchase();
        else if (action.kind === "copy") copyReceipt();
        else if (action.kind === "latest") openLatest();
    }
    /** The page was updated since it was opened: open what this person is shown now, fresh from Orbit, and clear the line. */
    function openLatest() {
        payments.dismiss();
        void load(undefined);
    }
    function copyReceipt() {
        const receipt = payments.receiptLink();
        if (!receipt) return;
        // The paid line this copy was started from: a guest's receipt link is the same for every checkout of this page, so it is the line that tells
        // whether the outcome still belongs to what the buyer sees
        const copiedFrom = $payLine.paid;
        const copying = navigator.clipboard?.writeText(receipt) ?? Promise.reject(new Error("No clipboard"));
        copying.then(
            () => {
                // Only for the line that was being copied from: a new checkout may have taken the line since
                if (destroyed || $payLine.paid !== copiedFrom) return;
                receiptByHand = undefined;
                receiptCopied = true;
                if (receiptTimer) clearTimeout(receiptTimer);
                receiptTimer = setTimeout(() => (receiptCopied = false), 8_000);
            },
            () => {
                if (destroyed || $payLine.paid !== copiedFrom) return;
                receiptByHand = receipt;
            }
        );
    }
    /** A page that reloads itself is looked after like a frame that loads again. */
    function onHolderMessage(event: MessageEvent) {
        if (!frameElement || event.source !== frameElement.contentWindow) return;
        const said: unknown = event.data;
        if (said === ARTIFACT_RELOADED) redrawIfStopped();
        else if (typeof said === "object" && said && "universe" in said && said.universe === ARTIFACT_LEFT) {
            const to = "to" in said ? String(said.to) : "";
            leftFor = { opening, site: otherSite(to, opened?.version.url ?? "") };
        }
    }

    // A "Just you" address is made for one drawing, and not every browser may draw it twice (as with Code view): a page
    // that opens at one is asked for again
    function backToThePage() {
        leftFor = undefined;
        if (addressEndsAt !== undefined) drawFromNewAddress();
    }
    // A page with an AI job (item 45): the page asks by message too, and the server holds the job, the limits and the key
    const ai = pageAi({
        artifactId: id,
        chat: () => actualCowebsite.chat,
        frame: () => frameElement?.contentWindow,
    });
    const aiView = ai.view;
    /** The "AI in this page" screen; `publish` when Publish opened it, so it goes on to publish once it is answered. */
    let aiSheet: { publish?: { copyAfter: boolean } } | undefined;
    let aiSaving = false;
    let aiFailure: "changed" | "failed" | undefined;
    let aiStopFailed = false;
    /** The owner chose "Publish without the AI": this publish does not ask again. */
    let aiSkipped = false;
    // Where the job stands, read again for each version that comes on show (a change of the page may have changed the job)
    let aiLookedAt = -1;
    function lookAtAi(at: number) {
        if (aiLookedAt === at) return;
        aiLookedAt = at;
        void ai.load();
    }
    $: if (phase === "ready" && (kind === "app" || kind === "page")) lookAtAi(opening);
    $: aiOwner = opened?.you.owner ? $aiView.owner : undefined;
    $: aiFinished = !!aiOwner && aiOwner.usesPerDay !== null && aiOwner.usedToday >= aiOwner.usesPerDay;
    $: showAi = phase === "ready" && !codeOn && (kind === "app" || kind === "page") && $aiView.state !== "none";

    function openAiSheet(publishing?: { copyAfter: boolean }) {
        aiFailure = undefined;
        aiStopFailed = false;
        menuOpen = false;
        sheetOpen = false;
        shareOpen = false;
        downloadOpen = false;
        aiSheet = publishing ? { publish: publishing } : {};
    }
    function allowAi(approval: ArtifactAiApproval) {
        const then = aiSheet?.publish;
        aiSaving = true;
        aiFailure = undefined;
        void ai.approve(approval).then((outcome) => {
            if (destroyed) return;
            aiSaving = false;
            if (outcome !== "ok") {
                aiFailure = outcome;
                return;
            }
            aiSheet = undefined;
            if (then) publish(then.copyAfter);
        });
    }
    function publishWithoutAi() {
        const then = aiSheet?.publish;
        aiSheet = undefined;
        if (!then) return;
        aiSkipped = true;
        publish(then.copyAfter);
        aiSkipped = false;
    }
    function stopAi() {
        aiStopFailed = false;
        void ai.stop().then((outcome) => {
            if (!destroyed) aiStopFailed = outcome !== "ok";
        });
    }

    /** The page on show saying it was drawn (artifactRender). */
    const onDrawn = (event: MessageEvent) => render?.said(event, frameElement);
    onMount(() => {
        window.addEventListener("message", payments.onMessage);
        window.addEventListener("message", onHolderMessage);
        window.addEventListener("message", ai.onMessage);
        window.addEventListener("message", onDrawn);
        return () => {
            window.removeEventListener("message", payments.onMessage);
            window.removeEventListener("message", onHolderMessage);
            window.removeEventListener("message", ai.onMessage);
            window.removeEventListener("message", onDrawn);
        };
    });

    onDestroy(() => {
        discovery.connect(false, { kind: "none" }, $locale);
        if (discoverTimer) clearInterval(discoverTimer);
        payments.destroy();
        ai.destroy();
        destroyed = true;
        if (copiedTimer) clearTimeout(copiedTimer);
        if (flashTimer) clearTimeout(flashTimer);
        if (toastTimer) clearTimeout(toastTimer);
        if (pollTimer) clearInterval(pollTimer);
        if (receiptTimer) clearTimeout(receiptTimer);
        if (downloadNoteTimer) clearTimeout(downloadNoteTimer);
        renewIn(undefined);
    });

    $: compact = panelWidth > 0 && panelWidth < COMPACT_WIDTH;
    $: kind = (opened?.artifact.kind ?? $summaryStore.kind) as ArtifactKind | undefined;
    $: makerName = opened?.artifact.makerName ?? $summaryStore.makerName ?? "";
    $: title = opened?.artifact.title ?? $summaryStore.title;
    // Who it is by: the person who asked for it with the Brick, so that a page passed on is never read as the reader's own
    $: credit = artifactCredit(
        {
            maker: makerName,
            owner: opened ? opened.artifact.owner?.name : $summaryStore.ownerName,
            yours: opened ? opened.you.owner : $summaryStore.yours,
        },
        $LL.chat.artifacts
    );
    $: shown = opened?.version;
    // A newer version may have been made while the window stayed open, and the list of versions is where that shows
    $: latest = (versions ?? []).reduce(
        (newest, version) => Math.max(newest, version.number),
        opened?.artifact.version ?? 0
    );
    $: isLatest = shown !== undefined && shown.number === latest;
    // The version a preview publishes is the one the owner has really had in front of them: made known by the sheet's list of
    // versions (`previewReviewed`) is not the same as opened. Opened is the page on show being that very version, on either side.
    $: if (!previewing) previewSeen = false;
    $: if (previewing && previewReviewed !== undefined && shown?.number === previewReviewed) previewSeen = true;
    $: previewPublishable = !!previewing && previewSeen && previewReviewed !== undefined;
    $: badge = artifactBadge(kind, $LL);
    $: openScope = pendingShare ?? opened?.artifact.openScope;
    // What the owner published (game #2115): people who open it only by its link see this version, not the latest. Told to
    // its owner alone, who is the only one who sees any of what follows.
    $: published = opened?.artifact.published ?? undefined;
    // "Anyone with the link" is the only way out of "Just you" now: what an older artifact was set to, "Public", opens for
    // the same people (game #2115) and reads the same
    $: sharedByLinkNow = openScope === "link" || openScope === "public";
    // Where the page stands for people who open it by its link (Publish round 2): published (and whether the latest has
    // changes that are not), not published at all, or an older page that still shows every change right away.
    $: publishState = publishStateOf({
        openScope,
        published,
        followsLatest: opened?.artifact.followsLatest,
        latest,
    });
    // Whether the link shows anything to a visitor, and so whether it can be copied or shared. Anyone else is told what was
    // published, and the owner alone whether that version is still there.
    $: linkOpens = opened?.you.owner
        ? publishState.kind === "published" || publishState.kind === "live"
        : mayOfferSendTo({ owner: false, openScope, published, followsLatest: opened?.artifact.followsLatest });
    $: unpublishedChanges = publishState.kind === "published" && publishState.changes;
    $: lastPublished = publishState.kind === "published" ? when(publishState.at) : "";
    // The line under the name on the Send to sheet: who made it, and where it stands for the people who get its link
    $: sendLine = ((): string => {
        const by = credit;
        // Only its owner is told what was published
        if (!opened?.you.owner) return by;
        const state =
            publishState.kind === "published"
                ? publishState.changes
                    ? $LL.chat.artifacts.unpublishedChanges()
                    : $LL.chat.artifacts.tagPublished()
                : publishState.kind === "live"
                ? $LL.chat.artifacts.liveLink()
                : publishState.kind === "notPublished"
                ? $LL.chat.artifacts.notPublishedShort()
                : $LL.chat.artifacts.justYou();
        return `${by} · ${state}`;
    })();
    $: discovery.connect(visible && !!opened?.you.owner && phase === "ready", publishState, $locale);
    $: gallery = galleryWords($locale);
    // "Isn't shared with you" only answers a link someone followed. Elsewhere (their own list or calendar, or a page
    // that was showing and is gone) the plain "can't open" screen blames nobody and asks nobody for access.
    $: denied =
        phase === "failed" &&
        failure !== "offline" &&
        !offByOwner &&
        !everOpened &&
        actualCowebsite.fromLink &&
        !actualCowebsite.chat;
    $: if (denied) summaryStore.set({ title: gallery.deniedTitle, kind: undefined, makerName: undefined });
    $: discoverCopy = discoverWords($locale);
    $: ownerStatus = opened?.you.owner ? $discovery.status : undefined;
    $: discoverLine =
        ownerStatus && ownerStatus.on
            ? statusTitle(ownerStatus, $discovery.shelves, $locale.startsWith("ar") ? "ar" : "en", discoverCopy)
            : "";
    $: discoverWarning = publishWarning(ownerStatus || undefined, discoverCopy);
    // Reuse this window's visitor refresh cadence. A failed read may retry, a write never does.
    $: watchDiscover(
        visible &&
            !!opened?.you.owner &&
            (shareOpen ||
                ownerStatus?.state === "checking" ||
                ownerStatus?.state === "cant_verify" ||
                !!ownerStatus?.held)
    );
    function watchDiscover(watch: boolean) {
        if (watch && !discoverTimer) discoverTimer = setInterval(() => void discovery.read(), VISITOR_POLL_MS);
        if (!watch && discoverTimer) {
            clearInterval(discoverTimer);
            discoverTimer = undefined;
        }
    }
    $: ownerName = personNameToShow(opened?.artifact.owner?.name) ?? makerName;
    $: if (ownerName) lastOwnerName = ownerName;
    // The row under the page's name says who made it and when: when its owner last edited it (a visitor: when it was published).
    $: visitorView = !!opened && !opened.you.owner && !opened.you.inChat;
    $: everPublished = unpublishedHere || (versions ?? []).some((version) => !!version.publishedAt);
    $: line = ((): string => {
        if (!shown) return makerName ? credit : "";
        const by = credit;
        let about: string;
        if (justHappened === "restored") about = $LL.chat.artifacts.restoredNow();
        else if (justHappened === "published")
            about = $LL.chat.artifacts.publishedWhen({ when: $LL.chat.artifacts.justNow() });
        else if (opened?.you.owner && publishState.kind === "notPublished" && everPublished) {
            about = $LL.chat.artifacts.notPublishedShort();
        } else {
            const at = when(opened?.artifact.updatedAt);
            about = !at
                ? ""
                : visitorView
                ? $LL.chat.artifacts.publishedWhen({ when: at })
                : $LL.chat.artifacts.edited({ when: at });
        }
        return about ? `${by} · ${about}` : by;
    })();
    // The question (Unpublish, Restore) takes keyboard focus when it opens, and gives it back to where it was when it closes
    // (Share if that is gone). Focus is only given back when it was in the question: a question that closes while the person is
    // elsewhere does not pull it into the window.
    $: if (!!confirm !== confirmWasOpen) {
        confirmWasOpen = !!confirm;
        if (confirm) {
            // (Nothing focused means the page itself holds it: there is nothing to go back to but Share)
            const was = document.activeElement;
            confirmReturnTo = was instanceof HTMLElement && was !== document.body ? was : null;
            void tick().then(() => {
                if (!destroyed && confirm) confirmCancel?.focus();
            });
        } else {
            const hadFocus = !!confirmDialog && confirmDialog.contains(document.activeElement);
            const back = confirmReturnTo;
            confirmReturnTo = null;
            void tick().then(() => {
                if (destroyed || !hadFocus) return;
                (back?.isConnected ? back : shareButton)?.focus();
            });
        }
    }

    /** Escape closes the question, and Tab stays between its buttons: the page behind it is not reached while it is open. */
    function confirmKeydown(event: KeyboardEvent) {
        if (event.key === "Escape") {
            event.stopPropagation();
            confirm = undefined;
            return;
        }
        if (event.key !== "Tab" || !confirmDialog) return;
        const buttons = [...confirmDialog.querySelectorAll<HTMLButtonElement>("button:not([disabled])")];
        if (buttons.length === 0) return;
        const active = document.activeElement;
        if (event.shiftKey && active === buttons[0]) {
            event.preventDefault();
            buttons[buttons.length - 1].focus();
        } else if (!event.shiftKey && active === buttons[buttons.length - 1]) {
            event.preventDefault();
            buttons[0].focus();
        }
    }

    // What was just published is told only while it is the page on show: when a newer version came in meanwhile (a preview opened
    // on one, and published it), the page on show has changes that wait, and its bar says so instead of "it is out now"
    // (and while the link still opens something: switched to "Just you" it is not out any more)
    $: receiptHolds = !!receipt && !unpublishedChanges && linkOpens;
    // The owner's bars (one at a time): the page is viewed as it is now, and either was just published, or has changes that wait, or is not out yet
    $: showPublishBar =
        phase === "ready" &&
        !!opened?.you.owner &&
        isLatest &&
        !previewing &&
        !shareOpen &&
        !sheetOpen &&
        !confirm &&
        !receiptHolds &&
        (unpublishedChanges || publishState.kind === "notPublished");
    $: showReceipt = phase === "ready" && !!opened?.you.owner && receiptHolds && isLatest && !previewing;
    // "People in this chat" only while the owner is in the nearby chat it was made in, naming who is in it now;
    // otherwise the same choice reads "Just you", the only one who can open it then
    $: inItsChat =
        opened?.artifact.chatKind === "nearby" && opened.you.inChat && actualCowebsite.chat?.kind === "nearby";
    $: peopleHere = inItsChat && actualCowebsite.chat ? nearbyPeopleNames(actualCowebsite.chat.ref) : undefined;
    $: justYouHelp =
        opened?.artifact.chatKind === "dm"
            ? $LL.chat.artifacts.justYouDm({ maker: makerName })
            : opened?.artifact.chatKind === "nearby"
            ? $LL.chat.artifacts.justYouNearby()
            : "";
    // A document is drawn from its text, a drawing as a picture, a page or app in the locked frame.
    $: needsText = codeOn || kind === "markdown";
    // Download: of the version on show, made from its text. Dimmed until that text is here.
    $: textReady = !!text && !!opened && text.number === opened.version.number;
    $: documentTables = kind === "markdown" && textReady && text ? markdownTables(text.content) : [];
    // Send to a friend, a chat or a Brick: its owner always, anyone else only while it opens by its link (see mayOfferSendTo)
    $: canSendTo =
        kind === "markdown" &&
        !!opened &&
        mayOfferSendTo({
            owner: opened.you.owner,
            openScope: opened.artifact.openScope,
            published: opened.artifact.published,
            followsLatest: opened.artifact.followsLatest,
        });
    $: if (!textReady) downloadOpen = false;

    // Open when the window starts, and again whenever a version other than the one showing is asked for.
    $: syncVersion($versionStore, attempt);
    // Clearing a failure (a tap on Try again) reads the text again
    $: if (phase === "ready" && opened && needsText) ensureText(opened.version.number, textAttempt);

    function syncVersion(wanted: number | undefined, tries: number) {
        if (shownNumber !== undefined && (wanted === undefined || wanted === shownNumber)) {
            // Back to the version on show: an opening of another one that is still on its way is no longer wanted
            if (opened) {
                request++;
                phase = "ready";
                // The opening that was cancelled had dropped the renewal of the one on show
                lookAfterRenewal();
            }
            return;
        }
        void load(wanted, tries > 0 && shownNumber === undefined);
    }

    function ensureText(number: number, _attempt: number) {
        if (text?.number === number || textFailed) return;
        void loadText(number);
    }

    async function load(version: number | undefined, retrying = false): Promise<boolean> {
        const mine = ++request;
        // A look that a visitor's page made earlier (is the page still out?) may answer after this opening was asked for, with an
        // older state of the page: from the moment this one starts it is no longer wanted, so its answer cannot take the page away
        // from the opening that follows it. This opening has its own answer to say if the page is gone.
        lookTurn++;
        const choicesBefore = choicesNow();
        // A renewal of the version on show that is still on its way is out of date from the moment another opening starts:
        // if it answers "kept private" while this opening is still loading, it must not put away the opening that is coming.
        // One that is only waiting for its time is cancelled too, and renewAddress does nothing until this opening ends.
        renewal++;
        renewIn(undefined);
        // A version on show (if any) lost its renewal: it is set up again if this opening does not come on show
        renewalDropped = true;
        switchFailed = false;
        // A failed restore, and a question about restoring, were about the version that was showing
        restoreFailed = false;
        if (confirm === "restore") confirm = undefined;
        phase = "opening";
        render = undefined;
        const intent =
            visible && document.visibilityState === "visible" && !previewing && !retrying ? "window" : "lookup";
        try {
            const answer = await fetchArtifact(id, actualCowebsite.chat, version, intent);
            if (destroyed || mine !== request) return false;
            opened = withNewerChoices(answer, choicesBefore);
            everOpened = true;
            if (intent === "window" && visible) {
                render = observeArtifactRender(
                    id,
                    answer,
                    () =>
                        visible &&
                        !destroyed &&
                        phase === "ready" &&
                        !addressOver &&
                        !codeOn &&
                        !previewing &&
                        opened?.renderToken === answer.renderToken
                );
            }
            shownNumber = answer.version.number;
            // What this opening shows is newer than any renewal of a version that was on show before it: that one is not used,
            // also when the same version is on show again (1, then 2, then 1)
            renewal++;
            renewWhenFree = false;
            // This opening brings its own address and timer (watchAddress below): nothing was dropped that needs setting up again
            renewalDropped = false;
            opening++;
            openingVersions.set(opening, answer.version.number);
            if (openingVersions.size > 16) openingVersions.delete(openingVersions.keys().next().value as number);
            text = undefined;
            textFailed = false;
            summaryStore.set({
                title: answer.artifact.title,
                kind: answer.artifact.kind as ArtifactKind,
                makerName: answer.artifact.makerName,
                ownerName: answer.artifact.owner?.name ?? undefined,
                yours: answer.you.owner,
            });
            // What the window shows is now a concrete version, so a card for it can show as open.
            if ($versionStore !== answer.version.number) versionStore.set(answer.version.number);
            watchAddress(answer.version);
            updateAvailable = undefined;
            offByOwner = false;
            phase = "ready";
            return true;
        } catch (error) {
            if (destroyed || mine !== request) return false;
            failure = failureOf(error);
            if (failure === "private") {
                // Its owner made it "Just you" while it was open here: what was showing goes too
                putAway("private");
                return false;
            }
            if (opened && failure === "gone" && version === undefined && visitorView) {
                // A visitor's refresh to the latest that finds the page gone: it is put away, as the next look would do
                putAway("gone", saysUnpublished(error));
                return false;
            }
            if (opened) {
                // Another version could not be opened: keep the one showing, and say so.
                switchFailed = true;
                versionStore.set(opened.version.number);
                // A preview side that could not be opened is not the one selected: the page on show is
                if (previewing) {
                    previewing =
                        publishState.kind === "published" && opened.version.number === publishState.version
                            ? "published"
                            : "changes";
                }
                phase = "ready";
                // A renewal of the one showing that was due or on its way was dropped when this opening started: look after it again
                lookAfterRenewal();
                return false;
            }
            phase = "failed";
            return false;
        }
    }

    async function loadText(number: number) {
        const observation = render;
        try {
            const answer = await fetchArtifactCode(id, number, actualCowebsite.chat);
            if (destroyed || opened?.version.number !== number) return;
            text = { number, content: answer.content };
        } catch (error) {
            if (observation === render) render = undefined;
            console.warn("Could not read an artifact's text", error);
            if (!destroyed) textFailed = true;
            return;
        }
        if (observation && kind === "markdown") {
            await tick();
            if (observation === render) observation.document(documentElement);
        }
    }

    function failureOf(error: unknown): "gone" | "private" | "offline" {
        if (!(error instanceof ArtifactRequestError) || error.status !== 404) return "offline";
        return error.code === KEPT_PRIVATE ? "private" : "gone";
    }

    /** The answer itself says its owner took the page back: a plain "not found" does not say who or why. */
    function saysUnpublished(error: unknown): boolean {
        return error instanceof ArtifactRequestError && error.status === 404 && error.code === UNPUBLISHED;
    }

    /**
     * This person can no longer open it: what was showing is put away, and the window says why. `unpublished`: the answer says
     * its owner took it back; any other answer that it is gone gets the plain "can't open" screen, that blames nobody.
     */
    function putAway(why: "gone" | "private", unpublished = false) {
        request++;
        // Someone who had it open from its link, and the answer says its owner took it back (the screen says so, not "can't open")
        offByOwner = why === "gone" && visitorView && unpublished;
        updateAvailable = undefined;
        forgetAddress();
        opened = undefined;
        shownNumber = undefined;
        text = undefined;
        menuOpen = false;
        shareOpen = false;
        downloadOpen = false;
        sheetOpen = false;
        confirm = undefined;
        previewing = undefined;
        previewReviewed = undefined;
        failure = why;
        phase = "failed";
    }

    function retry() {
        offByOwner = false;
        forgetAddress();
        opened = undefined;
        shownNumber = undefined;
        textFailed = false;
        phase = "opening";
        attempt++;
    }

    function forgetAddress() {
        renewIn(undefined);
        addressEndsAt = undefined;
        addressOver = false;
    }

    /** The version on show was left without its renewal while another opening was on its way: set one up again. */
    function lookAfterRenewal() {
        // Nothing was dropped (the opening came on show, or the version was never opened again): the timer in place is the right one
        if (!renewalDropped) return;
        renewalDropped = false;
        // A page whose address stopped (addressOver) waits behind the loading line for the renewal that this opening cut off: it is set up again at once
        if (opened && (renewWhenFree || addressOver || (opened.version.url !== null && opened.version.urlHasMedia))) {
            renewIn(addressOver ? 0 : renewWait(opened.version));
        }
        renewWhenFree = false;
    }

    /**
     * How long until the version on show is to be renewed: from when its address stops (known, whatever happened to its timer meanwhile),
     * the same lead watchAddress uses; at once when that time has come. Only a renewal with no address end to go by waits the quick retry.
     */
    function renewWait(version: ArtifactVersionInfo): number {
        const life = version.urlLifeMs;
        if (addressEndsAt === undefined || life === undefined || !version.urlHasMedia) return RENEW_RETRY_MS;
        return Math.max(0, addressEndsAt - Math.min(RENEW_LEAD_MS, life / 10) - Date.now());
    }

    /** Opens the version on show again after `wait`, in place of any wait already set; with none, never. */
    function renewIn(wait: number | undefined) {
        if (renewTimer) clearTimeout(renewTimer);
        renewTimer = wait === undefined ? undefined : setTimeout(() => void renewAddress(), wait);
    }

    // A "Just you" artifact opens at an address made for that one opening, which stops after a while. A page with songs,
    // pictures or videos beside it goes on fetching them from there, so it is opened again at a new address just before
    // that. Any other page has all it needs already and is left alone: it is opened again only when its frame is drawn
    // again, by the game (toggleCode) or, after the address stopped, by the browser (redrawIfStopped).
    function watchAddress(version: ArtifactVersionInfo) {
        forgetAddress();
        const life = version.urlLifeMs;
        if (version.url === null || life === undefined) return;
        addressEndsAt = Date.now() + life;
        if (!version.urlHasMedia) return;
        const wait = Math.max(RENEW_MIN_WAIT_MS, life - Math.min(RENEW_LEAD_MS, life / 10));
        if (wait <= MAX_TIMER_MS) renewIn(wait);
    }

    function addressStopped(): boolean {
        return addressEndsAt !== undefined && Date.now() >= addressEndsAt;
    }

    /** The version on show is opened again where it is, quietly: its address stopped, or its files moved. */
    async function renewAddress() {
        renewIn(undefined);
        if (destroyed || shownNumber === undefined) return;
        // Another version is being opened: that one brings its own address; a renewal asked for meanwhile waits for its end
        if (phase === "opening") {
            renewWhenFree = true;
            return;
        }
        const turn = ++renewal;
        const choicesBefore = choicesNow();
        const number = shownNumber;
        // Dropped when another version came on show meanwhile, it was put away, or it was asked for again
        const stale = () => destroyed || turn !== renewal || shownNumber !== number;
        try {
            const answer = await fetchArtifact(id, actualCowebsite.chat, number);
            if (stale()) return;
            opened = withNewerChoices(answer, choicesBefore);
            watchAddress(answer.version);
        } catch (error) {
            if (stale()) return;
            const why = failureOf(error);
            if (why === "offline") {
                console.warn("Could not open an artifact again at a new address", error);
                renewIn(RENEW_RETRY_MS);
            } else {
                putAway(why, saysUnpublished(error));
            }
        }
    }

    /**
     * An answer to opening that was asked for before one of the owner's choices came back keeps that choice as it now is:
     * the answer may have been made before it.
     */
    function withNewerChoices(answer: OpenedArtifact, before: { shared: number; published: number }): OpenedArtifact {
        if (!opened) return answer;
        const sharedSince = sharedChoices !== before.shared;
        const publishedSince = publishedChoices !== before.published;
        if (!sharedSince && !publishedSince) return answer;
        return {
            ...answer,
            artifact: {
                ...answer.artifact,
                // `followsLatest` goes with both: a share change or a publish (or an Unpublish) writes it along with them. A share
                // change also writes what is published (it clears it when the link stops opening anything), so an older answer
                // must not bring back a publication that the share answer already cleared.
                ...(sharedSince
                    ? {
                          openScope: opened.artifact.openScope,
                          followsLatest: opened.artifact.followsLatest,
                          published: opened.artifact.published,
                      }
                    : {}),
                ...(publishedSince
                    ? { published: opened.artifact.published, followsLatest: opened.artifact.followsLatest }
                    : {}),
            },
        };
    }

    const choicesNow = () => ({ shared: sharedChoices, published: publishedChoices });

    /** Nothing is drawn from the address in hand any more: the version on show waits for a new one. */
    function drawFromNewAddress() {
        addressOver = true;
        void renewAddress();
    }

    // The browser draws the frame (or the drawing) again by itself. From an address that has stopped it shows nothing,
    // so nothing is drawn until it is opened again at a new one.
    function redrawIfStopped() {
        if (addressStopped()) drawFromNewAddress();
    }

    // The frame has loaded: what a checkout ended with while the buyer was in Code view (it has no frame then) is told to it now.
    // From an address that has stopped it shows nothing, so it waits for the frame of the new one.
    function onFrameLoad() {
        // From an address that has stopped it shows nothing: it is not a page that can hear anything
        frameLoaded = !addressStopped();
        if (frameLoaded) payments.frameReady();
        redrawIfStopped();
    }

    // The list drops down from the button. On a phone the window sits behind the chat, so the list ends above the chat,
    // and is measured again as the window or the chat moves.
    $: if ((menuOpen || shareOpen || sheetOpen) && menu)
        measureMenu(panelHeight, $windowSize.height, $chatOwnSheetHeightStore, compact && shareOpen);

    function measureMenu(_panelHeight: number, viewportHeight: number, chatHeight: number, bottomSheet: boolean) {
        const panel = menu?.parentElement;
        if (!menu || !panel) return;
        const rect = panel.getBoundingClientRect();
        // On phones the Share sheet grows up from the visible bottom, clear of chat.
        // Measure from the fixed header, not the sheet, whose height changes in the picker.
        coveredHeight = Math.max(0, rect.bottom - (viewportHeight - chatHeight));
        menuRoom = versionMenuRoom({
            menuTop: bottomSheet ? rect.top + 60 : menu.getBoundingClientRect().top,
            windowBottom: rect.bottom,
            viewportHeight,
            chatHeight,
        });
        if (menuRoom < VERSION_MENU_MIN_ROOM && !roomAsked) {
            roomAsked = true;
            askOpenHereForRoom();
        }
    }

    // A tap anywhere else puts the list away. A tap inside the app does not reach the game, so it leaves the list open.
    function onPointerDown(event: PointerEvent) {
        // A question waiting for a yes is answered with its own buttons, or by a tap on the dimmed page behind it
        if ((!menuOpen && !shareOpen && !downloadOpen && !sheetOpen) || confirm) return;
        const target = event.target;
        // The Library's sheets are drawn over the whole window, outside the menu they were opened from
        if (target instanceof Element && target.closest("[data-library-sheet]")) return;
        if (
            target instanceof Node &&
            (menu?.contains(target) ||
                downloadMenu?.contains(target) ||
                versionsButton?.contains(target) ||
                shareButton?.contains(target) ||
                downloadButton?.contains(target))
        ) {
            return;
        }
        menuOpen = false;
        shareOpen = false;
        downloadOpen = false;
        sheetOpen = false;
    }

    // A document with no table and nobody to send it to has one file to give, so a tap on Download gives it. Otherwise the person chooses.
    function toggleDownload() {
        if (!textReady || downloading) return;
        if (documentTables.length === 0 && !canSendTo) {
            void download("markdown");
            return;
        }
        downloadOpen = !downloadOpen;
        if (!downloadOpen) return;
        menuOpen = false;
        shareOpen = false;
        sheetOpen = false;
    }

    /**
     * Opens "Send to…" for the version on show: its file is made from that version's text (an older one is named as such), and
     * a link goes with the document's own link setting.
     */
    function sendToOthers() {
        if (!text || !opened || kind !== "markdown" || !canSendTo) return;
        const source = text.content;
        const name = fileNameOf(title ?? "", "md", isLatest ? undefined : opened.version.number);
        downloadOpen = false;
        openSendTo({
            fileName: name,
            makeFile: () => Promise.resolve(new File([markdownFile(source)], name, { type: "text/markdown" })),
            link: link
                ? {
                      url: link,
                      openScope: opened.artifact.openScope,
                      owner: opened.you.owner,
                      published: opened.artifact.published,
                      followsLatest: opened.artifact.followsLatest,
                      latest,
                  }
                : undefined,
            about: {
                title: title ?? "",
                line: sendLine,
                badge,
            },
        });
    }

    function showDownloadNote(kind: "saved" | "failed", name = "") {
        downloadNote = { kind, name };
        if (downloadNoteTimer) clearTimeout(downloadNoteTimer);
        downloadNoteTimer = setTimeout(() => (downloadNote = undefined), DOWNLOAD_NOTE_MS);
    }

    /** The file is made from the version that was on show when it was asked for, which is named when it is not the latest. */
    function download(what: "markdown" | "spreadsheet") {
        if (!text || !opened || downloading || kind !== "markdown") return;
        const source = text.content;
        const tables = documentTables;
        const name = fileNameOf(
            title ?? "",
            what === "markdown" ? "md" : "xlsx",
            isLatest ? undefined : opened.version.number
        );
        downloadOpen = false;
        downloading = true;
        // The flag is let go here, not inside the async part, so nothing reads it before a wait and writes it after
        void makeFile(what, source, tables, name).finally(() => {
            downloading = false;
        });
    }

    async function makeFile(
        what: "markdown" | "spreadsheet",
        source: string,
        tables: ReturnType<typeof markdownTables>,
        name: string
    ): Promise<void> {
        try {
            const blob =
                what === "markdown"
                    ? markdownFile(source)
                    : await spreadsheetFile(tables, (number) => $LL.chat.artifacts.tableTab({ number }));
            if (destroyed) return;
            saveFile(blob, name);
            showDownloadNote("saved", name);
        } catch (error) {
            console.warn("Could not make an artifact's file", error);
            if (!destroyed) showDownloadNote("failed");
        }
    }

    function toggleVersions() {
        menuOpen = !menuOpen;
        if (!menuOpen) return;
        unpublishFailed = false;
        shareOpen = false;
        sheetOpen = false;
        confirm = undefined;
        downloadOpen = false;
        roomAsked = false;
        menuRoom = undefined;
        void loadVersions();
    }

    async function loadVersions() {
        versionsFailed = false;
        try {
            versions = await fetchArtifactVersions(id, actualCowebsite.chat);
        } catch (error) {
            console.warn("Could not list an artifact's versions", error);
            versionsFailed = true;
        }
    }

    function toggleShare() {
        shareOpen = !shareOpen;
        pickingPicture = false;
        if (!shareOpen) return;
        void discovery.read();
        // (A failure of Unpublish is told in the menu that is open, and moves to the window when it closes: it is put away
        // by the next thing the owner opens or does, not by closing it)
        unpublishFailed = false;
        menuOpen = false;
        sheetOpen = false;
        confirm = undefined;
        downloadOpen = false;
        roomAsked = false;
        menuRoom = undefined;
        shareFailed = false;
        publishFailed = false;
        forgetCopy();
    }

    /** A time as the window tells it: "just now", "today 9:12 AM", "yesterday 6:40 PM", or the date. */
    function when(iso: string | undefined | null): string {
        return publishWhen(iso, $locale, {
            today: $LL.chat.artifacts.today(),
            yesterday: $LL.chat.artifacts.yesterday(),
            justNow: $LL.chat.artifacts.justNow(),
        });
    }

    /** What the window says it just did, for a little while: the receipt bar, "Published just now", "Restored just now". */
    function flash(what: "published" | "restored", bar?: "updated" | "live") {
        justHappened = what;
        receipt = bar;
        if (flashTimer) clearTimeout(flashTimer);
        flashTimer = setTimeout(() => {
            justHappened = undefined;
            receipt = undefined;
        }, FLASH_MS);
    }

    // Publishes the version the owner has on show, and only while it is the latest (`isLatest`): a newer one made meanwhile
    // (a bot's, say) has to be opened first (Back to latest), so nothing is ever published unseen. Only the owner has it, and never
    // their Brick; Orbit checks it again. `copyAfter`: "Publish and copy link" copies the link once it is out.
    function publish(copyAfter = false) {
        // From the preview the page shown may be the published one: what goes out is the latest the sheet listed when the
        // preview opened (`previewReviewed`), not one made since: that one has to be opened and looked at first. And only once
        // that version has come on show in the preview (`previewSeen`): a newer one the list revealed after the sheet opened
        // is never sent without having been opened.
        if (
            !opened ||
            publishing ||
            unpublishing ||
            pendingShare ||
            $discovery.pending ||
            !(previewing ? previewPublishable : isLatest)
        )
            return;
        // A page whose AI job waits for its owner's yes is asked about before it goes out
        if (!aiSkipped && aiOwner?.state === "waiting") {
            openAiSheet({ copyAfter });
            return;
        }
        const first = publishState.kind !== "published";
        const number = previewing ? previewReviewed ?? latest : opened.version.number;
        publishing = true;
        publishFailed = false;
        void publishArtifact(id, number, actualCowebsite.chat).then(
            (artifact) => {
                if (destroyed) return;
                publishing = false;
                if (!opened) return;
                publishedChoices++;
                // What visitors get of the page's AI changes with what is published
                if ($aiView.state !== "none") void ai.load();
                opened = {
                    ...opened,
                    artifact: {
                        ...opened.artifact,
                        // Only what was published: who can open it is not this answer's to say, and a choice made while
                        // it was on its way would be written over by it
                        published: artifact.published ? { ...artifact.published, available: true } : null,
                        followsLatest: artifact.followsLatest ?? false,
                    },
                };
                sheetOpen = false;
                shareOpen = false;
                flash("published", first ? "live" : "updated");
                if (previewing) {
                    previewing = undefined;
                    previewReviewed = undefined;
                    versionStore.set(latest);
                }
                // A copy that failed earlier (in Share), or is still on its way, is not this publish's: only "Publish and copy link"
                // makes a copy now, and a late answer to the older one must not say it failed (or worked) for this receipt
                forgetCopy();
                if (copyAfter) copyLink();
            },
            (error) => {
                if (destroyed) return;
                publishing = false;
                console.warn("Could not publish an artifact", error);
                publishFailed = true;
            }
        );
    }

    // Takes the page back from everyone who has its link, at once (also for those with it open). It can be published again.
    function unpublish() {
        if (!opened || unpublishing || publishing || pendingShare || $discovery.pending) return;
        // Yes is disabled while this runs, and a disabled button drops the keyboard focus to the page: keep it in the question
        confirmCancel?.focus();
        const asked = confirmSerial;
        unpublishing = true;
        unpublishFailed = false;
        void unpublishArtifact(id, actualCowebsite.chat).then(
            (artifact) => {
                if (destroyed) return;
                unpublishing = false;
                // The page is taken back whether or not its question is still open; only that question is closed
                closeAsked(asked);
                if (!opened) return;
                publishedChoices++;
                unpublishedHere = true;
                explainOldLinks();
                opened = {
                    ...opened,
                    artifact: { ...opened.artifact, published: artifact.published ?? null, followsLatest: false },
                };
                sheetOpen = false;
                previewing = undefined;
                previewReviewed = undefined;
                receipt = undefined;
                justHappened = undefined;
            },
            (error) => {
                if (destroyed) return;
                unpublishing = false;
                console.warn("Could not unpublish an artifact", error);
                unpublishFailed = true;
            }
        );
    }

    /** The Publish changes sheet: what changed since the last publish is read from the versions. */
    function openSheet() {
        void discovery.read();
        if (!isLatest) return;
        sheetOpen = true;
        shareOpen = false;
        menuOpen = false;
        downloadOpen = false;
        publishFailed = false;
        unpublishFailed = false;
        roomAsked = false;
        menuRoom = undefined;
        void loadVersions();
    }

    // Preview: the page as visitors see it (Published) beside the owner's latest (Your changes), then Back or Publish changes.
    function startPreview() {
        if (publishState.kind !== "published") return;
        sheetOpen = false;
        unpublishFailed = false;
        showPreview("published");
    }

    function showPreview(which: "published" | "changes") {
        if (publishState.kind !== "published") return;
        previewing = which;
        // Set when the preview opens (the sheet had listed the versions by then); switching sides keeps it
        if (previewReviewed === undefined) previewReviewed = latest;
        versionStore.set(which === "published" ? publishState.version : previewReviewed);
    }

    let previewPublishedButton: HTMLButtonElement | undefined;
    let previewChangesButton: HTMLButtonElement | undefined;

    /** The arrow keys switch between Published and Your changes (and Home and End go to either), like a group of radio buttons. */
    function previewKeydown(event: KeyboardEvent) {
        if (!previewing || event.altKey || event.ctrlKey || event.metaKey) return;
        const rtl = getComputedStyle(event.currentTarget as HTMLElement).direction === "rtl";
        let target: "published" | "changes" | undefined;
        if (event.key === "ArrowDown" || event.key === (rtl ? "ArrowLeft" : "ArrowRight")) {
            target = previewing === "published" ? "changes" : "published";
        } else if (event.key === "ArrowUp" || event.key === (rtl ? "ArrowRight" : "ArrowLeft")) {
            target = previewing === "changes" ? "published" : "changes";
        } else if (event.key === "Home") target = "published";
        else if (event.key === "End") target = "changes";
        if (!target) return;
        event.preventDefault();
        showPreview(target);
        (target === "published" ? previewPublishedButton : previewChangesButton)?.focus();
    }

    // When the side asked for with the keys could not be opened, the side on show is selected again, and it is the Tab stop: the
    // focus follows it, and is never left on a side that is not
    $: if (previewing) void tick().then(() => keepFocusOnPreviewStop(previewing));
    function keepFocusOnPreviewStop(side: "published" | "changes" | undefined) {
        if (destroyed || !side) return;
        const stop = side === "published" ? previewPublishedButton : previewChangesButton;
        const other = side === "published" ? previewChangesButton : previewPublishedButton;
        if (stop?.isConnected && other?.isConnected && document.activeElement === other) stop.focus();
    }

    function endPreview() {
        previewing = undefined;
        previewReviewed = undefined;
        versionStore.set(latest);
        sheetOpen = true;
    }

    // Saved at once, one choice at a time: the list shows the choice while it is on its way, and goes back if it fails.
    // `otherwise` is the choice to save instead when "Just you" cannot be had from the artifacts' server as it is.
    function setSharing(change: ArtifactOpenScope, otherwise?: ArtifactOpenScope) {
        // "Public" (an older choice) is "Anyone with the link" now, so tapping that row again changes nothing: it must not
        // become a plain link, which shows the latest version to everyone
        const now = opened?.artifact.openScope;
        if (
            !opened ||
            pendingShare ||
            publishing ||
            $discovery.pending ||
            change === now ||
            (change === "link" && now === "public")
        )
            return;
        const before = opened.artifact.openScope;
        pendingShare = change;
        shareFailed = false;
        forgetCopy();
        void shareArtifact(id, { openScope: change }, actualCowebsite.chat).then(
            (artifact) => {
                if (destroyed) return;
                pendingShare = undefined;
                if (!opened) return;
                sharedChoices++;
                opened = {
                    ...opened,
                    artifact: {
                        ...opened.artifact,
                        openScope: artifact.openScope,
                        // A link that is shared from now on opens nothing until it is published (and "Just you" has nothing to follow)
                        followsLatest: artifact.followsLatest ?? false,
                        published: artifact.published !== undefined ? artifact.published : opened.artifact.published,
                    },
                };
                if (
                    (before === "link" || before === "public") &&
                    artifact.openScope !== "link" &&
                    artifact.openScope !== "public"
                )
                    explainOldLinks();
                // To or from "Just you" its files move, and the address they had stops: the version on show is opened
                // again where they are now. A document is drawn from its text, and has no address.
                if ((before === "me" || artifact.openScope === "me") && kind !== "markdown") void renewAddress();
            },
            (error) => {
                if (destroyed) return;
                pendingShare = undefined;
                if (otherwise && error instanceof ArtifactRequestError && NO_PRIVATE_FILES.includes(error.code)) {
                    setSharing(otherwise);
                    return;
                }
                console.warn("Could not change who can open an artifact", error);
                shareFailed = true;
            }
        );
    }

    // Away from the chat it was made in, the first choice reads "Just you" for both ways of keeping it: with its chat,
    // where nobody else is, and to its owner alone. Picked after "Anyone with the link" it keeps the file itself to its
    // owner, so what the link gave out stops for good, and its line says so. Where that cannot be had, it goes back to
    // its chat, as before.
    function pickJustYou() {
        if (openScope === "link" || openScope === "public") setSharing("me", "chat");
    }

    /** What was said about copying the link is put away, and the answer to a copy still on its way is not used. */
    function forgetCopy() {
        copyRequest++;
        copied = "no";
        if (copiedTimer) clearTimeout(copiedTimer);
        copiedTimer = undefined;
    }

    function copyLink() {
        if (!link) return;
        const mine = ++copyRequest;
        const copying = navigator.clipboard?.writeText(link) ?? Promise.reject(new Error("No clipboard"));
        copying.then(
            () => {
                if (destroyed || mine !== copyRequest) return;
                copied = "yes";
                if (copiedTimer) clearTimeout(copiedTimer);
                copiedTimer = setTimeout(() => {
                    if (copied === "yes") copied = "no";
                }, COPIED_FOR_MS);
            },
            () => {
                if (!destroyed && mine === copyRequest) copied = "failed";
            }
        );
    }

    function shareLink() {
        if (!link) return;
        navigator.share({ title, url: link }).catch((error: unknown) => {
            // Closing the share sheet is not a failure: do not copy behind the person's back.
            if (error instanceof DOMException && error.name === "AbortError") return;
            copyLink();
        });
    }

    function pickVersion(number: number) {
        // The owner's list stays open: Restore sits on the row that is picked. Anyone else goes straight to the page.
        if (!opened?.you.owner) menuOpen = false;
        unpublishFailed = false;
        versionStore.set(number);
    }

    function backToLatest() {
        unpublishFailed = false;
        versionStore.set(latest);
    }

    // Restore asks first (the version's own title shows): the version showing becomes the latest again, as a new version made
    // from it. Nothing changes for visitors until the owner publishes.
    function askRestore() {
        if (!opened || restoring || isLatest) return;
        ask("restore");
        restoreFailed = false;
    }

    /** A question is opened: a new one, even where the same kind was just closed. */
    function ask(question: "unpublish" | "restore") {
        confirmSerial++;
        confirm = question;
        // What went wrong with an earlier Unpublish is not this question's
        if (question === "unpublish") unpublishFailed = false;
    }

    /** The question that started a request is closed when it answers; one opened since (another kind, or the same again) stays. */
    function closeAsked(serial: number) {
        if (confirmSerial === serial) confirm = undefined;
    }

    function restoreShown() {
        if (!opened || restoring) return;
        const number = opened.version.number;
        confirmCancel?.focus();
        const asked = confirmSerial;
        restoring = true;
        restoreFailed = false;
        void restoreArtifactVersion(id, number, actualCowebsite.chat).then(
            (answer) => {
                if (destroyed) return;
                restoring = false;
                closeAsked(asked);
                if ($versionStore !== number) {
                    // The person went on to another version meanwhile and stays there; the list shows the new one.
                    if (menuOpen) void loadVersions();
                    else versions = undefined;
                    return;
                }
                // The list is read again the next time it opens, with the new version in it. One opened while the
                // restore was on its way is put away, as picking a version does.
                menuOpen = false;
                versions = undefined;
                flash("restored");
                versionStore.set(answer.version.number);
            },
            (error) => {
                console.warn("Could not restore a version of an artifact", error);
                if (destroyed) return;
                restoring = false;
                // Said only over the version it was about, and in the question that was asked
                if ($versionStore === number) restoreFailed = true;
            }
        );
    }

    // A visitor with the page open: asked now and then whether its owner published something else, and only told (Load update).
    $: watching = phase === "ready" && !!opened && !opened.you.owner && !opened.you.inChat && isLatest;
    $: setPolling(watching);

    function setPolling(on: boolean) {
        if (on && !pollTimer) pollTimer = setInterval(() => void lookForUpdate(), VISITOR_POLL_MS);
        else if (!on && pollTimer) {
            clearInterval(pollTimer);
            pollTimer = undefined;
        }
    }

    async function lookForUpdate() {
        if (polling || destroyed || !opened || shownNumber === undefined || document.hidden) return;
        polling = true;
        const number = shownNumber;
        // An opening of the same number made since (the page was reloaded meanwhile) is not what this look was about
        const openingAtStart = opening;
        const turn = lookTurn;
        try {
            const answer = await fetchArtifact(id, actualCowebsite.chat);
            if (destroyed || shownNumber !== number || opening !== openingAtStart || turn !== lookTurn) return;
            updateAvailable = answer.version.number !== number ? answer : undefined;
        } catch (error) {
            if (destroyed || shownNumber !== number || opening !== openingAtStart || turn !== lookTurn) return;
            const why = failureOf(error);
            // A look that could not be made is not news: the next one tries again
            if (why !== "offline") putAway(why, saysUnpublished(error));
        } finally {
            // eslint-disable-next-line require-atomic-updates -- only this function sets it, and a second look waits for it
            polling = false;
        }
    }

    async function loadUpdate() {
        updateAvailable = undefined;
        // "You're on the latest" is only said when the newest version really came on show: a failed opening keeps the old one
        const loaded = await load(undefined);
        if (!loaded || destroyed || phase !== "ready") return;
        onLatestToast = true;
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => (onLatestToast = false), 4000);
    }

    function retryText() {
        textFailed = false;
        textAttempt++;
    }

    function toggleCode() {
        codeOn = !codeOn;
        retryText();
        // Back from the Code view the game draws the frame again itself. A private address is made for one drawing, and
        // not every browser keeps what ties a locked frame to it, so the frame is drawn from a new one.
        if (!codeOn && addressEndsAt !== undefined) drawFromNewAddress();
    }

    $: codeLines = text ? codeLinesOf(text.content) : [];
    $: documentHtml = kind === "markdown" && text ? renderMarkdown(text.content, { keepLineBreaks: true }) : "";
</script>

<svelte:window on:pointerdown={onPointerDown} />

<div
    class="artifact"
    class:hidden={!visible}
    bind:clientWidth={panelWidth}
    bind:clientHeight={panelHeight}
    data-testid="artifactPanel"
>
    <OpenHereRow name={denied ? gallery.deniedTitle : title} line={denied ? undefined : line} wrapLine>
        <span slot="icon"
            >{#if !denied}<OpenHereItemIcon {badge} />{/if}</span
        >
        {#if phase === "ready" && opened && !previewing}
            {#if visitorView && link && linkOpens}
                <button
                    type="button"
                    class="open-here-action"
                    title={$LL.chat.artifacts.copyLink()}
                    aria-label={copied === "yes" ? $LL.chat.artifacts.linkCopied() : $LL.chat.artifacts.copyLink()}
                    on:click={copyLink}
                >
                    {#if copied === "yes"}<IconCheck font-size="22" />{:else}<IconLink font-size="22" />{/if}
                </button>
            {/if}
            <button
                type="button"
                class="open-here-action"
                class:picked={menuOpen}
                title={visitorView ? gallery.menu : $LL.chat.artifacts.versions()}
                aria-label={visitorView ? gallery.menu : $LL.chat.artifacts.versions()}
                aria-expanded={menuOpen}
                data-testid="artifactVersions"
                bind:this={versionsButton}
                on:click={toggleVersions}
                >{#if visitorView}<IconDots font-size="22" />{:else}<IconHistory font-size="22" />{/if}</button
            >
            {#if opened.you.owner}
                <button
                    type="button"
                    class="open-here-action"
                    class:picked={shareOpen}
                    title={discoverLine || $LL.chat.artifacts.share()}
                    aria-label={$LL.chat.artifacts.share()}
                    aria-expanded={shareOpen}
                    data-testid="artifactShare"
                    bind:this={shareButton}
                    on:click={toggleShare}><IconShare font-size="22" /></button
                >
            {/if}
            {#if kind === "markdown"}
                <button
                    type="button"
                    class="open-here-action"
                    class:picked={downloadOpen}
                    title={$LL.chat.artifacts.download()}
                    aria-label={$LL.chat.artifacts.download()}
                    aria-expanded={documentTables.length > 0 || canSendTo ? downloadOpen : undefined}
                    disabled={!textReady || downloading}
                    data-testid="artifactDownload"
                    bind:this={downloadButton}
                    on:click={toggleDownload}><IconDownload font-size="22" /></button
                >
            {/if}
            {#if !compact}
                <button
                    type="button"
                    class="open-here-action"
                    class:picked={codeOn}
                    title={codeOn ? $LL.chat.artifacts.preview() : $LL.chat.artifacts.code()}
                    aria-label={codeOn ? $LL.chat.artifacts.preview() : $LL.chat.artifacts.code()}
                    aria-pressed={codeOn}
                    data-testid="artifactCode"
                    on:click={toggleCode}
                >
                    {#if codeOn}<IconEye font-size="22" />{:else}<IconCode font-size="22" />{/if}
                </button>
            {/if}
        {/if}
    </OpenHereRow>
    {#if phase === "ready" && opened?.you.owner && isLatest && !shareOpen && !sheetOpen && !previewing && !menuOpen}
        <DiscoverStatus
            controller={discovery}
            changing={publishing || unpublishing || !!pendingShare}
            onWhy={toggleShare}
        />
    {/if}
    {#if phase === "ready" && opened?.you.owner && shown && isLatest && !shareOpen && !sheetOpen && !previewing && !menuOpen}
        <TeamCopyBar
            artifactId={id}
            chat={actualCowebsite.chat}
            version={shown.number}
            title={shown.title ?? title}
            kind={opened.artifact.kind}
            {makerName}
        />
    {/if}
    {#if visitorView && link && linkOpens && copied === "failed" && !menuOpen}
        <div class="download-note" role="alert">{$LL.chat.artifacts.copyFailed()} <bdi>{link}</bdi></div>
    {/if}

    <!-- Drawn while the other side opens too: the bar the keys were pressed in stays, and keeps the keyboard focus -->
    {#if (phase === "ready" || phase === "opening") && opened && previewing}
        <div class="preview-bar" data-testid="artifactPreviewBar">
            <span>{$LL.chat.artifacts.previewBar()}</span>
            <!-- One Tab stop (the side on show); the arrow keys move between the two sides and choose, as radio buttons do -->
            <span class="seg" role="radiogroup" aria-label={$LL.chat.artifacts.previewBar()}>
                <button
                    type="button"
                    role="radio"
                    class:on={previewing === "published"}
                    aria-checked={previewing === "published"}
                    tabindex={previewing === "published" ? 0 : -1}
                    bind:this={previewPublishedButton}
                    on:keydown={previewKeydown}
                    data-testid="artifactPreviewPublished"
                    on:click={() => showPreview("published")}>{$LL.chat.artifacts.previewPublished()}</button
                >
                <button
                    type="button"
                    role="radio"
                    class:on={previewing === "changes"}
                    aria-checked={previewing === "changes"}
                    tabindex={previewing === "changes" ? 0 : -1}
                    bind:this={previewChangesButton}
                    on:keydown={previewKeydown}
                    data-testid="artifactPreviewChanges"
                    on:click={() => showPreview("changes")}>{$LL.chat.artifacts.previewChanges()}</button
                >
            </span>
        </div>
    {:else if phase === "ready" && opened && !isLatest}
        <div class="old-note" data-testid="artifactOldNote">
            <span>{$LL.chat.artifacts.oldVersionNote()}</span>
            <span class="old-actions">
                <button type="button" class="quiet" on:click={backToLatest}>{$LL.chat.artifacts.backToLatest()}</button>
                {#if opened.you.owner}
                    <button
                        type="button"
                        class="quiet"
                        disabled={restoring}
                        data-testid="artifactRestore"
                        on:click={askRestore}
                        >{#if restoring}<IconLoader font-size="16" class="spin" />{/if}
                        {$LL.chat.artifacts.restore()}</button
                    >
                {/if}
            </span>
        </div>
    {:else if showReceipt}
        <div class="old-note" role="status" data-testid="artifactReceipt">
            <span class="receipt-msg" data-testid="artifactReceiptMessage"
                ><span class="ok"
                    ><IconCheck font-size="18" />
                    {receipt === "live" ? $LL.chat.artifacts.live() : $LL.chat.artifacts.updated()}</span
                ><span class="receipt-stop" data-testid="artifactReceiptStop">{$LL.chat.artifacts.receiptStop()}</span
                ><span class="receipt-body">{$LL.chat.artifacts.anyoneSees()}</span></span
            >
            {#if link}
                <span class="old-actions">
                    <button type="button" class="go publish-pill" data-testid="artifactReceiptCopy" on:click={copyLink}>
                        {#if copied === "yes"}<IconCheck font-size="18" />
                            {$LL.chat.artifacts.linkCopied()}{:else}<IconCopy font-size="18" />
                            {$LL.chat.artifacts.copyLink()}{/if}
                    </button>
                </span>
            {/if}
            {#if link && copied === "failed"}
                <!-- The clipboard said no (Publish and copy link, or Copy link here): the link is there to copy by hand -->
                <p class="receipt-fail" role="alert">{$LL.chat.artifacts.copyFailed()}</p>
                <code class="link-text receipt-fail" data-testid="artifactReceiptLinkText">{link}</code>
            {/if}
        </div>
    {:else if showPublishBar}
        {#if unpublishedChanges}
            <div class="old-note" data-testid="artifactUnpublished">
                <span
                    ><span class="dot" /><b>{$LL.chat.artifacts.unpublishedChanges()}</b> · {$LL.chat.artifacts.lastPublished(
                        {
                            when: lastPublished,
                        }
                    )}</span
                >
                <span class="old-actions">
                    <button type="button" class="go publish-pill" data-testid="artifactPublishBar" on:click={openSheet}
                        >{$LL.chat.artifacts.publish()}</button
                    >
                </span>
            </div>
        {:else}
            <div class="old-note" data-testid="artifactNotPublished">
                <span
                    >{#if discoverWarning}{discoverWarning}{:else if everPublished}{$LL.chat.artifacts.notPublishedBar()}{:else}<b
                            >{$LL.chat.artifacts.notPublishedYet()}</b
                        >{/if}</span
                >
                <span class="old-actions">
                    <button
                        type="button"
                        class="go publish-pill"
                        disabled={publishing || !!pendingShare || !!$discovery.pending}
                        data-testid="artifactPublishBar"
                        on:click={() => publish()}
                        >{#if publishing}<IconLoader font-size="16" class="spin" />{/if}
                        {$LL.chat.artifacts.publish()}</button
                    >
                </span>
            </div>
        {/if}
    {/if}

    {#if phase === "ready" && opened && updateAvailable && !opened.you.owner}
        <div class="old-note" role="status" data-testid="artifactUpdateAvailable">
            <span><b>{$LL.chat.artifacts.updatedBy({ owner: ownerName })}</b></span>
            <span class="old-actions">
                <button type="button" class="go publish-pill" data-testid="artifactLoadUpdate" on:click={loadUpdate}
                    >{$LL.chat.artifacts.loadUpdate()}</button
                >
            </span>
        </div>
    {/if}

    {#if publishFailed && !shareOpen && !sheetOpen}
        <div class="old-note" role="alert" data-testid="artifactPublishFailed">
            <span>{$LL.chat.artifacts.publishFailed()}</span>
        </div>
    {/if}

    {#if unpublishFailed && confirm !== "unpublish" && !sheetOpen && !shareOpen}
        <!-- The question was closed while Unpublish was on its way: the page is still out, and the owner is told here -->
        <div class="old-note" role="alert" data-testid="artifactUnpublishFailed">
            <span>{$LL.chat.artifacts.unpublishFailed()}</span>
            <!-- It goes away with the next thing the owner opens or does; Try again asks the question again -->
            <span class="old-actions">
                <button
                    type="button"
                    class="quiet"
                    data-testid="artifactUnpublishFailedRetry"
                    on:click={() => ask("unpublish")}>{$LL.chat.artifacts.tryAgain()}</button
                >
            </span>
        </div>
    {/if}

    {#if restoreFailed && !confirm}
        <div class="old-note" role="alert" data-testid="artifactRestoreFailed">
            <span>{$LL.chat.artifacts.restoreFailed()}</span>
        </div>
    {/if}

    {#if switchFailed}
        <div class="old-note" role="alert" data-testid="artifactSwitchFailed">
            <span>{failure === "offline" ? $LL.chat.artifacts.cantReach() : $LL.chat.artifacts.cantOpen()}</span>
        </div>
    {/if}

    <div class="stage">
        {#if phase === "opening" && !opened}
            <div class="state" role="status">
                <IconLoader font-size="28" class="spin" />
                <span>{$LL.chat.artifacts.opening()}</span>
            </div>
        {:else if phase === "failed" && offByOwner}
            <div class="state" role="alert" data-testid="artifactOff">
                <IconEyeOff font-size="34" />
                <b>{$LL.chat.artifacts.offTitle()}</b>
                <span>{$LL.chat.artifacts.offBody({ owner: lastOwnerName })}</span>
            </div>
        {:else if denied}
            <div class="state" role="alert" data-testid="artifactFailed" data-failure={failure}>
                <IconLock font-size="28" />
                <b>{gallery.denied}</b>
                <span>{gallery.askSender}</span>
            </div>
        {:else if phase === "failed"}
            <div class="state" role="alert" data-testid="artifactFailed" data-failure={failure}>
                <IconAlertTriangle font-size="28" />
                <b>{failure === "offline" ? $LL.chat.artifacts.cantReach() : $LL.chat.artifacts.cantOpen()}</b>
                <span
                    >{failure === "private"
                        ? $LL.chat.artifacts.keptPrivate()
                        : failure === "gone"
                        ? $LL.chat.artifacts.cantOpenHelp()
                        : $LL.chat.artifacts.cantReachHelp()}</span
                >
                {#if failure === "offline"}
                    <button type="button" class="quiet" on:click={retry}
                        ><IconRefresh font-size="16" /> {$LL.chat.artifacts.tryAgain()}</button
                    >
                {/if}
            </div>
        {:else if opened}
            {#if codeOn}
                <div class="code" data-testid="artifactCodeView">
                    {#if text}
                        <CodeView
                            lines={codeLines.slice(0, MAX_CODE_LINES)}
                            copyText={text.content}
                            codeKind={codeKindOfArtifact(kind)}
                            totalLines={codeLines.length}
                        />
                        {#if codeLines.length > MAX_CODE_LINES}<p class="cut">{$LL.chat.artifacts.codeCut()}</p>{/if}
                    {:else if textFailed}
                        <div class="state" role="alert">
                            <b>{$LL.chat.artifacts.cantReach()}</b>
                            <button type="button" class="quiet" on:click={retryText}
                                >{$LL.chat.artifacts.tryAgain()}</button
                            >
                        </div>
                    {:else}
                        <div class="state" role="status"><IconLoader font-size="28" class="spin" /></div>
                    {/if}
                </div>
            {:else if kind === "markdown"}
                <DocumentText html={documentHtml} ready={!!text} bind:element={documentElement}>
                    {#if textFailed}
                        <div class="state" role="alert">
                            <b>{$LL.chat.artifacts.cantReach()}</b>
                            <button type="button" class="quiet" on:click={retryText}
                                >{$LL.chat.artifacts.tryAgain()}</button
                            >
                        </div>
                    {:else}
                        <div class="state" role="status"><IconLoader font-size="28" class="spin" /></div>
                    {/if}
                </DocumentText>
            {:else if opened.version.url === null || addressOver}
                <!-- No address to draw it from yet: a new one is on its way. Never from anywhere else. -->
                <div class="state" role="status"><IconLoader font-size="28" class="spin" /></div>
            {:else if kind === "svg"}
                <!-- A picture cannot run anything, whatever the drawing holds. -->
                <img
                    class="drawing"
                    src={opened.version.url}
                    alt={title}
                    referrerpolicy="no-referrer"
                    on:load={(event) => render?.loaded(event)}
                    on:error={() => {
                        render = undefined;
                        redrawIfStopped();
                    }}
                />
            {:else}
                <!-- The locked box: its scripts run, but the page has no origin of its own, no network except common
                     libraries, and no way into the game. The address is outside the game's own. A link in it opens in
                     a new tab when tapped, as the other site itself (a booking, a map), never in place of the game.
                     The frame here is a holder page of the game's with the artifact's frame in it (artifactHolder). A page
                     that tries to go to another website is stopped there, and the screen saying so takes its place.
                     Each opening gets a frame of its own: the page of the one before goes at the switch, so nothing it says
                     afterwards comes from this window's frame, and a page heard here first spoke in the opening on show. -->
                {#if leftFor && leftFor.opening === opening}
                    <ArtifactLeftScreen
                        site={leftFor.site}
                        owner={personNameToShow(opened.artifact.owner?.name)}
                        back={backToThePage}
                    />
                {:else}
                    {#key opening}
                        <iframe
                            title={$LL.chat.artifacts.frameTitle({ title, by: credit })}
                            srcdoc={artifactHolderDocument(opened.version.url)}
                            sandbox={HOLDER_SANDBOX}
                            referrerpolicy="no-referrer"
                            allow=""
                            data-testid="artifactFrame"
                            bind:this={frameElement}
                            on:load={onFrameLoad}
                        />
                    {/key}
                {/if}
                {#if payView}
                    <div class="pay-line" class:closable={payView.closable} role="status" data-testid="artifactPayLine">
                        {#if payView.closable}
                            <button
                                type="button"
                                class="pay-x"
                                aria-label={$LL.chat.artifacts.payClose()}
                                data-testid="artifactPayClose"
                                on:click={() => payments.dismiss()}>×</button
                            >
                        {/if}
                        <p class="pay-a">{payView.title}</p>
                        {#if payView.sub}<p class="pay-s">{payView.sub}</p>{/if}
                        {#if payView.actions.length > 0}
                            <div class="pay-acts">
                                {#each payView.actions as action (action.kind)}
                                    {#if action.kind === "resume"}
                                        <a
                                            class="pay-btn"
                                            class:cta={action.style === "primary"}
                                            href={action.url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            data-testid="artifactPayContinue">{action.label}</a
                                        >
                                    {:else}
                                        <button
                                            type="button"
                                            class="pay-btn"
                                            class:cta={action.style === "primary"}
                                            disabled={action.kind === "copy" && action.disabled === true}
                                            data-testid="artifactPay-{action.kind}"
                                            on:click={() => payAction(action)}>{action.label}</button
                                        >
                                    {/if}
                                {/each}
                            </div>
                        {/if}
                        {#if receiptByHand}
                            <p class="pay-s" role="alert">{$LL.chat.artifacts.copyFailed()}</p>
                            <code
                                class="link-text"
                                aria-label={$LL.chat.artifacts.payReceiptLinkLabel()}
                                data-testid="artifactReceiptText">{receiptByHand}</code
                            >
                        {/if}
                    </div>
                {/if}
            {/if}
        {/if}
    </div>

    {#if showAi}
        <!-- What the person typing is told (item 45), and under it the maker's own bar -->
        <div class="ai-foot" data-testid="artifactAiFoot">
            {#if $aiView.state === "on" || !aiOwner}
                <p class="ai-line" role="status" data-testid="artifactAiLine">
                    {$aiView.state !== "on"
                        ? $LL.chat.artifacts.aiOff()
                        : $aiView.usedUp
                        ? $aiView.makerOut
                            ? $LL.chat.artifacts.aiUsedUpForNow()
                            : $LL.chat.artifacts.aiUsedUp()
                        : $aiView.makersServer
                        ? $LL.chat.artifacts.aiLineOwnServer()
                        : $LL.chat.artifacts.aiLine()}
                </p>
            {/if}
            {#if aiOwner && !previewing}
                <div class="ai-owner" data-testid="artifactAiOwner">
                    <span class="ai-owner-text"
                        ><b dir="auto">{title}</b><small
                            >{aiOwner.state === "waiting"
                                ? aiOwner.liveStillRuns
                                    ? $LL.chat.artifacts.aiKeepsRunning()
                                    : $LL.chat.artifacts.aiWaiting()
                                : aiOwner.state === "stopped"
                                ? $LL.chat.artifacts.aiStoppedOwner()
                                : aiOwner.waitsForPublish
                                ? $LL.chat.artifacts.aiWaitsForPublish()
                                : aiOwner.universeLeft === 0
                                ? $LL.chat.artifacts.aiMakerOut()
                                : aiFinished
                                ? $LL.chat.artifacts.aiFinished()
                                : $LL.chat.artifacts.aiUsedToday({
                                      used: aiOwner.usedToday,
                                      max: aiOwner.usesPerDay ?? 0,
                                  })}</small
                        >{#if aiStopFailed}<small role="alert">{$LL.chat.artifacts.aiSaveFailed()}</small>{/if}</span
                    >
                    <span class="old-actions">
                        <button
                            type="button"
                            class="quiet"
                            on:click={() => openAiSheet()}
                            data-testid="artifactAiChange"
                            >{aiOwner.state === "waiting"
                                ? $LL.chat.artifacts.aiReview()
                                : $LL.chat.artifacts.aiChange()}</button
                        >
                        {#if aiOwner.state === "on" || aiOwner.liveStillRuns}
                            <button type="button" class="quiet danger" on:click={stopAi} data-testid="artifactAiStop"
                                >{$LL.chat.artifacts.aiStop()}</button
                            >
                        {/if}
                    </span>
                </div>
            {/if}
        </div>
    {/if}

    {#if aiSheet && aiOwner}
        <PageAiSheet
            owner={aiOwner}
            fromPublish={!!aiSheet.publish}
            saving={aiSaving}
            failure={aiFailure}
            on:allow={(event) => allowAi(event.detail)}
            on:without={publishWithoutAi}
            on:close={() => (aiSheet = undefined)}
        />
    {/if}

    {#if onLatestToast}
        <div class="toast" role="status" data-testid="artifactOnLatest">
            <IconCheck font-size="18" />
            {$LL.chat.artifacts.onLatest()}
        </div>
    {/if}

    {#if previewing && (phase === "ready" || phase === "opening")}
        <div class="foot" data-testid="artifactPreviewFooter">
            {#if discoverWarning && previewSeen}
                <p class="foot-hint" data-testid="discoverPreviewWarning">{discoverWarning}</p>
            {/if}
            {#if !previewSeen}
                <!-- A newer version came in after the sheet opened: Publish changes waits until it has been opened here, and says so -->
                <p class="foot-hint" id="artifact-preview-hint-{id}" data-testid="artifactPreviewHint">
                    {$LL.chat.artifacts.previewOpenFirst()}
                </p>
            {/if}
            <button type="button" class="quiet" data-testid="artifactPreviewBack" on:click={endPreview}
                >{$LL.chat.artifacts.back()}</button
            >
            <button
                type="button"
                class="go"
                disabled={publishing || !!$discovery.pending || !previewSeen}
                aria-describedby={previewSeen ? undefined : `artifact-preview-hint-${id}`}
                data-testid="artifactPreviewPublish"
                on:click={() => publish()}
                >{#if publishing}<IconLoader font-size="16" class="spin" />{/if}
                {$LL.chat.artifacts.publishChanges()}</button
            >
        </div>
    {/if}

    {#if downloadOpen}
        <div class="menu download-menu" bind:this={downloadMenu} data-testid="artifactDownloadMenu">
            <button
                type="button"
                class="menu-row"
                data-testid="artifactDownloadMarkdown"
                on:click={() => download("markdown")}
            >
                <span class="menu-text">
                    <b>{$LL.chat.artifacts.downloadDocument()}</b>
                    <small>{$LL.chat.artifacts.downloadDocumentHelp()}</small>
                </span>
            </button>
            {#if documentTables.length > 0}
                <button
                    type="button"
                    class="menu-row"
                    data-testid="artifactDownloadSheet"
                    on:click={() => download("spreadsheet")}
                >
                    <span class="menu-text">
                        <b>{$LL.chat.artifacts.downloadSheet()}</b>
                        <small>{$LL.chat.artifacts.downloadSheetHelp()}</small>
                    </span>
                </button>
            {/if}
            {#if canSendTo}
                <button type="button" class="menu-row" data-testid="artifactSendTo" on:click={sendToOthers}>
                    <span class="menu-text">
                        <b>{$LL.chat.sendTo.title()}</b>
                        <small>{$LL.chat.sendTo.rowHelp()}</small>
                    </span>
                </button>
            {/if}
        </div>
    {/if}

    {#if downloadNote}
        <div
            class="download-note"
            class:failed={downloadNote.kind === "failed"}
            role={downloadNote.kind === "failed" ? "alert" : "status"}
            data-testid="artifactDownloadNote"
        >
            {downloadNote.kind === "failed"
                ? $LL.chat.artifacts.downloadFailed()
                : $LL.chat.artifacts.downloadSaved({ name: downloadNote.name })}
        </div>
    {/if}

    {#if stoppedSharing}
        <div class="old-links" role="status">{sharePictureWords($locale).stopped}</div>
    {/if}

    {#if menuOpen || shareOpen || sheetOpen}
        <div
            class="menu"
            class:picking={shareOpen && pickingPicture}
            class:share-sheet={compact && shareOpen}
            style:bottom={compact && shareOpen ? `${coveredHeight}px` : undefined}
            class:wide={sheetOpen || (menuOpen && !!opened?.you.owner)}
            bind:this={menu}
            style:max-height={menuRoom !== undefined ? `${menuRoom}px` : undefined}
            data-testid={sheetOpen ? "artifactPublishSheet" : shareOpen ? "artifactShareMenu" : "artifactVersionMenu"}
        >
            {#if sheetOpen}
                <b class="menu-title"
                    >{discoverWarning ? discoverCopy.confirmPublish : $LL.chat.artifacts.publishChanges()}</b
                >
                {#if publishState.kind === "published"}
                    <p class="p dim">{$LL.chat.artifacts.lastPublished({ when: lastPublished })}</p>
                    <div class="sec">{$LL.chat.artifacts.changedSince()}</div>
                    {#if versionsFailed}
                        <p class="menu-note">{$LL.chat.artifacts.cantReach()}</p>
                    {:else if !versions}
                        <p class="menu-note">{$LL.chat.artifacts.loadingVersions()}</p>
                    {:else}
                        {#each changesSince(versions, publishState.version) as change (change.number)}
                            <div class="li" data-testid="artifactChangeRow">
                                <span class="vnum">✎</span>
                                <span
                                    >{change.summary ?? $LL.chat.artifacts.changeNoSummary()}<small
                                        >{change.askedByName
                                            ? $LL.chat.artifacts.changeMadeAsked({
                                                  maker: brickCalled(makerName),
                                                  name: change.askedByName,
                                              })
                                            : $LL.chat.artifacts.changeMade({ maker: brickCalled(makerName) })}</small
                                    ></span
                                >
                            </div>
                        {/each}
                    {/if}
                    <div class="sec">{$LL.chat.artifacts.whoSees()}</div>
                    <p class="p">{$LL.chat.artifacts.whoSeesBody()}</p>
                {/if}
                {#if discoverWarning}
                    <p class="menu-note" data-testid="discoverPublishWarning">{discoverWarning}</p>
                {/if}
                <p class="menu-note">{$LL.chat.artifacts.onlyYouPublish({ maker: makerName })}</p>
                <div class="acts">
                    {#if discoverWarning}
                        <button type="button" class="glass" on:click={() => (sheetOpen = false)}
                            >{discoverCopy.cancel}</button
                        >
                    {/if}
                    <button type="button" class="glass" data-testid="artifactPreview" on:click={startPreview}
                        ><IconEye font-size="18" /> {$LL.chat.artifacts.preview()}</button
                    >
                    {#if isLatest}
                        <button
                            type="button"
                            class="go"
                            disabled={publishing || !!$discovery.pending}
                            data-testid="artifactPublishChanges"
                            on:click={() => publish()}
                            >{#if publishing}<IconLoader font-size="16" class="spin" />{/if}
                            {$LL.chat.artifacts.publishChanges()}</button
                        >
                    {:else}
                        <!-- A newer version came in while the sheet was open: it is opened first, so nothing goes out unseen -->
                        <button
                            type="button"
                            class="go"
                            data-testid="artifactPublishOpenLatestSheet"
                            on:click={backToLatest}>{$LL.chat.artifacts.backToLatest()}</button
                        >
                    {/if}
                </div>
                {#if publishFailed}
                    <p class="menu-note" role="alert" data-testid="artifactPublishFailedMenu">
                        {$LL.chat.artifacts.publishFailed()}
                    </p>
                {/if}
                {#if unpublishFailed && confirm !== "unpublish"}
                    <p class="menu-note" role="alert" data-testid="artifactUnpublishFailedMenu">
                        {$LL.chat.artifacts.unpublishFailed()}
                    </p>
                {/if}
                <button
                    type="button"
                    class="quiet danger start"
                    data-testid="artifactUnpublish"
                    on:click={() => ask("unpublish")}>{$LL.chat.artifacts.unpublish()}</button
                >
            {:else if shareOpen}
                {#if opened?.you.owner && shown}
                    {@const version = publicVersion(publishState, latest)}
                    {#key id + ":" + version + ":" + sharedChoices}
                        <SharePicture
                            {id}
                            {version}
                            title={version === shown.number ? shown.title ?? title : ""}
                            chat={actualCowebsite.chat}
                            bind:picking={pickingPicture}
                            onClose={compact ? toggleShare : undefined}
                            busy={!!pendingShare || !!$discovery.pending || publishing || unpublishing}
                            onSaved={() => void discovery.read()}
                        />
                    {/key}
                {/if}
                <b class="menu-title" id="artifact-open-scope-{id}">{$LL.chat.artifacts.whoCanOpen()}</b>
                {#if !sharedByLinkNow && ownerStatus?.on}
                    <p class="menu-note">{discoverCopy.kept}</p>
                {/if}
                <div class="choices" role="radiogroup" aria-labelledby="artifact-open-scope-{id}">
                    {#if inItsChat}
                        <button
                            type="button"
                            role="radio"
                            class="choice"
                            class:picked={openScope === "me"}
                            aria-checked={openScope === "me"}
                            disabled={!!pendingShare || publishing || !!$discovery.pending}
                            data-testid="artifactOpenMe"
                            on:click={() => setSharing("me")}
                        >
                            <span class="menu-text"
                                ><b>{$LL.chat.artifacts.justYou()}</b><small>{$LL.chat.artifacts.justYouOnly()}</small
                                ></span
                            >
                            <span class="radio" />
                        </button>
                        <button
                            type="button"
                            role="radio"
                            class="choice"
                            class:picked={openScope === "chat"}
                            aria-checked={openScope === "chat"}
                            disabled={!!pendingShare || publishing || !!$discovery.pending}
                            data-testid="artifactOpenChat"
                            on:click={() => setSharing("chat")}
                        >
                            <span class="menu-text"
                                ><b>{$LL.chat.artifacts.openChat()}</b>{#if $peopleHere?.length}<small
                                        data-testid="artifactOpenChatPeople">{$peopleHere.join(", ")}</small
                                    >{/if}</span
                            >
                            <span class="radio" />
                        </button>
                    {:else}
                        <button
                            type="button"
                            role="radio"
                            class="choice"
                            class:picked={openScope !== "link" && openScope !== "public"}
                            aria-checked={openScope !== "link" && openScope !== "public"}
                            disabled={!!pendingShare || publishing || !!$discovery.pending}
                            data-testid="artifactOpenChat"
                            on:click={pickJustYou}
                        >
                            <span class="menu-text" data-testid="artifactOpenJustYou"
                                ><b>{$LL.chat.artifacts.justYou()}</b>{#if openScope !== "chat"}<small
                                        data-testid="artifactOpenJustYouOnly">{$LL.chat.artifacts.justYouOnly()}</small
                                    >{:else if justYouHelp}<small>{justYouHelp}</small>{/if}</span
                            >
                            <span class="radio" />
                        </button>
                    {/if}
                    <button
                        type="button"
                        role="radio"
                        class="choice"
                        class:picked={sharedByLinkNow && !(ownerStatus?.on && publishState.kind === "published")}
                        aria-checked={sharedByLinkNow && !(ownerStatus?.on && publishState.kind === "published")}
                        disabled={!!pendingShare || publishing || !!$discovery.pending}
                        data-testid="artifactOpenLink"
                        on:click={() =>
                            sharedByLinkNow && ownerStatus?.on ? discoverChoice?.askToRemove() : setSharing("link")}
                    >
                        <span class="menu-text"
                            ><b>{$LL.chat.artifacts.openLink()}</b><small
                                >{ownerStatus?.on
                                    ? discoverCopy.openHelp
                                    : ownerStatus && !ownerStatus.held
                                    ? discoverCopy.linkOnly
                                    : $LL.chat.artifacts.openLinkHelp()}</small
                            ></span
                        >
                        <span class="radio" />
                    </button>
                    {#if opened?.you.owner}
                        <DiscoverShare
                            bind:this={discoverChoice}
                            controller={discovery}
                            publication={publishState}
                            changing={publishing || unpublishing || !!pendingShare}
                            publishedAt={publishState.kind === "published"
                                ? $LL.chat.artifacts.publishedCheck({ when: lastPublished })
                                : ""}
                            publicTitle={publishState.kind === "published" && shown?.number === publishState.version
                                ? shown.title ?? title
                                : undefined}
                        />
                    {/if}
                </div>
                {#if opened?.you.owner && shown}
                    <TeamCopyShare
                        artifactId={id}
                        chat={actualCowebsite.chat}
                        version={shown.number}
                        title={shown.title ?? title}
                        kind={opened.artifact.kind}
                        {makerName}
                        editedAt={shown.createdAt}
                    />
                {/if}
                {#if sharedByLinkNow}
                    {#if publishState.kind === "published"}
                        <div class="publish-box published" data-testid="artifactPublished">
                            <b
                                ><span class="ok"
                                    ><IconCheck font-size="18" />
                                    {$LL.chat.artifacts.publishedCheck({ when: lastPublished })}</span
                                ></b
                            >
                            <small>{$LL.chat.artifacts.shareNote()}</small>
                            {#if opened?.you.owner}
                                <button
                                    type="button"
                                    class="quiet danger start"
                                    disabled={publishing || unpublishing || !!pendingShare || !!$discovery.pending}
                                    data-testid="artifactUnpublishShare"
                                    on:click={() => ask("unpublish")}>{$LL.chat.artifacts.unpublish()}</button
                                >
                                {#if unpublishFailed && confirm !== "unpublish"}
                                    <p class="menu-note" role="alert" data-testid="artifactUnpublishFailedShare">
                                        {$LL.chat.artifacts.unpublishFailed()}
                                    </p>
                                {/if}
                            {/if}
                        </div>
                    {:else if publishState.kind === "live"}
                        <div class="publish-box" data-testid="artifactLinkFollows">
                            <b><span class="live-tag">● {$LL.chat.artifacts.liveLink()}</span></b>
                            <small>{$LL.chat.artifacts.liveBody()}</small>
                            {#if isLatest}
                                <button
                                    type="button"
                                    class="glass publish-full"
                                    disabled={publishing || !!pendingShare || !!$discovery.pending}
                                    data-testid="artifactPublish"
                                    on:click={() => publish()}
                                    >{#if publishing}<IconLoader font-size="16" class="spin" />{/if}
                                    {$LL.chat.artifacts.switchPublish()}</button
                                >
                                <small>{$LL.chat.artifacts.switchHelp()}</small>
                            {/if}
                            {#if opened?.you.owner}
                                <button
                                    type="button"
                                    class="quiet danger start"
                                    disabled={publishing || unpublishing || !!pendingShare || !!$discovery.pending}
                                    data-testid="artifactUnpublishShare"
                                    on:click={() => ask("unpublish")}>{$LL.chat.artifacts.unpublish()}</button
                                >
                                {#if unpublishFailed && confirm !== "unpublish"}
                                    <p class="menu-note" role="alert" data-testid="artifactUnpublishFailedShare">
                                        {$LL.chat.artifacts.unpublishFailed()}
                                    </p>
                                {/if}
                            {/if}
                        </div>
                    {:else}
                        <div class="publish-box" data-testid="artifactNotPublished">
                            <b>{$LL.chat.artifacts.notPublishedYet()}</b>
                            <small>{$LL.chat.artifacts.firstBody()}</small>
                            {#if discoverWarning}<small>{discoverWarning}</small>{/if}
                            {#if isLatest}
                                <button
                                    type="button"
                                    class="go publish-full"
                                    disabled={publishing || !!pendingShare || !!$discovery.pending}
                                    data-testid="artifactPublish"
                                    on:click={() => publish(true)}
                                    >{#if publishing}<IconLoader font-size="16" class="spin" />{:else}<IconCopy
                                            font-size="18"
                                        />{/if}
                                    {$LL.chat.artifacts.publishAndCopy()}</button
                                >
                            {:else}
                                <button
                                    type="button"
                                    class="go publish-full"
                                    data-testid="artifactPublishOpenLatest"
                                    on:click={backToLatest}>{$LL.chat.artifacts.backToLatest()}</button
                                >
                            {/if}
                        </div>
                    {/if}
                    {#if publishFailed}
                        <p class="menu-note" role="alert" data-testid="artifactPublishFailedMenu">
                            {$LL.chat.artifacts.publishFailed()}
                        </p>
                    {/if}
                {/if}
                {#if shareFailed}
                    <p class="menu-note" role="alert" data-testid="artifactShareFailed">
                        {$LL.chat.artifacts.shareFailed()}
                    </p>
                {:else if linkOpens && link}
                    <div class="link-actions">
                        {#if canShare}
                            <button
                                type="button"
                                class="glass"
                                disabled={!!pendingShare}
                                data-testid="artifactShareLink"
                                on:click={shareLink}><IconShare font-size="18" /> {$LL.chat.artifacts.share()}</button
                            >
                        {/if}
                        <button
                            type="button"
                            class="go"
                            class:wide={canShare}
                            disabled={!!pendingShare}
                            data-testid="artifactCopyLink"
                            on:click={copyLink}
                        >
                            {#if copied === "yes"}
                                <IconCheck font-size="18" />
                                <span role="status" data-testid="artifactLinkCopied"
                                    >{$LL.chat.artifacts.linkCopied()}</span
                                >
                            {:else}
                                <IconCopy font-size="18" /> {$LL.chat.artifacts.copyLink()}
                            {/if}
                        </button>
                    </div>
                    {#if copied === "failed"}
                        <p class="menu-note" role="alert">{$LL.chat.artifacts.copyFailed()}</p>
                        <code class="link-text" data-testid="artifactLinkText">{link}</code>
                    {/if}
                    {#if unpublishedChanges}
                        <div class="draft" data-testid="artifactDraftLine">
                            <span class="dot" />{$LL.chat.artifacts.notYet()} ·
                            {#if isLatest}
                                <button
                                    type="button"
                                    class="textlink"
                                    data-testid="artifactDraftPublish"
                                    on:click={openSheet}>{$LL.chat.artifacts.publishChanges()}</button
                                >
                            {:else}
                                <!-- A newer version is there (the versions list showed it): it is opened first, so nothing goes out unseen -->
                                <button
                                    type="button"
                                    class="textlink"
                                    data-testid="artifactDraftBackToLatest"
                                    on:click={backToLatest}>{$LL.chat.artifacts.backToLatest()}</button
                                >
                            {/if}
                        </div>
                    {/if}
                    {#if inItsChat && publishState.kind === "published"}
                        <p class="menu-note">{$LL.chat.artifacts.chatNote()}</p>
                    {/if}
                {:else if openScope === "chat" && inItsChat}
                    <p class="menu-note">{$LL.chat.artifacts.openChatNote()}</p>
                {:else if openScope === "me" && inItsChat}
                    <p class="menu-note" data-testid="artifactJustYouNote">{$LL.chat.artifacts.justYouNote()}</p>
                {/if}
            {:else}
                {#if opened}
                    {#await import("../../Artifacts/Discover/OpenActions.svelte") then actions}
                        <svelte:component
                            this={actions.default}
                            {id}
                            version={opened.version.number}
                            chat={actualCowebsite.chat}
                            canCopy={opened.you.copy && !opened.you.owner}
                            copyLink={link && linkOpens ? copyLink : undefined}
                            {copied}
                        />
                    {:catch}
                        <!-- History stays available when the gallery chunk cannot load. -->
                    {/await}
                {/if}
                <b class="menu-title">{$LL.chat.artifacts.history()}</b>
                {#if versionsFailed}
                    <p class="menu-note">{$LL.chat.artifacts.cantReach()}</p>
                {:else if !versions}
                    <p class="menu-note">{$LL.chat.artifacts.loadingVersions()}</p>
                {:else}
                    {#each versions as version (version.number)}
                        <button
                            type="button"
                            class="menu-row"
                            class:picked={opened?.version.number === version.number}
                            data-testid="artifactVersionRow"
                            on:click={() => pickVersion(version.number)}
                        >
                            <span class="vnum">{version.number}</span>
                            <span class="menu-text">
                                <b>
                                    {$LL.chat.artifacts.versionRow({ version: version.number })}
                                    {#if publishState.kind === "published" && publishState.version === version.number}<span
                                            class="tag on">{$LL.chat.artifacts.tagPublished()}</span
                                        >{:else if version.number === latest}<span class="tag"
                                            >{$LL.chat.artifacts.tagCurrent()}</span
                                        >{/if}
                                </b>
                                {#if version.summary}<small>{version.summary}</small>{/if}
                                {#if version.title && version.title !== title}<small>{version.title}</small>{/if}
                                <small>
                                    {#if version.publishedAt && !(publishState.kind === "published" && publishState.version === version.number)}
                                        {$LL.chat.artifacts.wasPublished({ when: when(version.publishedAt) })}
                                    {:else if version.askedByName}
                                        {$LL.chat.artifacts.askedAt({
                                            name: version.askedByName,
                                            time: when(version.createdAt),
                                        })}
                                    {:else}
                                        {$LL.chat.artifacts.madeAt({ time: when(version.createdAt) })}
                                    {/if}
                                </small>
                            </span>
                        </button>
                        {#if opened?.you.owner && opened.version.number === version.number && version.number !== latest}
                            <div class="exp">
                                <button
                                    type="button"
                                    class="glass"
                                    disabled={restoring}
                                    data-testid="artifactRestoreRow"
                                    on:click={askRestore}>{$LL.chat.artifacts.restore()}</button
                                >
                                <small
                                    >{publishState.kind === "live"
                                        ? $LL.chat.artifacts.restoreHelpLive()
                                        : $LL.chat.artifacts.restoreHelp()}</small
                                >
                            </div>
                        {/if}
                    {/each}
                {/if}
            {/if}
        </div>
    {/if}

    {#if confirm && opened}
        <div class="scrim" role="presentation" on:click={() => (confirm = undefined)} />
        <!-- The dialog keeps Tab inside and closes on Esc, as a modal dialog should. -->
        <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
        <div
            class="menu dialog wide"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="artifact-confirm-title-{id}"
            bind:this={confirmDialog}
            on:keydown={confirmKeydown}
            data-testid={confirm === "restore" ? "artifactRestoreConfirm" : "artifactUnpublishConfirm"}
        >
            {#if confirm === "restore"}
                <b class="dialog-title" id="artifact-confirm-title-{id}"
                    >{$LL.chat.artifacts.restoreTitle({ version: opened.version.number })}</b
                >
                <div class="thumb">
                    <i>{opened.version.title ?? title}</i>
                    <span
                        ><b>{opened.version.title ?? title}</b><small
                            >{$LL.chat.artifacts.versionRow({ version: opened.version.number })} · {when(
                                opened.version.createdAt
                            )}</small
                        ></span
                    >
                </div>
                <p class="p">
                    {publishState.kind === "live"
                        ? $LL.chat.artifacts.restoreBodyLive()
                        : $LL.chat.artifacts.restoreBody()}
                </p>
                {#if restoreFailed}<p class="menu-note" role="alert" data-testid="artifactRestoreFailed">
                        {$LL.chat.artifacts.restoreFailed()}
                    </p>{/if}
                <div class="acts">
                    <button type="button" class="quiet" bind:this={confirmCancel} on:click={() => (confirm = undefined)}
                        >{$LL.chat.artifacts.cancel()}</button
                    >
                    <button
                        type="button"
                        class="go"
                        disabled={restoring}
                        data-testid="artifactRestoreYes"
                        on:click={restoreShown}
                        >{#if restoring}<IconLoader font-size="16" class="spin" />{/if}
                        {$LL.chat.artifacts.restore()}</button
                    >
                </div>
            {:else}
                <b class="dialog-title" id="artifact-confirm-title-{id}">{$LL.chat.artifacts.unpublishTitle()}</b>
                <p class="p">{$LL.chat.artifacts.unpublishBody()}</p>
                <p class="p dim">{$LL.chat.artifacts.unpublishStill()}</p>
                {#if unpublishFailed}
                    <p class="menu-note" role="alert">{$LL.chat.artifacts.unpublishFailed()}</p>
                {/if}
                <div class="acts">
                    <button type="button" class="quiet" bind:this={confirmCancel} on:click={() => (confirm = undefined)}
                        >{$LL.chat.artifacts.cancel()}</button
                    >
                    <button
                        type="button"
                        class="quiet danger"
                        disabled={unpublishing}
                        data-testid="artifactUnpublishYes"
                        on:click={unpublish}
                        >{#if unpublishing}<IconLoader font-size="16" class="spin" />{/if}
                        {$LL.chat.artifacts.unpublish()}</button
                    >
                </div>
            {/if}
        </div>
    {/if}
</div>

<style>
    .artifact {
        position: relative;
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        color: #fff;
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    .hidden {
        display: none;
    }
    .stage {
        position: relative;
        flex: 1;
        min-height: 0;
        background: #0a0814;
        overflow: auto;
    }
    .ai-foot {
        display: grid;
        gap: 8px;
        padding: 8px 12px max(8px, env(safe-area-inset-bottom));
        background: #14121e;
        text-align: start;
    }
    .ai-line {
        margin: 0;
        font-size: 12px;
        line-height: 1.45;
        color: #b3acc7;
    }
    .ai-owner {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        padding: 8px 12px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.06);
    }
    .ai-owner-text {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 140px;
        font-size: 14px;
        overflow-wrap: anywhere;
    }
    .ai-owner-text small {
        font-size: 12px;
        color: rgba(255, 255, 255, 0.65);
    }
    .pay-line {
        position: absolute;
        bottom: max(12px, env(safe-area-inset-bottom));
        left: 50%;
        z-index: 2;
        display: grid;
        gap: 8px;
        max-width: calc(100% - 24px);
        padding: 12px 16px;
        border-radius: 16px;
        background: #15121f;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
        font-size: 14px;
        color: #f3f1fa;
        text-align: center;
        transform: translateX(-50%);
    }
    .pay-line.closable {
        padding-right: 44px;
    }
    .pay-line p {
        margin: 0;
    }
    .pay-a {
        font-weight: 600;
    }
    .pay-s {
        font-size: 13px;
        line-height: 1.4;
        color: #b3acc7;
    }
    .pay-acts {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 8px;
        margin-top: 4px;
    }
    .pay-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-height: 44px;
        padding: 0 18px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        font: inherit;
        font-weight: 700;
        color: #fff;
        text-decoration: none;
        cursor: pointer;
    }
    .pay-btn.cta {
        border-color: transparent;
        background: linear-gradient(90deg, #8629fc, #4156f6);
    }
    .pay-btn:disabled {
        cursor: default;
        opacity: 0.7;
    }
    .pay-x {
        position: absolute;
        top: 4px;
        right: 4px;
        display: grid;
        place-items: center;
        width: 36px;
        height: 36px;
        border: 0;
        background: transparent;
        font-size: 20px;
        color: rgba(255, 255, 255, 0.6);
        cursor: pointer;
    }
    iframe {
        display: block;
        width: 100%;
        height: 100%;
        border: 0;
        background: #0a0814;
    }
    .drawing {
        display: block;
        max-width: 100%;
        max-height: 100%;
        margin: 0 auto;
        padding: 12px;
        box-sizing: border-box;
    }
    .state {
        height: 100%;
        min-height: 160px;
        box-sizing: border-box;
        padding: 24px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 10px;
        text-align: center;
        color: rgba(255, 255, 255, 0.75);
    }
    .state b {
        color: #fff;
        font-size: 16px;
    }
    .state span {
        max-width: 36ch;
        font-size: 14px;
    }
    .state :global(.spin),
    .quiet :global(.spin) {
        animation: artifact-spin 1s linear infinite;
    }
    @keyframes artifact-spin {
        to {
            transform: rotate(360deg);
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .state :global(.spin),
        .quiet :global(.spin) {
            animation: none;
        }
    }
    .publish-box {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 12px 4px 4px;
    }
    .publish-box > small {
        color: rgba(255, 255, 255, 0.72);
        font-size: 13px;
    }
    .go.publish-full,
    .glass.publish-full {
        width: 100%;
        min-height: 44px;
        margin-top: 8px;
    }
    .go.publish-pill {
        flex: 0 0 auto;
        width: auto;
        min-height: 44px;
        padding: 0 22px;
    }
    .old-note {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px 10px;
        padding: 8px 12px;
        font-size: 13px;
        background: rgba(134, 41, 252, 0.14);
        border-bottom: 1px solid rgba(167, 139, 250, 0.35);
    }
    .old-note > span:first-child {
        flex: 1;
        min-width: 180px;
    }
    /* The published/updated receipt: tick + title and the line under them share one centred row (no loose "·"
       baseline-aligned against the inline-flex tick), so the text sits level with the Link copied button. */
    .old-note > span.receipt-msg {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 2px 10px;
        line-height: 1.3;
    }
    /* Only for screen readers: the full stop that keeps the title and the line from reading as one run-on */
    .receipt-msg .receipt-stop {
        position: absolute;
        width: 1px;
        height: 1px;
        margin: -1px;
        padding: 0;
        border: 0;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
        white-space: nowrap;
    }
    .old-note .receipt-fail {
        flex-basis: 100%;
        margin: 0;
    }
    .old-actions {
        display: flex;
        gap: 6px;
    }
    .quiet {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 44px;
        padding: 0 16px;
        border-radius: 999px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: rgba(255, 255, 255, 0.06);
        color: #fff;
        font: 600 13px inherit;
        font-family: inherit;
        cursor: pointer;
    }
    .quiet:disabled {
        cursor: default;
        opacity: 0.7;
    }
    .quiet:focus-visible,
    .menu-row:focus-visible,
    .choice:focus-visible,
    .go:focus-visible,
    .glass:focus-visible {
        outline: 2px solid #c4b5fd;
        outline-offset: 2px;
    }
    .code {
        min-height: 100%;
        background: #0f0c19;
    }
    .cut {
        margin: 0;
        padding: 0 12px 12px;
        font-size: 12px;
        color: rgba(255, 255, 255, 0.6);
    }
    .menu {
        position: absolute;
        top: 60px;
        inset-inline-end: 8px;
        z-index: 5;
        box-sizing: border-box;
        width: min(340px, calc(100% - 16px));
        max-height: calc(100% - 76px);
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 10px;
        border-radius: 18px;
        background: linear-gradient(160deg, rgb(31 28 47 / 0.98), rgb(20 18 30 / 0.99));
        box-shadow: 0 1px 0 rgba(255, 255, 255, 0.08) inset, 0 0 0 1px rgba(167, 139, 250, 0.18),
            0 18px 40px rgb(0 0 0 / 0.5);
    }
    .menu.share-sheet {
        top: auto;
        inset-inline: 0;
        width: 100%;
        border-radius: 21px 21px 0 0;
        overscroll-behavior: contain;
        scroll-padding-bottom: 72px;
    }
    .menu.share-sheet:not(.picking) .published {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        column-gap: 8px;
    }
    .menu.share-sheet:not(.picking) .published .start {
        grid-column: 2;
        grid-row: 1 / 3;
        align-self: center;
        margin: 0;
    }
    .menu.share-sheet .link-actions {
        position: sticky;
        z-index: 1;
        bottom: -10px;
        padding: 10px;
        margin: 0 -10px -10px;
        background: #181523;
    }
    .menu.picking > :global(:not(.share-picture)) {
        display: none;
    }
    .old-links {
        position: absolute;
        z-index: 10;
        top: 8px;
        inset-inline: 8px;
        padding: 10px 14px;
        text-align: center;
        color: white;
        font-size: 13px;
        border-radius: 12px;
        background: #32284d;
        pointer-events: none;
    }
    .menu-title {
        font-size: 12px;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: rgba(255, 255, 255, 0.6);
        padding: 6px 6px 2px;
    }
    .download-menu {
        min-width: 240px;
    }
    .download-note {
        position: absolute;
        inset-inline: 12px;
        bottom: max(16px, env(safe-area-inset-bottom));
        z-index: 6;
        margin-inline: auto;
        width: fit-content;
        max-width: calc(100% - 24px);
        padding: 9px 14px;
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 999px;
        background: rgba(42, 38, 64, 0.96);
        color: #fff;
        font-size: 13px;
        text-align: center;
        overflow-wrap: anywhere;
        pointer-events: none;
    }
    .download-note.failed {
        border-color: rgba(248, 113, 113, 0.6);
        background: rgba(74, 31, 38, 0.97);
    }
    .menu-row {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        min-height: 48px;
        padding: 8px;
        border: 0;
        border-radius: 12px;
        background: transparent;
        color: #fff;
        font: inherit;
        text-align: start;
        cursor: pointer;
    }
    .menu-row:hover {
        background: rgba(255, 255, 255, 0.08);
    }
    .menu-row.picked {
        background: rgba(134, 41, 252, 0.14);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.7);
    }
    .vnum {
        flex: none;
        width: 32px;
        height: 32px;
        border-radius: 10px;
        display: grid;
        place-items: center;
        font-weight: 700;
        font-size: 14px;
        background: rgba(255, 255, 255, 0.08);
    }
    .menu-text {
        display: flex;
        flex-direction: column;
        min-width: 0;
        line-height: 1.3;
    }
    .menu-text b {
        font-size: 14px;
    }
    .menu-text small {
        font-size: 12px;
        color: rgba(255, 255, 255, 0.6);
    }
    .menu-note {
        margin: 4px 6px 2px;
        font-size: 12px;
        color: rgba(255, 255, 255, 0.55);
    }
    .choices {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .choice {
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 44px;
        padding: 5px 12px;
        border-radius: 12px;
        border: 1px solid rgba(255, 255, 255, 0.08);
        background: rgba(255, 255, 255, 0.03);
        color: #fff;
        font: inherit;
        text-align: start;
        cursor: pointer;
    }
    .choice .menu-text {
        flex: 1;
    }
    .choice:hover {
        background: rgba(255, 255, 255, 0.08);
    }
    .choice.picked {
        background: rgba(134, 41, 252, 0.18);
        border-color: rgba(167, 139, 250, 0.7);
    }
    .choice:disabled {
        cursor: default;
    }
    .radio {
        flex: none;
        width: 20px;
        height: 20px;
        box-sizing: border-box;
        border-radius: 50%;
        border: 2px solid rgba(255, 255, 255, 0.35);
    }
    .choice.picked .radio {
        border: 0;
        background: radial-gradient(circle, #fff 0 4px, transparent 4.5px), linear-gradient(135deg, #8629fc, #4156f6);
    }
    /* Share and Copy link side by side, as on the invite bar (InviteFooter): Copy link takes the larger share. */
    .link-actions {
        display: flex;
        gap: 8px;
        margin: 4px 0 0;
    }
    .go,
    .glass {
        display: flex;
        flex: 1;
        align-items: center;
        justify-content: center;
        gap: 8px;
        min-height: 44px;
        margin: 0;
        border-radius: 999px;
        font-family: inherit;
        font-size: 14px;
        font-weight: 600;
        color: #fff;
        cursor: pointer;
    }
    .go.wide {
        flex: 1.4;
    }
    .glass {
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: rgba(255, 255, 255, 0.08);
    }
    .go:disabled,
    .glass:disabled {
        cursor: default;
        opacity: 0.7;
    }
    .go {
        border: 0;
        background: linear-gradient(135deg, #8629fc, #4156f6);
        box-shadow: 0 8px 24px -8px rgba(134, 41, 252, 0.7);
    }
    .link-text {
        margin: 0 6px 2px;
        padding: 8px 10px;
        border-radius: 10px;
        background: #0f0c19;
        font-size: 12px;
        overflow-wrap: anywhere;
        user-select: all;
    }

    /* Publish (round 2): the bars, the sheet, the preview, the questions and the visitor's notices */
    .dot {
        display: inline-block;
        width: 8px;
        height: 8px;
        margin-inline-end: 6px;
        border-radius: 50%;
        background: #fbbf24;
    }
    .ok {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: #86efac;
        font-weight: 700;
    }
    .live-tag {
        display: inline-flex;
        align-items: center;
        padding: 2px 9px;
        border-radius: 999px;
        background: rgba(251, 191, 36, 0.16);
        color: #fcd34d;
        font-size: 12px;
        font-weight: 700;
    }
    .tag {
        display: inline-flex;
        align-items: center;
        margin-inline-start: 6px;
        padding: 1px 8px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        color: rgba(255, 255, 255, 0.7);
        font-size: 11px;
        font-weight: 700;
        vertical-align: 1px;
    }
    .tag.on {
        background: rgba(74, 222, 128, 0.16);
        color: #86efac;
    }
    .menu.wide {
        width: min(400px, calc(100% - 16px));
    }
    .menu > * {
        flex-shrink: 0;
    }
    .menu.dialog {
        top: 120px;
        z-index: 8;
    }
    .dialog-title {
        padding: 4px 6px;
        font-size: 17px;
    }
    .scrim {
        position: absolute;
        inset: 0;
        z-index: 7;
        background: rgba(5, 4, 10, 0.55);
    }
    .sec {
        margin: 10px 4px 0;
        font-size: 12px;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: rgba(255, 255, 255, 0.55);
    }
    .li {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 6px 4px;
        font-size: 13px;
    }
    .li .vnum {
        width: 26px;
        height: 26px;
        border-radius: 8px;
        font-size: 12px;
    }
    .li small {
        display: block;
        font-size: 12px;
        color: rgba(255, 255, 255, 0.55);
    }
    .p {
        margin: 2px 6px;
        font-size: 13px;
        line-height: 1.4;
        color: rgba(255, 255, 255, 0.8);
    }
    .p.dim {
        color: rgba(255, 255, 255, 0.6);
    }
    .acts {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 10px;
    }
    .acts > * {
        flex: 1 1 auto;
        justify-content: center;
    }
    .start {
        align-self: flex-start;
        margin-top: 8px;
    }
    .quiet.danger {
        border-color: rgba(248, 113, 113, 0.45);
        color: #fca5a5;
    }
    .draft {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px 0;
        margin: 8px 4px 0;
        padding: 10px 12px;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.04);
        font-size: 13px;
        color: rgba(255, 255, 255, 0.8);
    }
    .textlink {
        margin-inline-start: 4px;
        padding: 0;
        border: 0;
        background: none;
        color: #c4b5fd;
        font: inherit;
        font-weight: 600;
        text-decoration: underline;
        text-underline-offset: 3px;
        cursor: pointer;
    }
    .exp {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin: 2px 0 6px;
        margin-inline-start: 50px;
    }
    .exp small {
        font-size: 12px;
        color: rgba(255, 255, 255, 0.55);
    }
    .exp .glass {
        flex: none;
        align-self: flex-start;
        min-height: 40px;
        padding: 0 18px;
    }
    .thumb {
        display: flex;
        align-items: center;
        gap: 12px;
        margin: 6px 0;
        padding: 10px;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.05);
    }
    .thumb i {
        display: grid;
        flex: none;
        place-items: center;
        box-sizing: border-box;
        width: 88px;
        height: 56px;
        padding: 4px;
        overflow: hidden;
        border-radius: 8px;
        background: linear-gradient(135deg, #4f7cff, #7aa8ff);
        color: #fff;
        font: 700 10px/1.2 inherit;
        font-style: normal;
        text-align: center;
    }
    .thumb b {
        display: block;
        font-size: 14px;
    }
    .thumb small {
        font-size: 12px;
        color: rgba(255, 255, 255, 0.6);
    }
    .preview-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 8px 12px;
        border-bottom: 1px solid rgba(56, 189, 248, 0.35);
        background: rgba(56, 189, 248, 0.12);
        font-size: 13px;
    }
    .seg {
        display: inline-flex;
        gap: 2px;
        padding: 3px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 999px;
        background: rgba(0, 0, 0, 0.35);
    }
    .seg button {
        min-height: 36px;
        padding: 0 14px;
        border: 0;
        border-radius: 999px;
        background: transparent;
        color: rgba(255, 255, 255, 0.7);
        font: inherit;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
    }
    .seg button.on {
        background: linear-gradient(135deg, #8629fc, #4156f6);
        color: #fff;
    }
    .foot {
        position: absolute;
        inset-inline: 0;
        bottom: 0;
        z-index: 6;
        display: flex;
        gap: 8px;
        padding: 12px;
        padding-bottom: max(12px, env(safe-area-inset-bottom));
        background: linear-gradient(180deg, rgba(10, 8, 20, 0), rgba(10, 8, 20, 0.96) 30%);
    }
    .foot {
        flex-wrap: wrap;
    }
    .foot > * {
        flex: 1;
        justify-content: center;
    }
    .foot .foot-hint {
        flex: 1 1 100%;
        margin: 0;
        font-size: 13px;
        text-align: center;
        color: rgba(255, 255, 255, 0.85);
    }
    .foot .quiet {
        background: rgba(30, 27, 45, 0.96);
    }
    .toast {
        position: absolute;
        inset-inline: 12px;
        bottom: max(16px, env(safe-area-inset-bottom));
        z-index: 7;
        display: flex;
        align-items: center;
        gap: 8px;
        width: fit-content;
        max-width: calc(100% - 24px);
        margin-inline: auto;
        padding: 10px 16px;
        border: 1px solid rgba(74, 222, 128, 0.45);
        border-radius: 999px;
        background: rgba(42, 38, 64, 0.97);
        color: #fff;
        font-size: 13px;
        pointer-events: none;
    }
</style>
