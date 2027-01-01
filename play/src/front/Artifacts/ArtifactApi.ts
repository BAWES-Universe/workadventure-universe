import {
    PICTURE_EDIT_TYPE,
    type CardPictures,
    type PictureChange,
    type VersionPictureAnswer,
} from "../../common/ArtifactPictures";
import { ABSOLUTE_PUSHER_URL } from "../Enum/ComputedConst";
import { localUserStore } from "../Connection/LocalUserStore";
import { ADMIN_URL } from "../Enum/EnvironmentVariable";

/** The chat a card was seen in: the bubble's space (as the bots name it) or the Matrix room of a direct chat. */
export interface ArtifactChat {
    kind: "nearby" | "dm";
    ref: string;
}

export interface ArtifactVersionInfo {
    number: number;
    /** The title the artifact had when this version was made; none for a version from before titles were kept. */
    title?: string | null;
    /** The last time this version was published ("Was published <time>" in Version history); none if it never was. */
    publishedAt?: string | null;
    summary: string | null;
    askedByName: string | null;
    sizeBytes: number;
    createdAt: string;
    /**
     * Where the file is served from: an address outside the game's own, so a page that runs from it is cut off. None for
     * a "Just you" artifact (game #1994) anywhere but in the answer to its owner opening it.
     */
    url: string | null;
    /**
     * How long that address goes on working: the one a "Just you" artifact opens at is for that opening only. None for an
     * address that never stops.
     */
    urlLifeMs?: number;
    /** The page has songs, pictures or videos beside it, which it may fetch from that address at any moment. */
    urlHasMedia?: boolean;
}

/** The version the owner published: people who open the artifact only by its link see this one. */
export interface ArtifactPublished {
    version: number;
    at: string;
    /** Told to its owner only: false when that version is gone, so Share offers to publish again. */
    available?: boolean;
}

export interface OpenedArtifact {
    /** One opening only. Kept by the window, never passed to its frame. */
    renderToken?: string;
    artifact: {
        id: string;
        title: string;
        kind: string;
        makerName: string;
        version: number;
        openScope: string;
        changeScope: string;
        /** The kind of chat it was made in; a copy has none. */
        chatKind: string | null;
        expiresAt: string | null;
        /** What the owner published (game #2115): the version, when, and for its owner whether it is still there. */
        published?: ArtifactPublished | null;
        /** An older page whose link shows every change right away ("Every change goes live") until its owner chooses to publish. */
        followsLatest?: boolean;
        /** When it last changed: "Edited <time>" in the window's header, and "Published <time>" for someone shown what was published. */
        updatedAt?: string;
        /** The person who asked for it, who is "the owner" in the words people read; none for a guest's. */
        owner?: { name: string | null } | null;
    };
    version: ArtifactVersionInfo;
    /** `inChat`: in the chat it was made in right now, as the game's server vouched. */
    you: { owner: boolean; change: boolean; manage: boolean; copy: boolean; inChat?: boolean };
}

/** One artifact made in a chat, as its Artifacts group and list show it (game #1474). */
export interface ChatArtifact {
    pictures?: CardPictures;
    line?: string | null;
    id: string;
    title: string;
    kind: string;
    makerName: string;
    /** The person who asked for it; null for a guest's. */
    owner: { name: string | null } | null;
    version: number;
    /** Whether it is the asking person's own: the row names the owner only when it isn't. */
    yours: boolean;
    updatedAt: string;
    /** Who can open it, and what is published: Your artifacts says so in a row (Publish round 2). */
    openScope?: string;
    published?: ArtifactPublished | null;
    followsLatest?: boolean;
}

/** One page of a chat's artifacts: `total` in all, and where the next page starts (null at the end). */
export interface ChatArtifactPage {
    artifacts: ChatArtifact[];
    total: number;
    next: number | null;
}

/** An artifact request the game's server refused or could not make. */
export class ArtifactRequestError extends Error {
    /** `unsure`: a payment start that was refused may still have made an order; Check payment stays offered for that wish */
    constructor(public readonly status: number, public readonly code: string, public readonly unsure = false) {
        super(code);
        this.name = "ArtifactRequestError";
    }
    /** It is gone, or this person may not open it from here: nothing to try again. */
    get notAvailable(): boolean {
        return this.status === 404;
    }
}

