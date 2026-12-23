import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const notification: DeepPartial<Translation["notification"]> = {
    discussion: "{name} vol discutir amb tu",
    message: "{name} t'envia un missatge",
    visitSeen:
        "Les persones que gestionen aquest univers poden veure la teva visita: el teu nom, el teu avatar i quan has vingut.",
    visitSeenOk: "Entesos",
};

export default notification;
