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
    notificationSentToMuteMicrophone: "أُرسل إشعار إلى {name} لكتم الميكروفون",
    notificationSentToMuteCamera: "أُرسل إشعار إلى {name} لإيقاف الكاميرا",
    announcement: "إعلان",
    open: "فتح",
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
    urlCopiedToClipboard: "نُسخ الرابط إلى الحافظة",
    push: {
        device: {
            phone: "الهاتف",
            tablet: "الجهاز اللوحي",
            computer: "الحاسوب",
        },
        close: "إغلاق",
        notNow: "ليس الآن",
        turnOn: "تشغيل",
        done: "تم",
        gotIt: "حسنًا",
        previewLabel: "معاينة",
        previewApp: "Universe · الآن",
        whileClosed: "حتى وهو مغلق",
        whileOpen: "ما دام مفتوحًا",
        busy: {
            title: "هل تريد إشعارًا عندما يريدك أحد؟",
            body: "أنت مشغول، لذا يبقى Universe صامتًا. ويمكنه مع ذلك إشعار هذا الجهاز ({device}) عندما يراسلك أحد، {when}.",
            previewName: "سارة",
            previewLine: "هل أنت متفرغ لدقيقة؟",
            on: "ستصلك إشعارات عندما يراسلك أحد.",
        },
        friendRequest: {
            title: "هل تريد إشعارًا عندما يقبل {name}؟",
            body: "يمكن لـ Universe أن يرسل إشعارًا إلى هذا الجهاز ({device})، {when}.",
            previewLine: "قبل طلب صداقتك",
            on: "سيصلك إشعار عندما يقبل {name}.",
        },
        reply: {
            title: "هل تريد إشعارًا عندما يرد {name}؟",
            body: "{name} ليس في Universe الآن. يمكن لـ Universe إشعار هذا الجهاز ({device}) عندما يجيب {name}، {when}.",
            botBody: "يمكن لـ Universe إشعار هذا الجهاز ({device}) عندما يجيب {name}، {when}.",
            previewLine: "هل ستحضر الاجتماع اليومي؟",
            botPreviewLine: "إليك الملخص الذي طلبته",
            on: "سيصلك إشعار عندما يرد {name}.",
        },
        asking: "يطلب متصفحك الإذن الآن. اختر «سماح».",
        on: {
            title: "الإشعارات مفعّلة على هذا الجهاز ({device})",
            settings: "غيّر ما يصلك من الإعدادات ثم الإشعارات.",
        },
        failed: {
            title: "تعذر تشغيل الإشعارات",
            body: "تعذر على Universe الوصول إلى هذا الجهاز ({device}) الآن. حاول مرة أخرى من الإعدادات ثم الإشعارات.",
        },
        blocked: {
            title: "الإشعارات محظورة في هذا المتصفح",
            body: "يتذكر {browser} أنك اخترت «حظر» لـ Universe، لذا لا يستطيع التراجع عن ذلك إلا {browser}:",
            bodyAnyBrowser: "يتذكر متصفحك أنك اخترت «حظر» لـ Universe، لذا لا يستطيع التراجع عن ذلك غيره:",
            app: "الإشعارات متوقفة لـ Universe في إعداداتك. لتشغيلها:",
            steps: {
                android: {
                    step1: "اضغط الأيقونة المجاورة للعنوان",
                    step2: "اضغط «الأذونات» ثم «الإشعارات»",
                    step3: "اختر «سماح» ثم ارجع",
                },
                desktop: {
                    step1: "انقر الأيقونة المجاورة للعنوان",
                    step2: "شغّل «الإشعارات»",
                    step3: "أعد تحميل Universe",
                },
                firefox: {
                    step1: "انقر الأيقونة المجاورة للعنوان",
                    step2: "بجانب «الإشعارات»، أزل «محظور»",
                    step3: "أعد تحميل Universe",
                },
                safari: {
                    step1: "افتح Safari، ثم «الإعدادات»، ثم «مواقع الويب»",
                    step2: "اختر «الإشعارات» وابحث عن Universe",
                    step3: "اضبطه على «سماح»، ثم أعد تحميل Universe",
                },
                iphoneApp: {
                    step1: "افتح تطبيق «الإعدادات»، ثم «الإشعارات»",
                    step2: "اختر Universe",
                    step3: "شغّل «السماح بالإشعارات»",
                },
            },
        },
        iphone: {
            title: "احصل على الإشعارات على هذا الجهاز ({device})",
            body: "لا يرسل جهازك ({device}) الإشعارات إلا إلى Universe المضاف إلى الشاشة الرئيسية، لا إلى علامة تبويب في المتصفح.",
            addToHomeScreen: "إضافة إلى الشاشة الرئيسية",
        },
        menu: {
            on: "تشغيل",
            off: "متوقف",
            blocked: "محظور",
        },
        settings: {
            thisDevice: "هذا الجهاز",
            notifyMeAbout: "أشعرني بشأن",
            whoAndHow: "من وكيف",
            yourDevices: "أجهزتك",
            deviceSwitch: "الإشعارات",
            deviceHint: "تصل الإشعارات الفورية حتى عندما يكون Universe مغلقًا",
            deviceHintOpenOnly: "ما دام Universe مفتوحًا في هذا المتصفح",
            unsupported: "لا يستطيع هذا المتصفح إظهار الإشعارات.",
            blockedTitle: "محظورة في {browser}",
            blockedAppTitle: "محظورة لـ Universe",
            blockedBody: "لا يستطيع Universe إرسال الإشعارات هنا حتى تسمح بها:",
            failed: "تعذر تشغيل الإشعارات هنا. حاول مرة أخرى بعد قليل.",
            directMessages: "الرسائل المباشرة",
            directMessagesHint: "من الأشخاص، وردود Bricks عليك",
            friendRequests: "طلبات الصداقة",
            friendRequestsHint: "وعندما يقبل أحدهم طلبك",
            memberships: "العضويات",
            membershipsHint: "تحصل على عضوية أو دور جديد",
            friendInRoom: "صديق في غرفتك",
            friendInRoomHint: "الغرف التي تملكها · مرة يوميًا لكل صديق",
            friendLive: "صديق يبدأ بثًا مباشرًا",
            dmFrom: "الرسائل المباشرة من",
            dmFromFriendsMembers: "الأصدقاء والأعضاء",
            dmFromFriendsMembersHint: "الأصدقاء، وأعضاء أكوانك",
            dmFromFriends: "الأصدقاء فقط",
            dmFromAnyone: "أي شخص",
            dmFromAnyoneHint: "عدا من حظرتهم",
            previews: "إظهار نص الرسالة",
            previewsHint: "عند الإيقاف: «رسالة جديدة من سارة»",
            quietHours: "ساعات الهدوء",
            quietHoursOff: "متوقفة",
            thisDeviceRow: "هذا الجهاز",
            lastNotified: "آخر إشعار {when}",
            noNotificationYet: "لا إشعارات بعد",
            deviceOff: "متوقف",
            remove: "إزالة",
            removeDevice: "إزالة {device}",
            loadFailed: "تعذر تحميل إعدادات الإشعارات. حاول مرة أخرى لاحقًا.",
            saveFailed: "تعذر حفظ ذلك التغيير. حاول مرة أخرى.",
        },
    },
};

export default notification;
