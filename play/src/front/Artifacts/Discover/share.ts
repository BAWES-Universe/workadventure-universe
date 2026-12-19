import type { ShareWords } from "../../../i18n/discoverShare";
import type { PublishState } from "../publishState";
import type { DiscoverResult, DiscoverStatus, Shelf } from "./api";

export function canTurnOn(publication: PublishState, owner: boolean, changing: boolean) {
    // A legacy live-edit page has no checked, published snapshot either.
    return owner && publication.kind === "published" && !changing;
}

export function forPublication(status: DiscoverStatus, publication: PublishState) {
    if (!status.on) return status.state === "off";
    if (status.state === "off") return false;
    if (status.state === "not_listed" && status.version === null) return true;
    return publication.kind === "published" && status.version === publication.version;
}

export function shelfChoice(status: DiscoverStatus) {
    const choice = status.shelf.lock ?? status.shelf.maker;
    return choice.state === "none" ? "none" : choice.shelfId ?? "auto";
}

export function statusTitle(s: DiscoverStatus, shelves: Shelf[], language: "en" | "ar", w: ShareWords) {
    if (s.held) return w.restricted;
    switch (s.state) {
        case "off":
            return w.switchLabel + " · " + w.off;
        case "not_listed":
            return w.absent;
        case "checking":
            return w.checking;
        case "needs_changes":
            return w.needs;
        case "cant_verify":
            return s.reason?.code === "check_unavailable" ? w.longer : w.cannot;
        case "on_discover": {
            const name = shelves.find(({ id }) => id === (s.shelf.chosen ?? "new"))?.label[language];
            return name ? w.listed + " · " + name : w.listed;
        }
    }
}

export function publishWarning(status: DiscoverStatus | undefined, words: ShareWords) {
    if (!status?.on) return "";
    return status.state === "on_discover" ? words.republish : words.kept;
}

export function writeFailure(error: unknown, removing: boolean, w: ShareWords) {
    if (
        error &&
        typeof error === "object" &&
        "status" in error &&
        error.status === 429 &&
        !("code" in error && error.code === "too_many_requests")
    )
        return w.limited;
    return removing ? w.removal : w.uncertain;
}

// The daily record is authoritative. Opening Share and reading status never earn a date.
export function acknowledged(result: DiscoverResult) {
    const { discover } = result;
    if (!discover.on || (discover.state !== "on_discover" && discover.state !== "checking")) return;
    return { listed: discover.state === "on_discover", date: result.dayEarned ? result.localDate : undefined };
}
