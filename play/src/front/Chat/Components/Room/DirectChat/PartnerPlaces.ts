import { readable, type Readable } from "svelte/store";
import { profileMemory } from "../../../Stores/ProfileMemory";

/** A world you and the person are both members of. */
export interface SharedWorld {
    id: string;
    name: string;
    universe: string;
}

export interface PartnerPlacesData {
    /** Universes they own, and worlds they are a member of, as far as you may see them. */
    universes: number;
    worlds: number;
    shared: SharedWorld[];
}

const countOf = (value: unknown): number =>
    typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0;

/** Orbit's answer as places; undefined when it isn't one. */
export function parsePlaces(answer: unknown): PartnerPlacesData | undefined {
    if (typeof answer !== "object" || answer === null) return undefined;
    const data = answer as { universes?: unknown; worlds?: unknown; shared?: unknown };
    if (!Array.isArray(data.shared)) return undefined;
    const shared = data.shared.flatMap((world: { id?: unknown; name?: unknown; universe?: unknown }): SharedWorld[] =>
        typeof world?.id === "string" && typeof world.name === "string"
            ? [
                  {
                      id: world.id,
                      name: world.name,
                      universe: typeof world.universe === "string" ? world.universe : "",
                  },
              ]
            : []
    );
    return { universes: countOf(data.universes), worlds: countOf(data.worlds), shared };
}

/** Two letters for a world's tile: the first of its first two words, or its first two. */
export function worldInitials(name: string): string {
    const words = name.trim().split(/\s+/).filter(Boolean);
    const letters = words.length > 1 ? [words[0], words[1]].map((word) => [...word][0]) : [...(words[0] ?? "")];
    return letters.slice(0, 2).join("").toLocaleUpperCase();
}

const lastPlaces = profileMemory<PartnerPlacesData>();

/**
 * A person's places for their profile, asked of Orbit each time it opens. What was seen last shows at once and stays
 * when Orbit doesn't answer.
 */
export function partnerPlaces(
    uuid: string | undefined,
    ask: (uuid: string) => Promise<unknown>
): Readable<PartnerPlacesData | undefined> {
    if (!uuid) return readable(undefined);
    return readable<PartnerPlacesData | undefined>(lastPlaces.get(uuid), (set) => {
        let open = true;
        ask(uuid)
            .then((answer) => {
                const places = parsePlaces(answer);
                if (!places) return;
                lastPlaces.set(uuid, places);
                if (open) set(places);
            })
            .catch((error) => console.error("Failed to read their places", error));
        return () => {
            open = false;
        };
    });
}
