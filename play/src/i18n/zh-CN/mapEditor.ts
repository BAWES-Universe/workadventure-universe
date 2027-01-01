import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const mapEditor: DeepPartial<Translation["mapEditor"]> = {
    edit: {
        bots: {
            page: {
                tools: {
                    keyRefused: "密钥被拒绝",
                    keyRefusedAt: "密钥于 {time} 被拒绝",
                    keyRefusedSince: "密钥被拒绝 · 自 {time} 起",
                    keyWorking: "正常 · 可执行 {count} 项操作",
                    keyWorkingNoList: "正常",
                    keyNotChecked: "可执行操作 · 密钥未验证",
                    keyPressTest: "点击“测试”验证密钥。",
                    keyCantTell: "{server} 列出操作时不检查密钥。当 {bot} 使用需要密钥的操作时，我们会进行检查。",
                    untilKeyReplaced: "在更换密钥之前，{bot} 回答时不使用 {server}，并会告知询问的人。",
                    keyDidntWork: "{server} 拒绝了新密钥。原来的密钥仍然保存着。",
                    keyOnAppPage: "在“Apps”中打开该应用，然后选择“更换密钥”。",
                    replaceKey: "更换密钥",
                    testServer: "测试",
                    testingServer: "测试中…",
                    editServer: "编辑服务器",
                    notSortedYet: "{server} 的工具尚未分类。点击“测试”读取。",
                    asksForSignIn: "{server} 现在需要登录。点击“编辑服务器”添加。",
                    extraHeaderRejectedAt: "{time} 额外请求头被拒绝",
                    extraHeaderRejectedSince: "额外请求头被拒绝 · 自 {time}",
                    extraHeaderWhy: "{server} 拒绝了一个额外请求头。点击“编辑服务器”进行更改。",
                    borrowedReconnect: "需要重新连接 {server}。请让与您共享它的人在“Apps”中重新连接。",
                    borrowedHeader: "{server} 拒绝了一个额外请求头。请让所有者更新服务器设置。",
                    headersForNewAddress: "地址已更改，请重新输入额外的请求头，或将其删除。",
                },
            },
        },
    },
};

export default mapEditor;
