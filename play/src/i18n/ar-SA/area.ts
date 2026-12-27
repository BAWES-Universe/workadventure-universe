import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const area: DeepPartial<Translation["area"]> = {
    noAccess: "عذرًا، ليس لديك إذن للوصول إلى هذه المنطقة.", // Sorry, you do not have permission to access this area.
    full: "{name} ممتلئة الآن",
    fullUnnamed: "هذه الغرفة ممتلئة الآن",
    fullLabel: "ممتلئة · {count}/{max}",
    locked: "{name} مقفلة الآن",
    lockedUnnamed: "هذه الغرفة مقفلة الآن",
    lockedLabel: "مقفلة",
    unlockHint: "اضغط [SPACE] لفتح قفل {name}",
    unlockHintUnnamed: "اضغط [SPACE] لفتح قفل هذه الغرفة",
    youLocked: "أقفلت {name}",
    youLockedUnnamed: "أقفلت هذه الغرفة",
    lockRoom: "قفل الغرفة",
    unlockRoom: "فتح قفل الغرفة",
    speakersSeeYourCamera: "يستطيع المتحدثون رؤية كاميرتك",
    personalArea: {
        claimDescription: "هذه منطقة شخصية. هل ترغب في تولي الملكية؟", // This is a personal area. Do you want to claim it?
        yourName: "اسمك",
        buttons: {
            yes: "نعم", // Yes
            no: "لا", // No
        },
        personalSpaceWithNames: "المساحة الشخصية لـ {name}",
        alreadyHavePersonalArea: "لديك بالفعل منطقة شخصية. سيتم حذفها إذا طالبت بهذه المنطقة.",
    },
};

export default area;
