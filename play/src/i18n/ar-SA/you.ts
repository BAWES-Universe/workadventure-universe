import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const you: DeepPartial<Translation["you"]> = {
    retry: "إعادة المحاولة",
    notShown: "تم الحفظ، لكن من هنا لا يرونه بعد. حاول مرة أخرى.",
    nameFailed: "لم يُحفظ اسمك، وما زال اسمك كما كان. تحقّق من اتصالك ثم حاول مرة أخرى.",
    companionsDidNotLoad: "تعذّر تحميل الرفقاء.",
};

export default you;
