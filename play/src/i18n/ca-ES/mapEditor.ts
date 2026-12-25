import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const mapEditor: DeepPartial<Translation["mapEditor"]> = {
    properties: {
        listenerMegaphone: {
            waitingMedialLinkError:
                "Sembla que hi ha un problema amb l'enllaç que has proporcionat. El podries comprovar de nou? 🙏",
            waitingMedialLinkHelp: "L'enllaç correcte hauria de ser 'https://monlienmedia.com/…'.",
            waitingSpeaker: "Esperant el ponent 🎤✨",
        },
    },
    edit: {
        bots: {
            page: {
                tools: {
                    keyRefused: "Clau rebutjada",
                    keyRefusedAt: "Clau rebutjada a les {time}",
                    keyRefusedSince: "Clau rebutjada · des de les {time}",
                    keyWorking: "Funciona · pot fer {count} cos{{a|es}}",
                    keyWorkingNoList: "Funciona",
                    keyNotChecked: "Clau sense comprovar · pot fer {count} cos{{a|es}}",
                    keyPressTest: "Toca «Test server» per comprovar la clau.",
                    keyCantTell:
                        "{server} mostra la seva llista a tothom, així que encara no se sap si la clau és correcta. Se sabrà quan {bot} la faci servir.",
                    untilKeyReplaced:
                        "Fins que se substitueixi la clau, {bot} respon sense {server} i ho diu a qui ho demani.",
                    keyDidntWork:
                        "{server} no l'ha acceptada. Torna a copiar la clau i prova-ho de nou. La clau que tenies continua desada.",
                    keyOnAppPage: "Substitueix-la a la pàgina de l'aplicació, a Apps.",
                    replaceKey: "Substitueix la clau",
                    headersForNewAddress:
                        "L'adreça ha canviat: torna a introduir les capçaleres addicionals o elimina-les.",
                },
            },
        },
    },
};

export default mapEditor;
