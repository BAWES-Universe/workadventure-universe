import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const notification: DeepPartial<Translation["notification"]> = {
    discussion: "{name} chce z tobu diskutować",
    message: "{name} sćele Wam powěsć",
    visitSeen:
        "Ludźo, kotrymž tutón uniwersum to dowola, móža twój wopyt widźeć: twoje mjeno, twój awatar, kotre rumy a hdy.",
    visitSeenOk: "Zrozumił",
};

export default notification;
