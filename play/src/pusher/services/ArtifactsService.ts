import type { AxiosRequestConfig } from "axios";
import axios, { isAxiosError } from "axios";
import { z } from "zod";
import {
    cardPreview,
    versionPictureAnswer,
    type PictureChange,
    type VersionPictureAnswer,
} from "../../common/ArtifactPictures";
import { ADMIN_API_TOKEN, ADMIN_API_URL } from "../enums/EnvironmentVariable";

/**
 * An artifact request Orbit refused, or that cannot be made at all.
 * `code` is Orbit's error code (not_found, version_not_found...); `status` is the HTTP status the browser gets.
 */
export class ArtifactsError extends Error {
    /** `unsure`: a start's refusal that may still have made an order (Orbit says so), so the buyer can be offered Check payment */
    constructor(public readonly code: string, public readonly status: number, public readonly unsure = false) {
        super(code);
        this.name = "ArtifactsError";
    }
}

/** Who is looking, as Orbit names a person: a signed-in account by its uuid or email, or a guest. */
export interface ArtifactPerson {
    signedIn: boolean;
    identifier: string | null;
}

export interface ArtifactViewer {
    person: ArtifactPerson;
    /** The pusher vouches for it: the person is in the chat named in `chat`, right now. */
    inChat: boolean;
    /** The chat the person is vouched for; Orbit counts `inChat` only when it is the chat the artifact was made in. */
    chat?: { kind: "nearby" | "dm"; ref: string };
}

const VersionView = z.object({
    number: z.number(),
    // The title the artifact had when this version was made (Publish round 2); an Orbit that does not say it yet counts as none
    title: z.string().nullable().optional(),
    // The last time this version was published, for "Was published <time>"; none if it never was
    publishedAt: z.string().nullable().optional(),
    summary: z.string().nullable(),
    askedByName: z.string().nullable(),
    sizeBytes: z.number(),
    createdAt: z.string(),
    // Null for a "Just you" artifact (game #1994) everywhere but in the answer to its owner opening it
    url: z.string().nullable(),
});
export type ArtifactVersionView = z.infer<typeof VersionView>;

/**
 * The version an opening shows. The address of a "Just you" artifact is for that one opening and stops: Orbit says when
 * (`urlExpiresAt`), and names the songs, pictures and videos beside the page (`media`), which a page left open goes on
 * fetching from that address.
 */
const OpenedVersionAnswer = VersionView.extend({
    urlExpiresAt: z.string().optional(),
    media: z.array(z.unknown()).optional(),
});

const ArtifactView = z.object({
    id: z.string(),
    title: z.string(),
    kind: z.string(),
    makerName: z.string(),
    owner: z.object({ name: z.string().nullable() }).nullable(),
    version: z.number(),
    openScope: z.string(),
    changeScope: z.string(),
    chatKind: z.string().nullable(),
    expiresAt: z.string().nullable(),
    // What the owner published (game #2115), or none. `available` is told to its owner only: false when that version is gone.
    // An Orbit that does not say it yet counts as nothing published.
    published: z
        .object({ version: z.number(), at: z.string(), available: z.boolean().optional() })
        .nullable()
        .optional(),
    // An older page whose link shows every change right away (Publish round 2); an Orbit that does not say it yet has none
    followsLatest: z.boolean().optional(),
    // When it last changed, for "Edited <time>" and "Published <time>" in the window's header
    updatedAt: z.string().optional(),
});

const Rights = z.object({
    owner: z.boolean(),
    change: z.boolean(),
    manage: z.boolean(),
    copy: z.boolean(),
    // In the chat it was made in right now (game #1584); an Orbit that does not say it yet counts as not in it
    inChat: z.boolean().optional(),
});

const Opened = z.object({ artifact: ArtifactView, version: VersionView, you: Rights });
/** Orbit's format: opening UUID, two positive JS integers and two base64url SHA-256 MACs. Orbit verifies both. */
export const RenderToken = z
    .string()
    .regex(/^[a-f0-9-]{36}\.[1-9]\d{0,15}\.[1-9]\d{0,15}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);
const OpenedAnswer = Opened.extend({
    version: OpenedVersionAnswer,
    renderToken: RenderToken.optional().catch(undefined),
});

