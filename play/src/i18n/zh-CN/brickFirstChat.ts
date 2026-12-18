import type { firstChatEnglish } from "../en-US/brickFirstChat";

export const firstChatChinese: typeof firstChatEnglish = {
    computer: "我有自己的电脑，所以你不在时我也能工作",
    apps: "经你同意，我会使用你的应用，比如邮件和日历",
    ask: "你想怎么称呼我？",
    later: "你以后可以更改。",
    names: ["露珠", "月光", "日斑"],
    type: "输入名字",
    save: "保存",
    cancel: "取消",
    saved: (name) => `好的，我叫${name}。`,
    failed: "无法保存这个名字，请重试。",
    email: "阅读你的收件箱并起草回复",
    calendar: "查看你的日程并安排会议",
    other: "连接这个应用，让我和你一起使用",
    connect: "连接",
    allow: "允许我使用",
    more: "更多应用",
    stopped: "登录已中止，准备好后请重试。",
    unchecked: "无法确认是否成功，请重试。",
    blocked: "登录窗口没有打开。请允许弹出窗口后重试。",
    notLet: "已连接，但我没能获得访问权限，请重试。",
};