export async function post<T>(
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
    contentType = "application/json"
): Promise<T> {
    let response: Response;
    try {
        response = await fetch(`${ABSOLUTE_PUSHER_URL}artifacts/${path}`, {
            method: "POST",
            headers: { "Content-Type": contentType, Authorization: localUserStore.getAuthToken() ?? "" },
            body: JSON.stringify(body),
            signal,
        });
    } catch {
        throw new ArtifactRequestError(0, "offline");
    }
    if (!response.ok) {
        const answer = (await response.json().catch(() => undefined)) as
            | { error?: unknown; unsure?: unknown }
            | undefined;
        throw new ArtifactRequestError(
            response.status,
            typeof answer?.error === "string" ? answer.error : "failed",
            answer?.unsure === true
        );
    }
    return (await response.json()) as T;
}

/** The artifact, the version to show (the latest unless one is asked for) and what this person may do with it. */
export function fetchArtifact(
    id: string,
    chat: ArtifactChat | undefined,
    version?: number,
    // Card previews, forwarding checks, address renewal and visitor polling are lookups.
    intent?: "window" | "lookup"
): Promise<OpenedArtifact> {
    return post<OpenedArtifact>(`${encodeURIComponent(id)}/open`, { chat, version, intent });
}

/** The host sends only Orbit's receipt. Never read a reply or retry, even if measurement is unavailable. */
export async function reportArtifactRender(id: string, renderToken: string): Promise<void> {
    const controller = new AbortController();
    // OTLP default export deadline: github.com/open-telemetry/opentelemetry-specification/blob/main/specification/protocol/exporter.md
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
        await fetch(`${ABSOLUTE_PUSHER_URL}artifacts/${encodeURIComponent(id)}/render`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: localUserStore.getAuthToken() ?? "" },
            body: JSON.stringify({ renderToken }),
            referrerPolicy: "no-referrer",
            redirect: "error",
            signal: controller.signal,
        });
    } catch {
        // Best effort. Even logging a failed request could disclose the link or the receipt.
    } finally {
        clearTimeout(timer);
    }
}

/**
 * The artifacts made in this chat that this person may open, newest change first, from `offset` on. In a direct chat
 * with a bot (`botId`) it also holds what that bot made for this person in other chats, such as nearby chat.
 */
export function fetchChatArtifacts(chat: ArtifactChat, offset = 0, botId?: string): Promise<ChatArtifactPage> {
    return post<ChatArtifactPage>("in-chat", { chat, offset, ...(botId ? { botId } : {}) });
}

/** Every artifact this person owns, from every chat and bot, newest change first, from `offset` on (game #1609). */
export async function fetchYourArtifacts(offset = 0): Promise<ChatArtifactPage> {
    const page = await post<ChatArtifactPage>("owned", { offset });
    return { ...page, artifacts: page.artifacts.map((artifact) => ({ ...artifact, yours: true })) };
}

/** Every version, newest first. */
export async function fetchArtifactVersions(
    id: string,
    chat: ArtifactChat | undefined
): Promise<ArtifactVersionInfo[]> {
    return (await post<{ versions: ArtifactVersionInfo[] }>(`${encodeURIComponent(id)}/versions`, { chat })).versions;
}

/** The owner makes an older version the latest again; the answer is the artifact with that new latest version. */
export function restoreArtifactVersion(
    id: string,
    number: number,
    chat: ArtifactChat | undefined
): Promise<OpenedArtifact> {
    return post<OpenedArtifact>(`${encodeURIComponent(id)}/restore`, { chat, number });
}

/**
 * Who can open it: just its owner, people in the chat it was made in, anyone with the link, or anyone with the link and only
 * the version the owner published (game #2115).
 */
export type ArtifactOpenScope = "me" | "chat" | "link" | "public";
export type ArtifactChangeScope = "owner" | "openers";