/** What the browser is told about the address of the version on show, when that address stops (a "Just you" one). */
export interface ArtifactAddressLife {
    /**
     * How long the address goes on working, from now. A length of time and not a moment, so that a browser whose clock
     * is wrong still asks for a new one in time.
     */
    urlLifeMs?: number;
    /** The page has songs, pictures or videos beside it, which it may fetch from that address at any moment. */
    urlHasMedia?: boolean;
}
export type OpenedArtifact = Omit<z.infer<typeof Opened>, "version"> & {
    version: ArtifactVersionView & ArtifactAddressLife;
    renderToken?: string;
};

const Shared = z.object({ artifact: ArtifactView });
export type SharedArtifact = z.infer<typeof Shared>;

/**
 * A page that takes payments, as the game's window may know it (game #2044): whether it does, the checkout the owner's amount
 * made, and where an order stands. Nothing of the key, the amount's terms or the service's own answer comes through.
 */
const PayAnswer = z.object({
    enabled: z.boolean().optional(),
    orderId: z.string().nullable().optional(),
    checkoutUrl: z.string().nullable().optional(),
    app: z.string().optional(),
    status: z.enum(["checking", "paid", "not_paid", "cant_confirm", "none"]).optional(),
    testPayment: z.boolean().optional(),
    /**
     * How long the window may wait before asking about an order again, in milliseconds. The window keeps it between one and
     * thirty seconds itself, so an odd number (a fraction, a negative, a huge one) is only a hint it ignores and must never
     * cost the answer its status (a paid order told as a failed request)
     */
    pollAfterMs: z
        .unknown()
        .transform((ms) => (typeof ms === "number" && Number.isFinite(ms) ? ms : undefined))
        .optional(),
    /**
     * A `checking` answer for an order that closed while its payment service has still not had the last word: there is no checkout to go on with and
     * nothing to wait on for twenty minutes. Only `true` is kept: anything else is no reason to lose the rest of the answer
     */
    longWait: z
        .unknown()
        .transform((value) => (value === true ? true : undefined))
        .optional(),
    /** When a restored purchase was paid, for "Your purchase from 19 Nov is back." */
    paidAt: z.string().nullable().optional(),
    /** A start sent again found the order it had made */
    reused: z.boolean().optional(),
    /** What Orbit used for the person who asked (a real account, or the recovery code): the asking person's kind, not the order's */
    // A word this does not know is dropped (see `pay`), never a reason to lose the rest of the answer (a paid status)
    buyer: z.string().optional(),
    /** A restore found the buyer's own order (`own`) or the one of a receipt link they opened (`receipt`); a word this does not know is dropped (see `pay`) */
    via: z.string().optional(),
});
export type ArtifactPayAnswer = Omit<z.infer<typeof PayAnswer>, "buyer" | "via"> & {
    buyer?: "account" | "guest";
    via?: "own" | "receipt";
};

/** What the window may ask of the payment side of a page: one of start, order, check or restore (see `pay`). */
export interface ArtifactPayRequest {
    start?: boolean;
    order?: string;
    intentId?: string;
    check?: boolean;
    restore?: boolean;
    recoveryCode?: string;
    receiptCode?: string;
    /** With a start: the version the window has open (Orbit never charges terms set on a newer one on it) */
    shownVersion?: number;
}

/**
 * Who can open it: just its owner (game #1994), people in the chat it was made in, anyone with the link, or anyone with the
 * link and only the version its owner published (game #2115).
 */
export const OPEN_SCOPES = ["me", "chat", "link", "public"] as const;
/** Who can ask for changes: only its owner, or everyone who can open it, in its chat. */
export const CHANGE_SCOPES = ["owner", "openers"] as const;

export interface ArtifactSharing {
    openScope?: (typeof OPEN_SCOPES)[number];
    changeScope?: (typeof CHANGE_SCOPES)[number];
}

/** A row of a chat's list (game #1474): also when it last changed and whether it is the asking person's own. */
const ChatArtifactView = ArtifactView.extend({ ...cardPreview, yours: z.boolean(), updatedAt: z.string() });
const ChatArtifactPage = z.object({
    artifacts: z.array(ChatArtifactView),
    total: z.number().int().min(0),
    next: z.number().int().min(0).nullable(),
});
export type ChatArtifactPage = z.infer<typeof ChatArtifactPage>;

