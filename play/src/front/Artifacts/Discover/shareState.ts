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
        publication = ownerVisible ? next : undefined;
        reading = false;
        current = empty();
        set(current);
        if (publication) void read();
    }
    async function save(change: DiscoverApi.DiscoverChange | { review: true }) {
        const status = current.status;
        if (!status || !publication || current.pending) return;
        const listing = "review" in change ? undefined : change.on;
        if (listing !== undefined && (listing === status.on || (listing && !canTurnOn(publication, true, false))))
            return;
        if ("shelf" in change && status.shelf.lock) return;
        if ("review" in change && (!status.held || !status.itemId || current.requested)) return;
        const call = ++generation;
        reading = false;
        const pending = "review" in change ? "review" : listing === undefined ? "shelf" : listing ? "on" : "off";
        patch({ pending, problem: undefined });
        try {
            const client = await api();
            if (call !== generation) return;
            if ("review" in change && status.itemId) {
                await client.requestReview(status.itemId);
                if (call === generation) patch({ requested: true });
                return;
            }
            if ("review" in change) return;
            const result = await client.setDiscover(id, change);
            if (call !== generation) return;
            if (
                !forPublication(result.discover, publication) ||
                (listing !== undefined && result.discover.on !== listing)
            )
                throw new Error("Unconfirmed choice");
            patch({ status: result.discover, delayed: false });
            const receipt = acknowledged(result);
            if (receipt && pending === "on") void success(id, receipt.listed).catch(() => undefined);
        } catch (error) {
            if (call === generation) patch({ problem: writeFailure(error, pending === "off", discoverWords(locale)) });
        } finally {
            if (call === generation) {
                patch({ pending: undefined });
                if (!current.shelves.length) void shelves();
            }
        }
    }
    return { subscribe, connect, read, save, shelves };
}
export type ShareState = ReturnType<typeof discoverShare>;
