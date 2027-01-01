import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const notification: DeepPartial<Translation["notification"]> = {
    discussion: "{name} يريد مناقشتك", // {name} wants to discuss with you
    message: "{name} يرسل رسالة", // {name} sends a message
    chatRoom: "في المنتدى", // in the forum
    askToMuteMicrophone: "يرجى كتم الميكروفون 🙏", // please mute your microphone
    askToMuteCamera: "يرجى كتم الكاميرا 🙏", // please mute your camera
    microphoneMuted: "تم كتم ميكروفونك بواسطة مشرف",
    cameraMuted: "تم كتم كاميرتك بواسطة مشرف",
    announcement: "إعلان",
    open: "فتح",
    push: {
        settings: {
            thisDevice: "هذا الجهاز",
            notifyMeAbout: "أخبرني عن",
            whoAndHow: "من يمكنه مراسلتي وكيف",
            yourDevices: "أجهزتك",
            deviceSwitch: "الإشعارات",
            deviceHint: "تصلك الإشعارات حتى عندما يكون يونيفرس مغلقًا",
            deviceHintOpenOnly: "عندما يكون يونيفرس مفتوحًا في هذا المتصفح",
            directMessages: "الرسائل المباشرة",
            directMessagesHint: "رسائل الأشخاص وردود بريك عليك",
            friendRequests: "طلبات الصداقة",
            friendRequestsHint: "وعندما يقبل أحدهم طلبك",
            memberships: "العضويات",
            membershipsHint: "عندما تحصل على عضوية أو دور جديد",
            friendInRoom: "صديق يدخل غرفتك",
            friendInRoomHint: "الغرف التي تملكها · مرة يوميًا لكل صديق",
            friendLive: "صديق يبدأ بثًا مباشرًا",
            longJobs: "المهام الطويلة",
            longJobsHint: "عندما يحتاج بريك إلى مساعدتك وعند انتهاء المهمة",
            dmFrom: "الرسائل المباشرة من",
            dmFromFriendsMembers: "الأصدقاء والأعضاء",
            dmFromFriendsMembersHint: "أصدقاؤك وأعضاء عوالمك",
            dmFromFriends: "الأصدقاء فقط",
            dmFromAnyone: "أي شخص",
            dmFromAnyoneHint: "باستثناء من حظرتهم",
            previews: "عرض نص الرسالة",
            previewsHint: "عند إيقافه تظهر عبارة «رسالة جديدة من سارة»",
            quietHours: "ساعات الهدوء",
            quietHoursOff: "متوقفة",
            thisDeviceRow: "هذا الجهاز",
            lastNotified: "آخر إشعار {when}",
            noNotificationYet: "لم يصلك أي إشعار بعد",
            deviceOff: "الإشعارات متوقفة",
            remove: "إزالة",
            removeDevice: "إزالة {device}",
            loadFailed: "تعذّر تحميل إعدادات الإشعارات. حاول لاحقًا.",
            saveFailed: "تعذّر حفظ التغيير. حاول مجددًا.",
        },
    },
    help: {
        title: "تم رفض الوصول إلى الإشعارات", // access to notifications denied
        permissionDenied: "تم الرفض", // access denied
        content:
            "لا تفوت أي مناقشة. قم بتمكين الإشعارات لتكون على علم عندما يريد شخص ما التحدث معك، حتى لو لم تكن في علامة تبويب Universe.", // don't miss any discussion. Enable notifications to be informed when someone wants to talk to you, even if you are not in the Universe tab.
        firefoxContent: 'يرجى النقر على مربع "تذكر هذا القرار" إذا كنت لا تريد أن يستمر Firefox في طلب الإذن.', // please click on the "Remember this decision" box if you don't want Firefox to keep asking for permission.
        refresh: "تحديث", // refresh
        continue: "المتابعة بدون إشعار", // continue without notification
        screen: {
            firefox: "/resources/help-setting-notification-permission/en-US-chrome.png", // firefox
            chrome: "/resources/help-setting-notification-permission/en-US-chrome.png", // chrome
        },
    },
    addNewTag: "إضافة علامة جديدة: '{tag}'", // add new tag: '{tag}'
    screenSharingError: "تعذر بدء مشاركة الشاشة",
};

export default notification;