/** A row of Your artifacts (game #1609): every one the person owns, with when it last changed. */
const OwnedArtifactView = ArtifactView.extend({ updatedAt: z.string() });
const OwnedArtifactPage = z.object({
    artifacts: z.array(OwnedArtifactView),
    total: z.number().int().min(0),
    next: z.number().int().min(0).nullable(),
});
export type OwnedArtifactPage = z.infer<typeof OwnedArtifactPage>;

const VersionList = z.object({ versions: z.array(VersionView) });
const VersionCode = z.object({ version: VersionView, content: z.string() });
export type ArtifactVersionPicture = VersionPictureAnswer;
export type ArtifactVersionCode = z.infer<typeof VersionCode>;

const OrbitErrorBody = z.object({
    error: z.string(),
    // Only a real `true` counts (see `call`); any other value never costs the error its code
    unsure: z.unknown().optional(),
});

/**
 * Orbit cannot keep files private as it is set up (it does not know its own address). Not a breakdown: the browser is
 * told which, so "Just you" is never shown as saved when it was not.
 */
const PRIVATE_FILES_OFF = "private_files_not_configured";

/**
 * Whether the browser's own request leaves it free to be counted: neither Do Not Track nor Global Privacy Control is on.
 * Orbit only sees the pusher's call, so it counts one only when the pusher says it looked and found neither.
 */
export function mayMeasure(headers: Record<string, string | string[] | undefined>): boolean {
    return [headers["dnt"], headers["sec-gpc"]].every(
        (value) =>
            !String(value ?? "")
                .split(",")
                .some((part) => part.trim() === "1")
    );
}

const measuredHeaders = (measure: boolean): Record<string, string> =>
    measure ? { "X-Artifact-Privacy": "allowed" } : {};

interface HttpClient {
    post(url: string, body: unknown, config: AxiosRequestConfig): Promise<{ data: unknown }>;
    put(url: string, body: unknown, config: AxiosRequestConfig): Promise<{ data: unknown }>;
}

/**
 * Client of Orbit's artifact routes for the game (live artifacts, game #1422, Orbit #622). The pusher is the game's
 * server: it names the person from their signed token and says whether they are in the chat the artifact was made in,
 * so the browser can never claim either.
 */
/** What the window asks about a page's AI job: nothing more for where it stands, `inputs` for one use, `approve` or `stop` for its owner. */
export interface ArtifactAiRequest {
    inputs?: Record<string, string | number>;
    approve?: {
        hash: string;
        runsOn: string;
        usesPerDay: number;
        usesPerVisitor: number;
        triesPerVisitor: number;
        answerTokens?: number | null;
    };
    stop?: boolean;
    toldMakersServer?: boolean;
}

const AiAnswer = z.object({
    // One use: how it ended, with the text when it worked
    status: z.string().optional(),
    text: z.string().optional(),
    // Where the job stands: none, waiting, on or stopped
    state: z.string().optional(),
    usedUp: z.boolean().optional(),
    makerOut: z.boolean().optional(),
    makersServer: z.boolean().optional(),
    owner: z
        .object({
            job: z.object({
                instruction: z.string(),
                sends: z.array(z.object({ name: z.string(), label: z.string() })),
                returns: z.string(),
                hash: z.string(),
            }),
            state: z.string(),
            runsOn: z.string().nullable(),
            usesPerDay: z.number().nullable(),
            usesPerVisitor: z.number().nullable(),
            triesPerVisitor: z.number().nullable(),
            answerTokens: z.number().nullable(),
            answerMax: z.number(),
            usedToday: z.number(),
            keys: z.array(
                z.object({
                    id: z.string(),
                    name: z.string(),
                    // A key can be saved with no model of its own
                    model: z.string().nullable(),
                    working: z.boolean(),
                    answerMax: z.number(),
                })
            ),
            universeLeft: z.number().nullable(),
            universeResetsAt: z.string().nullable(),
            liveStillRuns: z.boolean(),
            waitsForPublish: z.boolean(),
        })
        .optional(),
});

