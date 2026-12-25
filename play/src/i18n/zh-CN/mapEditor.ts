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
                    keyNotChecked: "密钥未验证 · 可执行 {count} 项操作",
                    keyPressTest: "点击“Test server”验证密钥。",
                    keyCantTell: "{server} 向任何人显示其列表，因此还无法知道密钥是否正确。{bot} 使用后即可知道。",
                    untilKeyReplaced: "在更换密钥之前，{bot} 回答时不使用 {server}，并会告知询问的人。",
                    keyDidntWork: "{server} 未接受该密钥。请重新复制后再试。原来的密钥仍然保存着。",
                    keyOnAppPage: "请在“Apps”中该应用的页面更换。",
                    replaceKey: "更换密钥",
                    headersForNewAddress: "地址已更改，请重新输入额外的请求头，或将其删除。",
                },
            },
        },
    },
};

export default mapEditor;
