import type { Translation } from "../i18n-types";
import type { DeepPartial } from "../DeepPartial";

const woka: DeepPartial<Translation["woka"]> = {
    customWoka: {
        title: "Bouw je avatar",
        navigation: {
            finish: "Voltooien",
            backToDefaultWoka: "Terug naar standaard avatar",
        },
        randomize: "Willekeurig",
    },
    selectWoka: {
        title: "Selecteer je avatar",
        continue: "Doorgaan",
        customize: "Bouw je avatar",
        randomize: "Willekeurig",
    },
    menu: {
        businessCard: "Visitekaartje",
    },
};

export default woka;