/** The owner says who can open it and who can ask for changes; the answer is the artifact as it now is. */
export async function shareArtifact(
    id: string,
    sharing: { openScope?: ArtifactOpenScope; changeScope?: ArtifactChangeScope },
    chat: ArtifactChat | undefined
): Promise<OpenedArtifact["artifact"]> {
    return (
        await post<{ artifact: OpenedArtifact["artifact"] }>(`${encodeURIComponent(id)}/share`, { chat, ...sharing })
    ).artifact;
}

/**
 * The owner publishes a version (game #2115): the one they were looking at. From then on people who open it only by its
 * link see it, until the owner publishes another. The answer is the artifact as it now is.
 */
export async function publishArtifact(
    id: string,
    version: number,
    chat: ArtifactChat | undefined
): Promise<OpenedArtifact["artifact"]> {
    // The day a publish counts on is the day where the person is
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    return (
        await post<{ artifact: OpenedArtifact["artifact"] }>(`${encodeURIComponent(id)}/publish`, {
            chat,
            version,
            timeZone,
        })
    ).artifact;
}

/**
 * The owner takes the page back from everyone who has its link (Publish round 2): visitors, those who have it open too, are told
 * it is not there at their next look. The owner and the people in its chat still open it, and it can be published again. The
 * answer is the artifact as it now is.
 */
export async function unpublishArtifact(
    id: string,
    chat: ArtifactChat | undefined
): Promise<OpenedArtifact["artifact"]> {
    return (await post<{ artifact: OpenedArtifact["artifact"] }>(`${encodeURIComponent(id)}/unpublish`, { chat }))
        .artifact;
}

/** The page "Anyone with the link" opens: Orbit's, view only and without signing in. None without Orbit. */
export function artifactLink(id: string, orbitUrl: string | undefined = ADMIN_URL): string | undefined {
    if (!orbitUrl) return undefined;
    return `${orbitUrl.replace(/\/+$/, "")}/a/${encodeURIComponent(id)}`;
}

/** The text of one version, for the Code view and for a document. */
export function fetchArtifactCode(
    id: string,
    number: number,
    chat: ArtifactChat | undefined
): Promise<{ version: ArtifactVersionInfo; content: string }> {
    return post(`${encodeURIComponent(id)}/versions/${number}`, { chat });
}

/** What a chat card asks of one version: when it was made, and the picture Orbit took of it, if it has one. */
export type ArtifactVersionPicture = VersionPictureAnswer;

/** Not counted as opening it. */
export function fetchArtifactPicture(
    id: string,
    number: number,
    chat: ArtifactChat | undefined,
    locale?: "ar" | "en"
): Promise<ArtifactVersionPicture> {
    return post(`${encodeURIComponent(id)}/versions/${number}/picture`, { chat, locale });
}

export function saveArtifactPicture(
    id: string,
    number: number,
    chat: ArtifactChat | undefined,
    edit: PictureChange,
    locale: "ar" | "en"
): Promise<ArtifactVersionPicture> {
    return post(
        `${encodeURIComponent(id)}/versions/${number}/picture/edit`,
        { chat, ...edit, locale },
        undefined,
        PICTURE_EDIT_TYPE
    );
}

/** The payment side of a page that takes payments (game #2044): nothing but what the page's window may know. */
export interface ArtifactPay {
    enabled?: boolean;
    orderId?: string | null;
    /** Where the buyer pays; only an https address is ever opened */
    checkoutUrl?: string | null;
    app?: string;
    /** `none`: a restore found no purchase of this buyer's */
    status?: "checking" | "paid" | "not_paid" | "cant_confirm" | "none";
    testPayment?: boolean;
    /** How long to wait before asking about the order again, in milliseconds (the server slows it down for an order that waits) */
    pollAfterMs?: number;
    /**
     * Of a `checking` answer: the order closed and the payment service has not had the last word. There is no link and nothing to wait on for
     * twenty minutes: the line says it is still being checked. An answer without it (an older Orbit) is read as before.
     */
    longWait?: boolean;
    /** When a restored purchase was paid (ISO), so the line can say "Your purchase from 19 Nov is back." */
    paidAt?: string | null;
    /** A start sent again found the order it had made, and made no second one */
    reused?: boolean;
    /**
     * What Orbit used for the person who ASKED: `account` for a real signed-in account, `guest` for the recovery code (a signed-in person
     * whose Orbit account is a guest account is a guest). It is the asking person's kind, not the order's: never given to the page.
     */
    buyer?: "account" | "guest";
    /**
     * Of a restore: the buyer's own order (`own`), or the one of a receipt link they opened (`receipt`, never asked again). An `own` order that is
     * `checking` with no `checkoutUrl` is a start that has not finished yet (an early reload): Restore is asked again after `pollAfterMs`.
     */
    via?: "own" | "receipt";
}

