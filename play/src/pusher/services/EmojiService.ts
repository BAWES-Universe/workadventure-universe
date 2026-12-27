import axios, { isAxiosError } from "axios";
import { z } from "zod";
import { customEmojiName } from "../../common/CustomEmoji";
import { ADMIN_API_TOKEN, ADMIN_API_URL } from "../enums/EnvironmentVariable";

/** A request about a universe's emojis that Orbit refused, or that cannot be made. `code` is Orbit's error code. */
export class EmojiError extends Error {
    constructor(public readonly code: string, public readonly status: number) {
        super(code);
        this.name = "EmojiError";
    }
}

/** Who is asking, as Orbit names a person: a signed-in account by its uuid or email, or a guest. */
export interface EmojiPerson {
    signedIn: boolean;
    identifier: string | null;
}

const UniverseEmoji = z.object({
    id: z.string(),
    name: z.string().regex(/^[a-z0-9_]{2,32}$/),
    url: z.string().url(),
    animated: z.boolean(),
    addedByName: z.string().nullable(),
    canRemove: z.boolean(),
});

const UniverseEmojis = z.object({
    universeId: z.string(),
    universeName: z.string(),
    emojis: z.array(UniverseEmoji),
    canAdd: z.boolean(),
    // How many of each kind the universe may hold, so that the add sheet can say there is no room before a try
    limits: z.object({ maxStill: z.number(), maxAnimated: z.number() }).optional(),
    // The universes the person is a member of, so that an emoji's card may name one. Absent from an older Orbit
    memberOf: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
});
export type UniverseEmojis = z.infer<typeof UniverseEmojis>;

/** What a game without Orbit, or one whose Orbit does not have emojis yet, has: none, and nothing to add. */
const NONE: UniverseEmojis = { universeId: "", universeName: "", emojis: [], canAdd: false };

const OrbitError = z.object({ error: z.string() });

/** A call with no answer by now is given up, so nothing waits on it for good. */
const ORBIT_TIMEOUT_MS = 10_000;
/** How long a room's names are trusted before an emote with one is checked again. */
const NAMES_KEPT_MS = 30_000;
/** A name not in the list asks again (it may have just been added), but not more often than this. */
const NAMES_ASKED_AGAIN_MS = 5_000;

type HttpClient = Pick<typeof axios, "post" | "get">;

export class EmojiService {
    private readonly names = new Map<string, { at: number; names: Promise<Set<string>> }>();

    constructor(
        private readonly baseUrl: string | undefined,
        private readonly token: string | undefined,
        private readonly http: HttpClient = axios,
        private readonly now: () => number = Date.now
    ) {}

    /** The emojis of the room's universe, and whether this person may add one. */
    async list(roomUrl: string, person: EmojiPerson): Promise<UniverseEmojis> {
        if (!this.baseUrl || !this.token) return NONE;
        try {
            const response = await this.http.post(
                `${this.baseUrl}/api/emojis/list`,
                { roomUrl, person },
                { headers: { Authorization: `${this.token}` }, timeout: ORBIT_TIMEOUT_MS }
            );
            return UniverseEmojis.parse(response.data);
        } catch (error) {
            // Not a room of a universe, or an Orbit from before emojis
            if (isAxiosError(error) && error.response?.status === 404) return NONE;
            throw this.refusal(error);
        }
    }

    /** Adds one, from the picture as the person chose it: Orbit checks it, resizes it and says no in its own codes. */
    async add(roomUrl: string, person: EmojiPerson, name: string, picture: Buffer): Promise<void> {
        if (!this.baseUrl || !this.token) throw new EmojiError("emojis_unavailable", 503);
        const form = new FormData();
        form.set("request", JSON.stringify({ roomUrl, person, name }));
        form.set("picture", new Blob([new Uint8Array(picture)]), "emoji");
        try {
            await this.http.post(`${this.baseUrl}/api/emojis`, form, {
                headers: { Authorization: `${this.token}` },
                timeout: ORBIT_TIMEOUT_MS,
            });
        } catch (error) {
            throw this.refusal(error);
        }
        this.names.delete(roomUrl);
    }

    /** One emoji's picture, for the person's own app to copy into a private chat. Only from the universe's own list. */
    async picture(roomUrl: string, person: EmojiPerson, id: string): Promise<Buffer> {
        const emoji = (await this.list(roomUrl, person)).emojis.find((candidate) => candidate.id === id);
        if (!emoji) throw new EmojiError("not_found", 404);
        const response = await this.http.get<ArrayBuffer>(emoji.url, {
            responseType: "arraybuffer",
            maxContentLength: 6 * 1024 * 1024,
            timeout: ORBIT_TIMEOUT_MS,
        });
        return Buffer.from(response.data);
    }

    /** Whether ":name:" is one of the room's universe's emojis. When that cannot be found out, it is not. */
    async isUniverseEmoji(roomUrl: string, emote: string): Promise<boolean> {
        const name = customEmojiName(emote);
        if (!name) return false;
        let kept = this.names.get(roomUrl);
        if (!kept || this.now() - kept.at > NAMES_KEPT_MS) kept = this.askNames(roomUrl);
        if ((await kept.names).has(name)) return true;
        if (this.now() - kept.at <= NAMES_ASKED_AGAIN_MS) return false;
        return (await this.askNames(roomUrl).names).has(name);
    }

    private askNames(roomUrl: string) {
        const names = this.list(roomUrl, { signedIn: false, identifier: null }).then(
            (universe) => new Set(universe.emojis.map((emoji) => emoji.name))
        );
        const kept = { at: this.now(), names };
        this.names.set(roomUrl, kept);
        // A failure is not remembered
        names.catch(() => {
            if (this.names.get(roomUrl) === kept) this.names.delete(roomUrl);
        });
        return kept;
    }

    private refusal(error: unknown): unknown {
        if (isAxiosError(error) && error.response && error.response.status >= 400) {
            const body = OrbitError.safeParse(error.response.data);
            if (body.success) return new EmojiError(body.data.error, error.response.status);
        }
        return error;
    }
}

export const emojiService = new EmojiService(ADMIN_API_URL, ADMIN_API_TOKEN);
