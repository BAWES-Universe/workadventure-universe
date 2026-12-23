import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const notification: DeepPartial<Translation["notification"]> = {
    visitSeen: "此宇宙允许的人可以看到你的来访：你的名字、虚拟形象、进入的房间和时间。",
    visitSeenOk: "知道了",
};

export default notification;
