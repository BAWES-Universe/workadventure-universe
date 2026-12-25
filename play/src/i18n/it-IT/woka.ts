import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const woka: DeepPartial<Translation["woka"]> = {
    customWoka: {
        title: "Crea il tuo avatar",
        navigation: {
            finish: "Finisci",
            backToDefaultWoka: "Torna all'avatar predefinito",
        },
        randomize: "Casuale",
    },
    selectWoka: {
        title: "Seleziona il tuo avatar",
        continue: "Continua",
        customize: "Crea il tuo avatar",
        randomize: "Seleziona casualmente",
    },
    menu: {
        businessCard: "Biglietto da visita",
    },
};

export default woka;
