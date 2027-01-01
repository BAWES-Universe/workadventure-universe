import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const woka: DeepPartial<Translation["woka"]> = {
    customWoka: {
        title: "Swój awatar wobźěłaś",
        navigation: {
            finish: "Wuzwóliś",
            backToDefaultWoka: "Do awatara za pśepokład",
        },
        randomize: "Losowo",
    },
    selectWoka: {
        title: "Swój awatar wuzwóliś",
        continue: "Wuzwóliś",
        customize: "Wobźěłaj swój awatar",
        randomize: "Losowo",
    },
    menu: {
        businessCard: "Wizitna kórtka",
    },
};

export default woka;
