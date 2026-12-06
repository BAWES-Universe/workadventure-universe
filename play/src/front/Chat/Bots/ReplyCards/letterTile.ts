/** The first user-perceived character of a name, in capitals where the script has them: "Lumo" is L, "مصباح" is م, "👍 Lamp" is 👍. A name with none gives "·". */
export function letterOf(name: string | undefined): string {
    const trimmed = (name ?? "").trim();
    if (trimmed === "") return "·";
    // Intl.Segmenter is in every browser the game runs in; the project's typings for the language level do not list it yet
    const Segmenter = (
        Intl as unknown as {
            Segmenter: new (locale: undefined, options: { granularity: "grapheme" }) => {
                segment: (text: string) => Iterable<{ segment: string }>;
            };
        }
    ).Segmenter;
    const first = [...new Segmenter(undefined, { granularity: "grapheme" }).segment(trimmed)][0]?.segment ?? "";
    return first === "" ? "·" : first.toLocaleUpperCase();
}

/** One of a few calm colours for a tile, always the same for the same name, so a list keeps its look when it is drawn again. */
const TILE_COLOURS = ["#8a6a4a", "#5d6f86", "#4d7a6a", "#7a5a86", "#86605a", "#4f6a8a"];

export function tileColour(name: string | undefined): string {
    let hash = 0;
    for (const unit of name ?? "") hash = (hash * 31 + unit.charCodeAt(0)) | 0;
    return TILE_COLOURS[Math.abs(hash) % TILE_COLOURS.length];
}
