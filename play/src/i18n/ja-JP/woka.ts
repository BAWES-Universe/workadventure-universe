import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const woka: DeepPartial<Translation["woka"]> = {
    customWoka: {
        title: "アバターをカスタマイズします",
        navigation: {
            finish: "完了",
            backToDefaultWoka: "標準のアバターに戻す",
        },
        randomize: "ランダム選択",
    },
    selectWoka: {
        title: "アバターを選択してください",
        continue: "続ける",
        customize: "アバターのカスタマイズ",
        randomize: "ランダムに選択する",
    },
    menu: {
        businessCard: "名刺",
    },
};

export default woka;
