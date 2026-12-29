export type Invitation = {
    id: string;
    kind: "invitation";
    question: string;
    person: string;
    learner: string;
    title: string;
    taughtAt: string;
};
export type Lesson =
    | { id: string; kind: "offer"; question: string }
    | { id: string; kind: "waiting" | "nobody" }
    | Invitation
    | {
          id: string;
          kind: "learned";
          teacher: string;
          teacherId: string;
          person: string;
          title: string;
          steps: string;
          helpId: string;
          thanked: boolean;
      }
    | {
          id: string;
          kind: "credited";
          person: string;
          learner: string;
          title: string;
          brickThanks: number;
          personThanks: number;
      };

export type Preview = { steps: string; review: string | null; marked: string[]; cautions?: string[] };

function isLesson(item: unknown): item is Lesson {
    if (!item || typeof item !== "object") return false;
    const row = item as Record<string, unknown>;
    const strings = (...keys: string[]) => keys.every((k) => typeof row[k] === "string" && !!String(row[k]).trim());
    if (!strings("id")) return false;
    switch (row.kind) {
        case "waiting":
        case "nobody":
            return true;
        case "offer":
            return strings("question");
        case "invitation":
            return (
                strings("person", "learner", "title", "question", "taughtAt") &&
                Number.isFinite(Date.parse(String(row.taughtAt)))
            );
        case "learned":
            return (
                strings("person", "teacher", "teacherId", "title", "steps", "helpId") &&
                typeof row.thanked === "boolean"
            );
        case "credited":
            return (
                strings("person", "learner", "title") &&
                Number.isSafeInteger(row.brickThanks) &&
                Number.isSafeInteger(row.personThanks)
            );
        default:
            return false;
    }
}

export function lessons(answer: unknown): Lesson[] {
    const rows = (answer as { cards?: unknown } | null)?.cards;
    if (!Array.isArray(rows)) throw new Error("No inbox");
    return rows.filter(isLesson);
}

function wordList(value: unknown, steps: string): value is string[] {
    return (
        Array.isArray(value) && value.every((word) => typeof word === "string" && !!word.trim() && steps.includes(word))
    );
}

export function previewOf(answer: unknown): Preview {
    const value = answer as Partial<Preview> | null;
    if (
        typeof value?.steps !== "string" ||
        !value.steps.trim() ||
        !wordList(value.marked, value.steps) ||
        (value.cautions !== undefined && !wordList(value.cautions, value.steps)) ||
        !(value.marked.length ? value.review === null : typeof value.review === "string" && !!value.review.trim())
    )
        throw new Error("No review");
    return { steps: value.steps, marked: value.marked, review: value.review ?? null, cautions: value.cautions ?? [] };
}

/** Always send the untouched response, never the textarea, formatted HTML or a normalized copy. */
export function teachingTap(card: Invitation, review: Preview | null, acknowledged = false) {
    if (!review?.review || review.marked.length) throw new Error("No review");
    const needsCheck = !!review.cautions?.length;
    if (needsCheck && !acknowledged) throw new Error("Review the marked words");
    return {
        action: "teach",
        id: card.id,
        steps: review.steps,
        review: review.review,
        ...(needsCheck ? { acknowledged: true } : {}),
    };
}

/** Server catalogue names. Show the exact public credit line in the viewer's language
 * even when the person who taught the skill was using a different language. */
const creditWords = [
    ["Price a menu", "تسعير قائمة الطعام", "price a menu", "تسعير قائمة الطعام"],
    ["Check supplier invoices", "فحص فواتير الموردين", "check invoices", "فحص الفواتير"],
    ["Draw a shop sign", "رسم لافتة متجر", "draw a shop sign", "رسم لافتة متجر"],
    ["Plan an event", "تخطيط فعالية", "plan an event", "تخطيط فعالية"],
    ["Check stock", "جرد المخزون", "check stock", "جرد المخزون"],
];
const generic = ["A new skill", "مهارة جديدة", "a new skill", "مهارة جديدة"];

export function topicWords(title: string, ar: boolean, line = false): string {
    const item = creditWords.find((row) => row[0] === title || row[1] === title);
    // The credit preview and receipt use only these public labels, never lesson text.
    return (item ?? generic)[(ar ? 1 : 0) + (line ? 2 : 0)];
}

export function customActivity(title: string): boolean {
    return !creditWords.some((row) => row[0] === title || row[1] === title);
}

export function teacherTitle(title: string, ar: boolean): string {
    return generic.includes(title) || !customActivity(title) ? topicWords(title, ar) : title;
}

export function creditAction(title: string, ar: boolean): string {
    const label = topicWords(title, ar, true);
    return ar || label === generic[2] ? label : `to ${label}`;
}
