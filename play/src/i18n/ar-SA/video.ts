import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const video: DeepPartial<Translation["video"]> = {
    connection_issue: "مشكلة في الاتصال!", // Connection issue!
    no_video_stream_received: "لم يتم استقبال تدفق الفيديو.", // No video stream received.
    user_is_muted: "{name} صامت.",
    reduce: "تقليل",
    toggle_fullscreen: "تبديل ملء الشاشة",
    exit_fullscreen: "الخروج من ملء الشاشة",
    click_to_unmute: "انقر لإلغاء الكتم",
    click_and_drag_to_resize: "انقر واسحب لتغيير الحجم",
    showEveryone: "عرض الجميع ({count} آخرون)",
    more: "آخرون",
    botMood: "في مزاج جيد",
    botMoods: {
        happy: "سعيد",
        content: "راضٍ",
        cheeky: "مشاكس",
        puzzled: "حائر",
        worried: "قلق",
        unimpressed: "غير منبهر",
        annoyed: "منزعج",
        waving: "يلوّح",
    },
    botWorking: "يعمل: {work}",
    botWork: {
        read: "يقرأ",
        search: "يبحث",
        write: "يكتب",
    },
};

export default video;
