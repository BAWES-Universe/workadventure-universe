import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const woka: DeepPartial<Translation["woka"]> = {
    customWoka: {
        title: "Personalice su avatar",
        navigation: {
            finish: "Acabar",
            backToDefaultWoka: "Volver al avatar por defecto",
        },
        randomize: "Aleatorio",
    },
    selectWoka: {
        title: "Seleccionar su avatar",
        continue: "Continuar",
        customize: "Personalizar su avatar",
        randomize: "Seleccionar aleatoriamente",
    },
    menu: {
        businessCard: "Tarjeta de visita",
    },
};

export default woka;