export type ArtifactAiAnswer = z.infer<typeof AiAnswer>;

export class ArtifactsService {
    constructor(
        private readonly baseUrl: string | undefined,
        private readonly token: string | undefined,
        private readonly http: HttpClient = axios,
        private readonly now: () => number = Date.now
    ) {}

    isEnabled(): boolean {
        return !!this.baseUrl && !!this.token;
    }

    /**
     * One question to Orbit's team Library (common/Library.ts). Orbit answers a refusal with a code ("maker_only",
     * "shelf_full"); the game keeps it, so the screen can say which, and nothing else of the answer.
     */
    async libraryRequest(
        path: string,
        body: object,
        person: ArtifactPerson,
        answer: z.ZodTypeAny,
        /** The browser's time zone, the day a team publish counts on. */
        timeZone?: string
    ): Promise<unknown> {
        if (!this.baseUrl || !this.token) throw new ArtifactsError("unavailable", 503);
        try {
            const response = await this.http.post(
                `${this.baseUrl}/api/library/${path}`,
                { ...body, person },
                // Adding a copy moves files in storage, so it may take longer than a read
                {
                    headers: { Authorization: this.token, ...(timeZone ? { "X-Time-Zone": timeZone } : {}) },
                    maxRedirects: 0,
                    timeout: 30_000,
                }
            );
            return answer.parse(response.data);
        } catch (error) {
            const response = isAxiosError(error) ? error.response : undefined;
            const refusal = OrbitErrorBody.safeParse(response?.data);
            const code = refusal.success && /^[a-z_]{1,64}$/.test(refusal.data.error) ? refusal.data.error : undefined;
            // "busy" (503) is told as itself: trying again in a moment works
            if (response && code && ((response.status >= 400 && response.status < 500) || code === "busy")) {
                throw new ArtifactsError(code, response.status);
            }
            if (response && response.status >= 400 && response.status < 500) {
                throw new ArtifactsError("refused", response.status);
            }
            throw new ArtifactsError("unavailable", 502);
        }
    }

    /** The controller supplies a fixed route and schema. A failed request must never log its search or report text. */
    async discoverRequest(
        path: string,
        body: object,
        viewer: ArtifactViewer,
        answer: z.ZodTypeAny,
        privacy?: { dnt: boolean; gpc: boolean },
        // The reasons for a refusal that the game may be told. Every other refusal stays indistinguishable.
        reasons: readonly string[] = []
    ): Promise<unknown> {
        if (!this.baseUrl || !this.token) throw new ArtifactsError("unavailable", 503);
        try {
            const response = await this.http.post(
                `${this.baseUrl}${path}`,
                { ...body, viewer },
                // Same timeout as DailyPublishingController. Do not follow a redirect with our credential.
                {
                    headers: {
                        Authorization: this.token,
                        ...(privacy?.dnt ? { DNT: "1" } : {}),
                        ...(privacy?.gpc ? { "Sec-GPC": "1" } : {}),
                    },
                    maxRedirects: 0,
                    timeout: 10_000,
                }
            );
            return answer.parse(response.data);
        } catch (error) {
            const status = isAxiosError(error) ? error.response?.status : undefined;
            if (isAxiosError(error) && status && status >= 400 && status < 500) {
                const body = OrbitErrorBody.safeParse(error.response?.data);
                const reason = body.success && reasons.includes(body.data.error) ? body.data.error : "refused";
                throw new ArtifactsError(reason, status);
            }
            throw new ArtifactsError("unavailable", 502);
        }
    }

    /** What the box opens on (the latest version unless one is asked for) and what this person may do with it. */
    async open(
        id: string,
        viewer: ArtifactViewer,
        version?: number,
        intent: "window" | "lookup" = "lookup",
        measure = false
    ): Promise<OpenedArtifact> {
        const answer = await this.call(
            `/api/artifacts/${encodeURIComponent(id)}/open`,
            { viewer, version },
            OpenedAnswer,
            "post",
            { "X-Artifact-Intent": intent, ...measuredHeaders(measure) }
        );
        const { renderToken, ...opened } = answer;
        const { urlExpiresAt, media, ...shown } = answer.version;
        // An address that never stops (every artifact but a "Just you" one) has no life to tell
        const life = shown.url !== null && urlExpiresAt ? Date.parse(urlExpiresAt) - this.now() : NaN;
        return {
            ...opened,
            ...(renderToken && intent === "window" && !answer.you.owner ? { renderToken } : {}),
            version: {
                ...shown,
                ...(Number.isFinite(life) && life > 0
                    ? { urlLifeMs: life, ...(media?.length ? { urlHasMedia: true } : {}) }
                    : {}),
            },
        };
    }

