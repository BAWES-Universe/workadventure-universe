import type { CardPictures } from "../../common/ArtifactPictures";
import { localUserStore } from "../Connection/LocalUserStore";
import type { ArtifactChat } from "./ArtifactApi";

export interface PreviewItem {
    subjectId: string;
    version: number;
    pictures?: CardPictures;
    listingId?: string | null;
    team?: boolean;
}

export interface Preview {
    card?: string;
    clip?: string;
    createdAt?: string;
    /** The owner's version is newer than the published one. */
    newer?: boolean;
    /** Settled: there is no picture to wait for, so a chat card gives its place back. */
    none?: boolean;
}

// Supplied exclusively by Orbit's version/listing endpoints. A raw sender, a page and a Brick can never supply these.
export function previewAddress(value: string | null | undefined, clip = false): string | undefined {
    if (!value) return;
    if (!clip && /^data:image\/(?:webp|jpeg);base64,[a-z0-9+/]+=*$/i.test(value)) return value;
    try {
        const url = new URL(value);
        if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.href;
    } catch {
        // Opening the artifact still works.
    }
    return;
}

function media(pictures?: CardPictures): Preview {
    return { card: previewAddress(pictures?.card), clip: previewAddress(pictures?.clip, true) };
}

async function refresh(
    { subjectId, version, listingId, team }: PreviewItem,
    chat: ArtifactChat | undefined,
    template: boolean
): Promise<Preview | undefined> {
    if (team) {
        const { itemPicture } = await import("./Library/api");
        return media((await itemPicture(subjectId, version)).pictures);
    }
    if (listingId) {
        const { getDetail } = await import("./Discover/api");
        const { item } = await getDetail(listingId);
        // Never slide from the version on the card to a later publication or a private draft.
        if (item.listingId !== listingId || item.subjectId !== subjectId || item.version !== version) return;
        return media(item.pictures);
    }
    if (template) return;
    const { versionPicture } = await import("./versionPicture");
    const answer = await versionPicture(subjectId, version, chat, false);
    if (!answer) return;
    return {
        ...media({ card: answer.pictures?.card ?? answer.picture, clip: answer.pictures?.clip ?? null }),
        createdAt: answer.createdAt,
        newer: answer.newer,
    };
}

export const RETRY_AT = [3000, 10000, 30000] as const;

/** One request for a visible chat card. Lists already carry an initial answer. Only pending pictures poll. */
export function watchPreview(
    node: HTMLElement,
    item: PreviewItem,
    chat: ArtifactChat | undefined,
    template: boolean,
    show: (preview: Preview) => void,
    /** What this page and version is showing already, when it is asked about again: it stays until the answer. */
    kept?: Preview
) {
    const token = localUserStore.getAuthToken();
    const initial = media(item.pictures);
    show(kept ?? initial);
    if (initial.card || !item.subjectId || !item.version || (template && !item.listingId)) return () => undefined;
    let visible = false,
        disposed = false,
        inFlight = false,
        finished = false;
    let step = item.pictures || item.listingId ? 0 : -1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let start = Date.now();
    let last = kept ?? initial;
    let none = kept?.none ?? false;
    const current = () => !disposed && token === localUserStore.getAuthToken();
    function schedule() {
        if (!visible || !current() || finished || inFlight || step >= RETRY_AT.length || timer !== undefined) return;
        if (step < 0) void ask();
        else timer = setTimeout(() => void ask(), Math.max(0, start + RETRY_AT[step] - Date.now()));
    }
    async function ask() {
        timer = undefined;
        if (!current() || !visible) return;
        inFlight = true;
        step++;
        try {
            const answer = await refresh(item, chat, template);
            if (!current()) return;
            if (answer) {
                last = answer;
                // Asked again after it was settled: the place stays given back until there is a picture for it
                none &&= !answer.card;
                show(none ? { ...answer, none } : answer);
            } else if (kept) {
                // Refused now: what was shown before goes. A place already given back stays so, and its date and line go too
                last = {};
                if (none) show({ none });
            }
            finished = !answer || !!answer.card;
        } catch (error) {
            finished = (error as { status?: number })?.status === 404;
        } finally {
            inFlight = false;
            if (step === 0) start = Date.now();
            // A list keeps its cards in line, with or without a picture
            const alone = !item.listingId && !item.team;
            if (alone && current() && !none && !last.card && (finished || step >= RETRY_AT.length)) {
                none = true;
                show({ ...last, none });
            }
            schedule();
        }
    }
    function visibility(on: boolean) {
        if (visible === on) return;
        visible = on;
        clearTimeout(timer);
        timer = undefined;
        if (visible) {
            if (step === 0) start = Date.now();
            if (!item.pictures && !item.listingId && !item.team && !inFlight) {
                // Recheck on return, using the version cache for a finished public image.
                finished = false;
                step = -1;
            }
            schedule();
        }
    }
    const observer =
        typeof IntersectionObserver === "undefined"
            ? undefined
            : new IntersectionObserver((entries) => visibility(entries[entries.length - 1]?.isIntersecting ?? false));
    if (observer) observer.observe(node);
    else visibility(true);
    return () => {
        disposed = true;
        clearTimeout(timer);
        observer?.disconnect();
    };
}
