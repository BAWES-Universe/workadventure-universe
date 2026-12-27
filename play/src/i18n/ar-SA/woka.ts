import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const woka: DeepPartial<Translation["woka"]> = {
    customWoka: {
        title: "قم بتحرير WOKA الخاص بك", // "Edit your WOKA"
        navigation: {
            finish: "تم", // "Finish"
            backToDefaultWoka: "العودة إلى WOKA الافتراضي", // "Back to default WOKA"
        },
        randomize: "عشوائي", // "Randomize"
        heading: "اجعلها على ذوقك",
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
    summon: {
        cannotSeeYou: "{name} لا يستطيع رؤيتك. ادخل غرفته وحاول مرة أخرى.",
        notHere: "{name} ليس هنا الآن.",
        busy: "{name} مع شخص آخر. حاول مرة أخرى قريبًا.",
        withYou: "{name} معك بالفعل.",
        signIn: "سجّل الدخول مرة أخرى لاستدعاء {name}.",
        failed: "تعذر الوصول إلى {name}. حاول مرة أخرى.",
    },
    selectWoka: {
        title: "اختر WOKA الخاص بك", // "Select your WOKA"
        continue: "متابعة", // "Continue"
        customize: "قم بتحرير WOKA الخاص بك", // "Customize your WOKA"
        randomize: "اختر عشوائيًا", // "Select Randomly"
        eyebrow: "خصص صورتك الرمزية",
        rotate: "تدوير",
        shortRandomize: "عشوائي",
        build: "تصميم",
        browse: "للتصفح",
        save: "للحفظ",
        retry: "إعادة المحاولة",
        close: "العودة إلى غرفتك",
        more: "المزيد",
        recentLabel: "استخدمتها مؤخرًا، ومسموحة هنا",
        now: "الآن",
        swipeHint: "مرّر للمجموعة التالية",
    },
    refused: {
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
