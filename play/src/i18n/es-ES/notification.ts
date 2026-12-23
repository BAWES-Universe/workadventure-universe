import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const notification: DeepPartial<Translation["notification"]> = {
    discussion: "{name} quiere discutir con usted",
    message: "{name} te envía un mensaje",
    visitSeen: "Las personas que gestionan este universo pueden ver tu visita: tu nombre, tu avatar y cuándo viniste.",
    visitSeenOk: "Entendido",
};

export default notification;