/** What the window asks of the payment side of a page: one of start, order, check or restore. */
export interface ArtifactPayRequest {
    /** A checkout for the owner's amount. With `intentId`, a start sent again finds the order it made. */
    start?: boolean;
    /** Where one order stands */
    order?: string;
    /** The window's own id for one purchase wish: made here for each tap, never by the page */
    intentId?: string;
    /** Check payment: where the order that wish made stands */
    check?: boolean;
    /** Restore purchase: this buyer's verified paid order for the page's offer */
    restore?: boolean;
    /** With a start: the version on screen, so terms set on a newer version are never charged on it */
    shownVersion?: number;
    /** What a guest's window keeps for them (Orbit stores only its hash), and the code of a receipt link they opened */
    recoveryCode?: string;
    receiptCode?: string;
}

/** Whether the page takes payments; `start` makes a checkout for the owner's amount, `order` asks where an order stands, `check` and `restore` get back to a purchase. */
export function payOnArtifact(
    id: string,
    chat: ArtifactChat | undefined,
    request: ArtifactPayRequest = {},
    /** Lets the caller stop waiting for the answer for good (the request is dropped, its answer never read) */
    signal?: AbortSignal
): Promise<ArtifactPay> {
    return post<ArtifactPay>(`${encodeURIComponent(id)}/pay`, { chat, ...request }, signal);
}

/** The one AI job of a page, as its owner sees it (item 45). */
export interface ArtifactAiOwner {
    job: { instruction: string; sends: { name: string; label: string }[]; returns: string; hash: string };
    state: string;
    /** `universe-ai`, or the id of one of the owner's own keys; null until they choose */
    runsOn: string | null;
    usesPerDay: number | null;
    usesPerVisitor: number | null;
    triesPerVisitor: number | null;
    /** The longest answer they chose, in tokens; null follows `answerMax` */
    answerTokens: number | null;
    /** The longest answer Universe AI allows */
    answerMax: number;
    usedToday: number;
    keys: { id: string; name: string; model: string | null; working: boolean; answerMax: number }[];
    /** While it runs on their Universe AI: the replies left in their usage window (null: no limit), and its end */
    universeLeft: number | null;
    universeResetsAt: string | null;
    /** A new job waits, and the one allowed before still runs for visitors */
    liveStillRuns: boolean;
    /** Allowed, and visitors get it once this version is published */
    waitsForPublish: boolean;
}

/** Where a page's AI job stands for this person, or how one use of it ended. */
export interface ArtifactAi {
    status?: string;
    text?: string;
    /** `none`, `waiting` (for its owner's yes), `on` or `stopped` */
    state?: string;
    usedUp?: boolean;
    /** Used up because the maker's own usage is, which does not come back tomorrow */
    makerOut?: boolean;
    /** It runs on the maker's own AI server, which may keep what is typed */
    makersServer?: boolean;
    owner?: ArtifactAiOwner;
}

/** The owner's yes: the job they were shown, what it runs on and their numbers. */
export interface ArtifactAiApproval {
    hash: string;
    runsOn: string;
    usesPerDay: number;
    usesPerVisitor: number;
    triesPerVisitor: number;
    /** Left out or null, the answer length follows the reply limit */
    answerTokens?: number | null;
}

export interface ArtifactAiRequest {
    inputs?: Record<string, string | number>;
    approve?: ArtifactAiApproval;
    stop?: boolean;
    /** With `inputs`: the line on screen says it goes to the maker's own server */
    toldMakersServer?: boolean;
}

export function aiOnArtifact(
    id: string,
    chat: ArtifactChat | undefined,
    request: ArtifactAiRequest = {}
): Promise<ArtifactAi> {
    return post<ArtifactAi>(`${encodeURIComponent(id)}/ai`, { chat, ...request });
}
