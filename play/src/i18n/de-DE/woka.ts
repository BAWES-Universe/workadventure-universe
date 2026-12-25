import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const woka: DeepPartial<Translation["woka"]> = {
    customWoka: {
        title: "Bearbeite deinen Avatar",
        navigation: {
            finish: "Fertig",
            backToDefaultWoka: "Zurück zum Standard-Avatar",
        },
        randomize: "Zufällig auswählen",
    },
    selectWoka: {
        title: "Deinen Avatar auswählen",
        continue: "Weiter",
        customize: "Bearbeite deinen Avatar",
        randomize: "Zufällig auswählen",
    },
    menu: {
        businessCard: "Visitenkarte",
    },
};

export default woka;
