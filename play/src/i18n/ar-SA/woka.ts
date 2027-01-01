import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const woka: DeepPartial<Translation["woka"]> = {
    customWoka: {
        title: "قم بتحرير صورتك الرمزية",
        navigation: {
            finish: "تم", // "Finish"
            backToDefaultWoka: "العودة إلى الصورة الرمزية الافتراضية",
        },
        randomize: "عشوائي", // "Randomize"
        eyebrow: "صمّم صورتك الرمزية",
        heading: "اجعلها على ذوقك",
        presets: "صور رمزية جاهزة",
        presetsShort: "جاهزة",
        part: "الجزء {current} من {total}",
        nextPart: "الجزء التالي",
        swipeHint: "مرّر للجزء التالي",
        parts: {
            body: "الجسم",
            eyes: "العينان",
            hair: "الشعر",
            clothes: "الملابس",
            hat: "القبعة",
            accessory: "الإكسسوارات",
        },
    },
    selectWoka: {
        title: "اختر صورتك الرمزية",
        continue: "متابعة", // "Continue"
        customize: "قم بتحرير صورتك الرمزية",
        randomize: "اختر عشوائيًا", // "Select Randomly"
        eyebrow: "خصص صورتك الرمزية",
        heading: "اختر صورتك الرمزية",
        rotate: "تدوير",
        shortRandomize: "عشوائي",
        build: "تصميم",
        browse: "للتصفح",
        save: "للحفظ",
        loadError: "تعذّر تحميل الصور الرمزية.",
        retry: "إعادة المحاولة",
        close: "العودة إلى غرفتك",
        more: "المزيد",
        saveError: "تعذّر حفظ صورتك الرمزية. حاول مرة أخرى.",
        saveFailed: "لم تُحفظ صورتك الرمزية، لذا ما زلت تستخدم صورتك الحالية. تحقّق من اتصالك واضغط «متابعة» مرة أخرى.",
        saveNotAllowed: "هذه الصورة الرمزية غير متاحة هنا. اختر غيرها.",
        recentLabel: "استخدمتها مؤخرًا، ومسموحة هنا",
        now: "الآن",
        swipeHint: "مرّر للمجموعة التالية",
    },
    refused: {
        wokaTitle: "لا يمكنك استخدام صورتك الرمزية هنا",
        yourWoka: "صورتك الرمزية",
        yourLastWoka: "صورتك الرمزية الأخيرة",
        saveFailed: "لم تُحفظ صورتك الرمزية، لذا ما زلت تستخدم صورتك الحالية. تحقّق من اتصالك واضغط مرة أخرى.",
        saveNotAllowed: "هذه الصورة الرمزية غير متاحة هنا. اختر غيرها.",
        companionTitle: "لا يمكن لرفيقك الدخول إلى هنا",
        text: "اختر ما ترتديه. يبقى معك في كل مكان حتى تغيّره.",
        wearThis: "ارتدِ هذا",
        chooseAnother: "اختر غيره",
        goWithoutOne: "تابع بدونه",
        yourCompanion: "رفيقك",
        onlyIn: "فقط في {place}",
        notAvailableHere: "غير متاح هنا",
        noLongerAvailable: "لم يعد متاحًا",
        notAvailableToYou: "غير متاح لك هنا",
        lastWorn: "آخر ما ارتديته، ومسموح هنا",
        availableHere: "متاح هنا",
        companionSaveFailed: "لم يُحفظ رفيقك، لذا ما زال معك الرفيق الحالي. تحقق من اتصالك واضغط مرة أخرى.",
        companionSaveNotAllowed: "هذا الرفيق غير متاح هنا. اختر غيره.",
    },
    menu: {
        businessCard: "بطاقة العمل", // "Business Card"
    },
};

export default woka;
