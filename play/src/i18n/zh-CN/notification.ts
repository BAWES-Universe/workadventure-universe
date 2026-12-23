import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const notification: DeepPartial<Translation["notification"]> = {
    visitSeen: "此宇宙的管理者可以看到你的来访：你的名字、虚拟形象和来访时间。",
    visitSeenOk: "知道了",
};

export default notification;