    /** Orbit binds the one-use receipt to the viewer and version. No chat, page address or box-supplied details. */
    async render(id: string, renderToken: string, viewer: ArtifactViewer, measure = false): Promise<void> {
        if (!this.isEnabled()) return;
        await this.http.post(
            `${this.baseUrl}/api/artifacts/${encodeURIComponent(id)}/render`,
            { renderToken, viewer },
            {
                headers: { ...measuredHeaders(measure), Authorization: `${this.token}` },
                maxRedirects: 0,
                // OTLP default export deadline: github.com/open-telemetry/opentelemetry-specification/blob/main/specification/protocol/exporter.md
                signal: AbortSignal.timeout(10_000),
            }
        );
    }

    async listVersions(id: string, viewer: ArtifactViewer): Promise<ArtifactVersionView[]> {
        const answer = await this.call(`/api/artifacts/${encodeURIComponent(id)}/versions`, { viewer }, VersionList);
        return answer.versions;
    }

    /** The owner makes an older version the latest again: a new version with its file, so nothing is lost. */
    restore(id: string, number: number, viewer: ArtifactViewer, measure = false): Promise<OpenedArtifact> {
        return this.call(
            `/api/artifacts/${encodeURIComponent(id)}/restore`,
            { viewer, number },
            Opened,
            "post",
            measuredHeaders(measure)
        );
    }

    /** The owner says who can open it and who can ask for changes; the answer is the artifact as it now is. */
    share(id: string, sharing: ArtifactSharing, viewer: ArtifactViewer, measure = false): Promise<SharedArtifact> {
        return this.call(
            `/api/artifacts/${encodeURIComponent(id)}/share`,
            { viewer, ...sharing },
            Shared,
            "put",
            measuredHeaders(measure)
        );
    }

    /**
     * The owner publishes a version (game #2115): the one they were looking at, or the latest. From then on people who open
     * it only by its link see that version. The answer is the artifact as it now is.
     */
    publish(
        id: string,
        version: number | undefined,
        viewer: ArtifactViewer,
        measure = false,
        /** The browser's time zone, the day a publish counts on. A header, so an older Orbit ignores it. */
        timeZone?: string
    ): Promise<SharedArtifact> {
        return this.call(`/api/artifacts/${encodeURIComponent(id)}/publish`, { viewer, version }, Shared, "post", {
            ...measuredHeaders(measure),
            ...(timeZone ? { "X-Time-Zone": timeZone } : {}),
        });
    }

    /**
     * The owner takes the page back from everyone who has its link (Publish round 2): visitors, those who have it open too, are
     * told it is not there at their next look. The answer is the artifact as it now is.
     */
    unpublish(id: string, viewer: ArtifactViewer, measure = false): Promise<SharedArtifact> {
        return this.call(
            `/api/artifacts/${encodeURIComponent(id)}/unpublish`,
            { viewer },
            Shared,
            "post",
            measuredHeaders(measure)
        );
    }

    /**
     * The payment side of a page (game #2044). With nothing asked: whether the page takes payments. `start` makes a checkout
     * for the owner's amount (the viewer sends no amount; the window's own `intentId` makes a start sent again find the
     * order it made); `order` asks where an order stands; `check` (with `intentId`) asks about the order that wish made;
     * `restore` asks for this buyer's purchase. A guest's window sends its `recoveryCode`.
     */
    async pay(id: string, request: ArtifactPayRequest, viewer: ArtifactViewer): Promise<ArtifactPayAnswer> {
        const { buyer, via, ...answer } = await this.call(
            `/api/artifacts/${encodeURIComponent(id)}/pay`,
            { viewer, ...request },
            PayAnswer
        );
        return {
            ...answer,
            ...(buyer === "account" || buyer === "guest" ? { buyer } : {}),
            ...(via === "own" || via === "receipt" ? { via } : {}),
        };
    }

