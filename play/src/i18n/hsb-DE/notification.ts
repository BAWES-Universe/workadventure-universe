import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const notification: DeepPartial<Translation["notification"]> = {
    discussion: "{name} chce z tobu diskutować",
    message: "{name} sćele Wam powěsć",
    visitSeen: "Ći, kotřiž tutón uniwersum wjedu, móža twój wopyt widźeć: twoje mjeno, twój awatar a hdy sy přišoł.",
    visitSeenOk: "Zrozumił",
};

export default notification;
