import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const notification: DeepPartial<Translation["notification"]> = {
    discussion: "{name} vol discutir amb tu",
    message: "{name} t'envia un missatge",
    visitSeen:
        "Les persones que aquest univers autoritza poden veure la teva visita: el teu nom, el teu avatar, quines sales i quan.",
    visitSeenOk: "Entesos",
};

export default notification;
