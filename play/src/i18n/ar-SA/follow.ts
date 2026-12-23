import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const follow: DeepPartial<Translation["follow"]> = {
    interactStatus: {
        following: "يتبع {leader}", // following {leader}
        waitingFollowers: "في انتظار التأكيد...", // Waiting for confirmation...
        followed: {
            one: "{follower} يتبعك", // {follower} is following you
            two: "{firstFollower} و {secondFollower} يتبعانك", // {firstFollower} and {secondFollower} are following you
            many: "{followers} و {lastFollower} يتبعونك", // {followers} and {lastFollower} are following you
        },
    },
    interactMenu: {
        yes: "نعم", // Yes
        no: "لا", // No
    },
    actionName: "تحديد الموقع",
    ask: {
        one: "يطلب من {name} أن يتبعك",
        many: "يطلب من {count} أشخاص أن يتبعوك",
    },
    request: {
        titleOne: "طلبت من {name} أن يتبعك",
        titleMany: "طلبت من {count} أشخاص أن يتبعوك",
        waiting: "في انتظار الرد",
        anyone: "من يوافق يبدأ في تتبعك فورًا",
        cancel: "إلغاء الطلب",
        state: {
            waiting: "في الانتظار…",
            following: "يتبعك",
            declined: "رفض",
        },
    },
    question: {
        title: "{leader} يريدك أن تتبعه",
        desc: "تمشي شخصيتك Woka خلف {leader} حتى تتوقف",
        notNow: "ليس الآن",
        follow: "اتبع",
    },
    stop: "إيقاف",
    notes: {
        saidNo: "رفض {name}",
        noAnswer: "لم يرد {name}",
        nobodySaidYes: "لم يوافق أحد",
        cancelled: "ألغى {leader} طلب المتابعة",
        stoppedLeading: "توقف {leader} عن القيادة",
        timedOut: "انتهت مهلة طلب المتابعة",
    },
    // Being taken somewhere: the bar.
    guide: {
        to: "إلى {place}",
        with: "مع {name}",
        waiting: "{name} ينتظرك",
        keepGoing: "تابع السير",
        arrived: "لقد وصلت",
        left: "غادر {name}",
        walkMeThere: "خذني إلى هناك",
        cannotGetThere: "{name} لا يستطيع الوصول إلى هناك",
        placeGone: "{place} لم يعد هنا",
        close: "إغلاق",
    },
    menu: {
        cancel: "إلغاء طلب المتابعة",
        stopLeading: "إيقاف القيادة",
    },
};
export default follow;
