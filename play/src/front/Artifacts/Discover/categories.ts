/* eslint-disable import/no-unresolved -- tabler icons are resolved by the build. */
// Categories are Discover's shelves; a creation has one, an optional second, and up to five tags (Khalid, 31 Dec 2026).
import type { DiscoverCard, DiscoverStatus, Shelf, Tag } from "./api";
import Art from "~icons/tabler/palette";
import Business from "~icons/tabler/briefcase";
import Data from "~icons/tabler/chart-bar";
import Developer from "~icons/tabler/code";
import Entertainment from "~icons/tabler/masks-theater";
import Events from "~icons/tabler/confetti";
import Food from "~icons/tabler/tools-kitchen-2";
import Games from "~icons/tabler/device-gamepad-2";
import Health from "~icons/tabler/heartbeat";
import Learning from "~icons/tabler/school";
import Money from "~icons/tabler/wallet";
import Music from "~icons/tabler/music";
import Other from "~icons/tabler/category";
import Photo from "~icons/tabler/camera";
import Productivity from "~icons/tabler/checklist";
import Science from "~icons/tabler/flask";
import Stories from "~icons/tabler/book-2";
import Tools from "~icons/tabler/tool";
import Travel from "~icons/tabler/plane";
import Websites from "~icons/tabler/browser";

const icons: Record<string, typeof Other> = {
    games: Games,
    learning: Learning,
    productivity: Productivity,
    tools: Tools,
    business: Business,
    money: Money,
    data: Data,
    developer: Developer,
    "art-design": Art,
    "music-audio": Music,
    "photo-video": Photo,
    "stories-writing": Stories,
    websites: Websites,
    health: Health,
    food: Food,
    travel: Travel,
    events: Events,
    science: Science,
    entertainment: Entertainment,
    other: Other,
};
export const categoryIcon = (slug: string) => icons[slug] ?? Other;

/** An older Orbit says nothing about what is in use: Discover then looks as it did before categories. */
export const hasCategories = (shelves: Shelf[]) => shelves.some((shelf) => shelf.used !== undefined);
/** Every category, in Orbit's order. "New" is the front page, not a category. */
export const categoriesOf = (shelves: Shelf[]) => shelves.filter((shelf) => shelf.id !== "new");
export const usedCategories = (shelves: Shelf[]) => categoriesOf(shelves).filter((shelf) => shelf.used);

/** The chips under the search box: "New" (All), the chosen category, then the others with something in them. */
export function chipsOf(shelves: Shelf[], chosen: string): Shelf[] {
    if (!hasCategories(shelves)) return shelves;
    const categories = categoriesOf(shelves);
    return [
        ...shelves.filter((shelf) => shelf.id === "new"),
        ...categories.filter((shelf) => shelf.id === chosen),
        ...categories.filter((shelf) => shelf.used && shelf.id !== chosen),
    ];
}

/** Tags by slug, in the order given; one this game was not told the words for is left out. */
export const tagsOf = (slugs: string[], tags: Tag[]) =>
    slugs.flatMap((slug) => tags.find((tag) => tag.slug === slug) ?? []);

/** A published creation's categories and tags, for "Find more like this". */
export function likeOf(card: DiscoverCard, shelves: Shelf[], tags: Tag[]) {
    if (!hasCategories(shelves)) return { categories: [], tags: [] };
    const categories = categoriesOf(shelves);
    return {
        categories: [card.shelfId, card.secondShelfId].flatMap(
            (id, index, ids) => (ids.indexOf(id) === index && categories.find((shelf) => shelf.id === id)) || []
        ),
        tags: tagsOf(card.tags ?? [], tags),
    };
}

/** What the maker's side shows as chosen: their own pick, else the one picked for them. */
export function placeOf(status: DiscoverStatus) {
    const pick = (choice: { state: "unanswered" | "shelf" | "none"; shelfId: string | null }, picked: string | null) =>
        choice.state === "shelf" ? choice.shelfId : choice.state === "none" ? null : picked;
    const main = pick(status.shelf.lock ?? status.shelf.maker, status.shelf.auto ?? status.shelf.chosen);
    const second = status.second ? pick(status.second.maker, status.second.auto ?? status.second.chosen) : null;
    // A second category only ever shows beside a main one
    return { main, second: !main || second === main ? null : second, tags: status.tags?.chosen ?? [] };
}

/** Whether any of the three is still the check's pick. */
export const pickedForYou = (status: DiscoverStatus) =>
    !status.shelf.lock &&
    (status.shelf.maker.state === "unanswered" ||
        status.second?.maker.state === "unanswered" ||
        status.tags?.source !== "maker");
