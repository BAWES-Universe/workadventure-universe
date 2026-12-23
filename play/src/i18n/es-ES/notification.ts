import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const notification: DeepPartial<Translation["notification"]> = {
    discussion: "{name} quiere discutir con usted",
    message: "{name} te envía un mensaje",
    visitSeen:
        "Las personas que este universo autoriza pueden ver tu visita: tu nombre, tu avatar, qué salas y cuándo.",
    visitSeenOk: "Entendido",
};

export default notification;
