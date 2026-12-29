/**
 * A taught skill's short name inside a sentence: "Folds a paper crane", "to fold a paper crane". Only a name that opens with a
 * known instruction changes form. Any other name is shown as its owner wrote it.
 */
const verbs = new Set(
    (
        "add answer arrange ask bake book brew build calculate check choose clean collect compare cook count create cut " +
        "design draft draw edit email estimate explain file fill find fix fold follow format gather grow knit label list make " +
        "manage map match measure mix model organise organize pack paint plan plant post prepare price print read record " +
        "repair reply report review roast schedule sell send sew sort split summarise summarize tag teach test tidy track " +
        "train translate tune update water weigh write"
    ).split(" ")
);

function opening(name: string) {
    const [first, ...rest] = name.trim().split(" ");
    const verb = first.toLowerCase();
    return verbs.has(verb) && rest.length ? { verb, rest: rest.join(" ") } : null;
}

/** "Fold a paper crane" reads "Folds a paper crane". */
export function doesSkill(name: string): string {
    const found = opening(name);
    if (!found) return name;
    const { verb, rest } = found;
    const does = /(?:s|x|z|ch|sh|o)$/.test(verb)
        ? `${verb}es`
        : /[^aeiou]y$/.test(verb)
        ? `${verb.slice(0, -1)}ies`
        : `${verb}s`;
    return `${does[0].toUpperCase()}${does.slice(1)} ${rest}`;
}

/** "Fold a paper crane" reads "to fold a paper crane". Null for a name that is not an instruction. */
export function toDoSkill(name: string): string | null {
    const found = opening(name);
    return found ? `to ${found.verb} ${found.rest}` : null;
}
