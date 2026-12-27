import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const companion: DeepPartial<Translation["companion"]> = {
    select: {
        title: "اختر رفيقًا", // Choose a companion
        any: "لا رفيق", // No companion
        continue: "استمر", // Continue
        eyebrow: "إضافة رفيق",
        heading: "من يرافقك؟",
        none: "بلا رفيق",
        continueWith: "المتابعة مع {name}",
        follows: "يتبعك أينما مشيت",
        noneHint: "أنت وحدك، بلا رفيق",
        browse: "للتصفح",
        continueHint: "للمتابعة",
        close: "العودة إلى غرفتك",
        saveFailed: "لم يُحفظ رفيقك، لذا ما زال معك الرفيق الحالي. تحقق من اتصالك واضغط «متابعة» مرة أخرى.",
        saveNotAllowed: "هذا الرفيق غير متاح هنا. اختر غيره.",
    },
};
export default companion;
