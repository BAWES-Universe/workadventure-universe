import { botIdFromChatId } from "../../Bots/BotChatStatus";

/**
 * A Brick's skills (approved item 21): what Orbit answers its owner, and the offer that rides on a Brick's message. Nothing in here
 * talks to a server, so every rule can be unit tested.
 */
export const BRICK_SKILL_OFFER_KEY = "universe.brick_skill_offer";

export type SkillSource = "taught" | "link" | "file" | "universe";
export type SkillStatus = "checking" | "checked" | "refused" | "added";

export interface Skill {
    id: string;
    title: string;
    description: string;
    source: SkillSource;
    origin: string | null;
    on: boolean;
    addedAt: string;
    programs: number;
    files: number;
}

export interface UniverseSkill {
    name: string;
    title: { en: string; ar: string };
    about: { en: string; ar: string };
    added: boolean;
}

export interface Skills {
    skills: Skill[];
    universe: UniverseSkill[];
}

export interface SkillDetail extends Omit<Skill, "files"> {
    status: SkillStatus;
    reason: string | null;
    waiting?: "ai" | "usage";
    /** For a draft: the skill of the same name that adding it takes the place of. */
    replaces?: string;
    files: { path: string; text: string }[];
}

export interface SkillOffer {
    botId: string;
    title: string;
    steps: string;
}

/** The refusals Orbit names, each said in the reader's own words. */
export const SKILL_PROBLEMS = [
    "no_skill_md",
    "bad_skill_md",
    "too_many",
    "too_big",
    "bad_path",
    "not_text",
    "goes_online",
    "dangerous",
    "not_found",
    "bad_link",
    "link_busy",
    "bad_file",
    "full",
] as const;
export type SkillProblem = (typeof SKILL_PROBLEMS)[number];

export const problemOf = (error: unknown): SkillProblem | undefined => {
    const code = (error as { code?: unknown } | null)?.code;
    return SKILL_PROBLEMS.find((problem) => problem === code);
};

const record = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const text = (value: unknown, max: number): string => (typeof value === "string" ? value.trim().slice(0, max) : "");
const count = (value: unknown): number =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
const SOURCES: SkillSource[] = ["taught", "link", "file", "universe"];
const STATUSES: SkillStatus[] = ["checking", "checked", "refused", "added"];

function skillOf(value: unknown): Skill | undefined {
    const one = record(value);
    const id = text(one?.id, 64);
    const title = text(one?.title, 80);
    if (!one || !id || !title || !SOURCES.includes(one.source as SkillSource)) return undefined;
    return {
        id,
        title,
        description: text(one.description, 1024),
        source: one.source as SkillSource,
        origin: text(one.origin, 300) || null,
        on: one.on === true,
        addedAt: text(one.addedAt, 40),
        programs: count(one.programs),
        files: count(one.files),
    };
}

const words = (value: unknown) => ({ en: text(record(value)?.en, 200), ar: text(record(value)?.ar, 200) });

/** Orbit's Skills answer; undefined for anything else. */
export function readSkills(value: unknown): Skills | undefined {
    const one = record(value);
    if (!one || !Array.isArray(one.skills)) return undefined;
    const universe = Array.isArray(one.universe) ? one.universe : [];
    return {
        skills: one.skills.map(skillOf).filter((skill): skill is Skill => !!skill),
        universe: universe.flatMap((value) => {
            const choice = record(value);
            const name = text(choice?.name, 64);
            const title = words(choice?.title);
            return choice && name && title.en
                ? [{ name, title, about: words(choice.about), added: choice.added === true }]
                : [];
        }),
    };
}

/** One skill or draft with its files. */
export function readSkillDetail(value: unknown): SkillDetail | undefined {
    const one = record(value);
    if (!one || !STATUSES.includes(one.status as SkillStatus) || !Array.isArray(one.files)) return undefined;
    const skill = skillOf({ ...one, files: one.files.length });
    if (!skill) return undefined;
    return {
        ...skill,
        status: one.status as SkillStatus,
        reason: text(one.reason, 300) || null,
        ...(one.waiting === "ai" || one.waiting === "usage" ? { waiting: one.waiting } : {}),
        ...(text(record(one.replaces)?.title, 80) ? { replaces: text(record(one.replaces)?.title, 80) } : {}),
        files: one.files.flatMap((value) => {
            const file = record(value);
            const path = text(file?.path, 300);
            return path && typeof file?.text === "string" ? [{ path, text: file.text }] : [];
        }),
    };
}

/** The skill a Brick offers to keep, from its own message only. */
export function readSkillOffer(
    sender: string | null | undefined,
    content: Record<string, unknown>
): SkillOffer | undefined {
    const from = botIdFromChatId(sender);
    if (from === undefined || content.msgtype !== "m.text") return undefined;
    const value = record(content[BRICK_SKILL_OFFER_KEY]);
    const botId = text(value?.botId, 64);
    const title = text(value?.title, 80);
    const steps = text(value?.steps, 4000);
    return botId === from && title && steps ? { botId, title, steps } : undefined;
}

export type SkillLook = "receipt" | "pdf" | "slides" | "posts" | "other";

/** Which small picture stands for a skill, from its own words. */
export function skillLook(title: string): SkillLook {
    const words = title.toLowerCase();
    if (/invoice|receipt|bill|فاتور|إيصال/.test(words)) return "receipt";
    if (/\bpdf\b/.test(words)) return "pdf";
    if (/slide|deck|presentation|عرض تقديمي|شرائح/.test(words)) return "slides";
    if (/\bpost|social|instagram|منشور/.test(words)) return "posts";
    return "other";
}
