import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const notification: DeepPartial<Translation["notification"]> = {
    discussion: "{name} co z tobu diskutěrowaś",
    message: "{name} sćelo śi powěsć",
    chatRoom: "we forumje",
    visitSeen: "Te, kótarež toś ten uniwersum wjedu, mógu twój woglěd wiźeś: twójo mě, twój awatar a gdy sy pśišeł.",
    visitSeenOk: "Zrozměł",
};

export default notification;