    /** A page with an AI job (item 45): where it stands, one use of it, and its owner's yes or stop. Orbit decides and calls the model. */
    ai(id: string, request: ArtifactAiRequest, viewer: ArtifactViewer, address?: string): Promise<ArtifactAiAnswer> {
        return this.call(
            `/api/artifacts/${encodeURIComponent(id)}/ai`,
            { viewer, ...(address ? { address } : {}), ...request },
            AiAnswer
        );
    }

    /** The picture of one version for its chat card, which Orbit takes the first time, and when it was made. */
    readPicture(
        id: string,
        number: number,
        viewer: ArtifactViewer,
        locale?: "ar" | "en"
    ): Promise<ArtifactVersionPicture> {
        const path = `/api/artifacts/${encodeURIComponent(id)}/versions/${number}/picture`;
        return this.call(path, { viewer, ...(locale ? { locale } : {}) }, versionPictureAnswer).catch(
            (err: unknown) => {
                // Old Orbit accepts only the viewer. Only retry that read, never a mutation or a denial.
                if (locale && err instanceof ArtifactsError && err.status === 400)
                    return this.call(path, { viewer }, versionPictureAnswer);
                throw err;
            }
        );
    }

    editPicture(
        id: string,
        number: number,
        viewer: ArtifactViewer,
        edit: PictureChange & { locale?: "ar" | "en" }
    ): Promise<ArtifactVersionPicture> {
        return this.call(
            `/api/artifacts/${encodeURIComponent(id)}/versions/${number}/picture`,
            { ...edit, viewer },
            versionPictureAnswer,
            "put"
        );
    }

    /** The code of one version, for the Code view. */
    readCode(id: string, number: number, viewer: ArtifactViewer): Promise<ArtifactVersionCode> {
        return this.call(`/api/artifacts/${encodeURIComponent(id)}/versions/${number}`, { viewer }, VersionCode);
    }

    /**
     * The artifacts made in this chat that the person may open, newest change first, a page at a time (the chat's
     * Artifacts group and list). `offset` is where the page starts: the `next` of the page before. In a direct chat
     * with a bot, `botId` adds what that bot made for the person in their other chats, as the bot itself can send it.
     */
    listInChat(viewer: ArtifactViewer, offset = 0, botId?: string): Promise<ChatArtifactPage> {
        return this.call("/api/artifacts/chat", { viewer, offset, ...(botId ? { botId } : {}) }, ChatArtifactPage);
    }

    /**
     * Every artifact the person owns, from every chat and bot, newest change first, a page at a time (Your artifacts in
     * the window, game #1609). A guest owns none.
     */
    listOwned(person: ArtifactPerson, offset = 0): Promise<OwnedArtifactPage> {
        return this.call("/api/artifacts/owned", { person, offset }, OwnedArtifactPage);
    }

    private async call<T>(
        path: string,
        body: unknown,
        answer: z.ZodType<T, z.ZodTypeDef, unknown>,
        method: "post" | "put" = "post",
        headers?: Record<string, string>
    ): Promise<T> {
        if (!this.isEnabled()) {
            throw new ArtifactsError("artifacts_unavailable", 503);
        }
        try {
            const response = await this.http[method](`${this.baseUrl}${path}`, body, {
                headers: { ...headers, Authorization: `${this.token}` },
            });
            return answer.parse(response.data);
        } catch (e) {
            if (isAxiosError(e) && e.response) {
                const error = OrbitErrorBody.safeParse(e.response.data);
                if (e.response.status >= 400 && e.response.status < 500) {
                    throw new ArtifactsError(
                        error.success ? error.data.error : "refused",
                        e.response.status,
                        error.success && error.data.unsure === true
                    );
                }
                if (error.success && error.data.error === PRIVATE_FILES_OFF) {
                    throw new ArtifactsError(PRIVATE_FILES_OFF, e.response.status);
                }
            }
            throw e;
        }
    }
}

export const artifactsService = new ArtifactsService(ADMIN_API_URL, ADMIN_API_TOKEN);
