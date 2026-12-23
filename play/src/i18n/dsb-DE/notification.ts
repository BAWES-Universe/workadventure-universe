import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const notification: DeepPartial<Translation["notification"]> = {
    discussion: "{name} co z tobu diskutěrowaś",
    message: "{name} sćelo śi powěsć",
    chatRoom: "we forumje",
    visitSeen:
        "Luźe, kótarymž toś ten uniwersum to dowólujo, mógu twój woglěd wiźeś: twójo mě, twój awatar, kótare rumy a gdy.",
    visitSeenOk: "Zrozměł",
};

export default notification;
