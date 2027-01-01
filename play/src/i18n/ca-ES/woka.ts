import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const woka: DeepPartial<Translation["woka"]> = {
    customWoka: {
        title: "Personalitzar el vostre avatar",
        navigation: {
            finish: "Acabar",
            backToDefaultWoka: "Tornar a l'avatar per defecte",
        },
        randomize: "Aleatori",
    },
    selectWoka: {
        title: "Seleccionar el vostre avatar",
        continue: "Continuar",
        customize: "Personalitzar el vostre avatar",
        randomize: "Seleccionar aleatòriament",
    },
    menu: {
        businessCard: "Targeta de visita",
    },
};

export default woka;
