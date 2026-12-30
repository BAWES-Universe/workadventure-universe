import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const woka: DeepPartial<Translation["woka"]> = {
    customWoka: {
        title: "قم بتحرير صورتك الرمزية", // "Edit your WOKA"
        navigation: {
            finish: "تم", // "Finish"
            backToDefaultWoka: "العودة إلى الصورة الرمزية الافتراضية", // "Back to default WOKA"
        },
        randomize: "عشوائي", // "Randomize"
    },
    selectWoka: {
        title: "اختر صورتك الرمزية", // "Select your WOKA"
        continue: "متابعة", // "Continue"
        customize: "قم بتحرير صورتك الرمزية", // "Customize your WOKA"
        randomize: "اختر عشوائيًا", // "Select Randomly"
    },
    menu: {
        businessCard: "بطاقة العمل", // "Business Card"
    },
};

export default woka;
