import { writable } from "svelte/store";
import { discoverWords } from "../../../i18n/discoverShare";
import type { PublishState } from "../publishState";
import type * as DiscoverApi from "./api";
import { acknowledged, canTurnOn, forPublication, writeFailure } from "./share";

type Client = Pick<typeof DiscoverApi, "getDiscoverStatus" | "getShelves" | "setDiscover" | "requestReview">;
type Model = {
    status?: DiscoverApi.DiscoverStatus;
    shelves: DiscoverApi.Shelf[];
    shelvesFailed?: boolean;
    problem?: string;
    delayed?: boolean;
    requested?: boolean;
    pending?: "on" | "off" | "shelf" | "review";
};
const empty = (): Model => ({ shelves: [] });
/** Yeses asked out of sight that have no answer yet, by page: a window opened again on the page waits for them too. */
const onTheWay = new Map<string, Promise<void>>();

async function notify(id: string, listed: boolean) {
    const [{ showSharingResult }, { openDiscover }] = await Promise.all([
        import("../DailyPublishing/window"),
        import("./open"),
    ]);
    await showSharingResult({ destination: "discover", listed, open: () => openDiscover(id) });
}

export function discoverShare(id: string, api: () => Promise<Client> = () => import("./api"), success = notify) {
    const { subscribe, set } = writable<Model>(empty());
    let current = empty();
    let publication: PublishState | undefined;
    let generation = 0;
    let key = "";
    let reading = false;
    let locale = "";
    // Asked to be listed while nothing was published: asked for once the publish is confirmed
    let wanted = false;
    function patch(changes: Partial<Model>) {
        current = { ...current, ...changes };
        set(current);
    }
    async function shelves() {
        const call = generation;
        try {
            const rows = await (await api()).getShelves();
            if (generation === call) patch({ shelves: rows, shelvesFailed: false });
        } catch {
            if (generation === call) patch({ shelvesFailed: true });
        }
    }
    function finishRead(call: number) {
        if (call === generation) reading = false;
    }
    async function read() {
        if (!publication || reading || current.pending) return;
        const call = generation;
        reading = true;
        if (!current.shelves.length) void shelves();
        try {
            const { discover } = await (await api()).getDiscoverStatus(id);
            if (call !== generation) return;
            if (!forPublication(discover, publication)) {
                patch({ status: undefined, delayed: false, problem: discoverWords(locale).failed });
                return;
            }
            patch({
                status: discover,
                requested: discover.held && discover.itemId === current.status?.itemId && current.requested,
                delayed: false,
                problem: undefined,
            });
            turnOnWhenReady();
        } catch {
            if (call === generation)
                patch({
                    status: current.status?.state === "checking" ? current.status : undefined,
                    delayed: current.status?.state === "checking",
                    problem: discoverWords(locale).failed,
                });
        } finally {
            finishRead(call);
        }
    }
    function connect(ownerVisible: boolean, next: PublishState, language: string) {
        locale = language;
        const tag = !ownerVisible
            ? ""
            : next.kind === "published"
            ? [next.kind, next.version, next.at].join("/")
            : next.kind;
        if (key === tag) return;
        key = tag;
        generation++;
        // A wish to be listed outlives this: looking at another window does not take the tap back
        publication = ownerVisible ? next : undefined;
        reading = false;
        current = empty();
        set(current);
        if (!publication) return;
        void read();
        // What is read now may be from before a yes that is still on its way was answered: read again then
        void onTheWay.get(id)?.then(refresh);
    }
    function refresh() {
        if (!publication || current.pending) return;
        generation++;
        reading = false;
        void read();
    }
    function turnOnWhenReady() {
        const status = current.status;
        if (!wanted || onTheWay.has(id) || !status || !publication || current.pending) return;
        if (!canTurnOn(publication, true, false)) return;
        wanted = false;
        // Already asked for: the publish itself starts the check
        if (!status.on) void save({ on: true });
    }
    /** "Show it on Discover": now when this version is published, else as soon as it is confirmed to be. */
    function turnOnNext() {
        wanted = true;
        turnOnWhenReady();
    }
    /**
     * The publish it waited for went out while the page was not on show: asked for now, as no status is read until it is back.
     * Not confirmed: the wish stays, so it is asked again on return, where a refusal is said.
     */
    function publishedAway(): Promise<void> {
        if (!wanted || publication || onTheWay.has(id)) return Promise.resolve();
        const asking = api()
            .then((client) => client.setDiscover(id, { on: true }))
            .then(
                (result) => {
                    // Said only while it is still wanted: it may have been taken back meanwhile
                    const receipt = wanted ? acknowledged(result) : undefined;
                    wanted = false;
                    if (receipt) void success(id, receipt.listed).catch(() => undefined);
                },
                () => undefined
            )
            .then(() => {
                onTheWay.delete(id);
            });
        onTheWay.set(id, asking);
        return asking;
    }
    /** The publish it waited for did not happen: nothing is listed later on its own. */
    function forget() {
        wanted = false;
    }
    async function save(change: { on: boolean } | { shelf: string } | { review: true }) {
        const status = current.status;
        if (!status || !publication || current.pending) return;
        if ("on" in change && (change.on === status.on || (change.on && !canTurnOn(publication, true, false)))) return;
        if ("shelf" in change && status.shelf.lock) return;
        // A held page is asked about once a session; a refused one when Orbit says it can still be asked about
        if (
            "review" in change &&
            (!status.itemId || (status.held ? current.requested : status.review?.state !== "open"))
        )
            return;
        // Taken off: an earlier wish to be listed goes with it
        if ("on" in change && !change.on) wanted = false;
        const call = ++generation;
        reading = false;
        const pending = "review" in change ? "review" : "shelf" in change ? "shelf" : change.on ? "on" : "off";
        patch({ pending, problem: undefined });
        // What was asked about may have changed or been answered: Orbit is read again, and the failure is said only if
        // it can still be asked about
        let moved: string | undefined;
        try {
            const client = await api();
            if (call !== generation) return;
            if ("review" in change && status.itemId) {
                await client.requestReview(status.itemId);
                if (call !== generation) return;
                if (status.held) patch({ requested: true });
                // Orbit took it: the next read brings its own time
                else patch({ status: { ...status, review: { state: "asked", at: new Date().toISOString() } } });
                return;
            }
            if ("review" in change) return;
            const result = await client.setDiscover(id, change);
            if (call !== generation) return;
            if (!forPublication(result.discover, publication) || ("on" in change && result.discover.on !== change.on))
                throw new Error("Unconfirmed choice");
            patch({ status: result.discover, delayed: false });
            const receipt = acknowledged(result);
            if (receipt && pending === "on") void success(id, receipt.listed).catch(() => undefined);
        } catch (error) {
            const code = (error as { status?: number } | undefined)?.status;
            const failure = writeFailure(error, pending === "off", discoverWords(locale));
            // A page the Universe team holds has no such answer to show instead, so its failure is always said
            if (pending === "review" && !status.held && (code === 404 || code === 409)) moved = failure;
            else if (call === generation) patch({ problem: failure });
        } finally {
            if (call === generation) {
                patch({ pending: undefined });
                if (!current.shelves.length) void shelves();
                const failure = moved;
                if (failure)
                    void read().then(() => {
                        if (call === generation && current.status?.review?.state === "open")
                            patch({ problem: failure });
                    });
            }
        }
    }
    /**
     * Makes sure it is off, and says so only on Orbit's own word. A status that was never read is not "off": the choice may
     * be on, and would list the page at a later publish without being asked.
     */
    async function turnOff(): Promise<boolean> {
        // A yes asked out of sight is answered first, so that this off is the last word. What was read before proves nothing
        const asked = onTheWay.get(id);
        if (asked) {
            wanted = false;
            await asked;
        }
        const known = asked ? undefined : current.status;
        if (known?.on === false && current.pending !== "on") return true;
        if (current.pending) return false;
        if (known) {
            if (known.on) await save({ on: false });
            return current.status?.on === false;
        }
        wanted = false;
        const call = ++generation;
        reading = false;
        patch({ pending: "off", problem: undefined });
        try {
            const { discover } = await (await api()).setDiscover(id, { on: false });
            if (discover.on) throw new Error("Unconfirmed choice");
            if (call === generation) patch({ status: discover, delayed: false });
            return true;
        } catch (error) {
            if (call === generation) patch({ problem: writeFailure(error, true, discoverWords(locale)) });
            return false;
        } finally {
            if (call === generation) patch({ pending: undefined });
        }
    }
    return { subscribe, connect, read, save, turnOff, shelves, turnOnNext, publishedAway, forget };
}
export type ShareState = ReturnType<typeof discoverShare>;
