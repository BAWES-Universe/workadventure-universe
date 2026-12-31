import type { TranslationFunctions } from "../../../../i18n/i18n-types";
import type { SkillProblem } from "./BrickSkill";

/** Why a skill was not looked at, added or saved, in the reader's words. */
export function problemWords(LL: TranslationFunctions, problem: SkillProblem | "failed"): string {
    const text = LL.chat.brick.skills.problem;
    switch (problem) {
        case "no_skill_md":
            return text.noSkillMd();
        case "bad_skill_md":
            return text.badSkillMd();
        case "too_many":
            return text.tooMany();
        case "too_big":
            return text.tooBig();
        case "bad_path":
            return text.badPath();
        case "not_text":
            return text.notText();
        case "goes_online":
            return text.goesOnline();
        case "dangerous":
            return text.dangerous();
        case "not_found":
            return text.notFound();
        case "bad_link":
            return text.badLink();
        case "link_busy":
            return text.linkBusy();
        case "bad_file":
            return text.badFile();
        case "full":
            return text.full();
        default:
            return LL.chat.brick.skills.failed();
    }
}
