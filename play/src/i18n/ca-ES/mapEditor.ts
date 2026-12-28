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
                    keyNotChecked: "Accions disponibles · clau sense comprovar",
                    keyPressTest: "Toca «Prova» per comprovar la clau.",
                    keyCantTell:
                        "{server} mostra les seves accions sense comprovar la clau. La comprovarem quan {bot} faci servir una acció que la necessiti.",
                    untilKeyReplaced:
                        "Fins que se substitueixi la clau, {bot} respon sense {server} i ho diu a qui ho demani.",
                    keyDidntWork: "{server} ha rebutjat la clau nova. La clau anterior continua desada.",
                    keyOnAppPage: "Obre l'aplicació a Apps i tria «Substitueix la clau».",
                    replaceKey: "Substitueix la clau",
                    testServer: "Prova",
                    testingServer: "S'està provant…",
                    editServer: "Edita el servidor",
                    notSortedYet: "{server} encara no té eines classificades. Toca «Prova» per llegir-les.",
                    asksForSignIn: "{server} ara demana iniciar sessió. Toca «Edita el servidor» per afegir-ho.",
                    extraHeaderRejectedAt: "Capçalera addicional rebutjada a les {time}",
                    extraHeaderRejectedSince: "Capçalera addicional rebutjada · des de les {time}",
                    extraHeaderWhy:
                        "{server} ha rebutjat una capçalera addicional. Toca «Edita el servidor» per canviar-la.",
                    borrowedReconnect:
                        "Cal tornar a connectar {server}. Demana a la persona que te la va compartir que la torni a connectar a Apps.",
                    borrowedHeader:
                        "{server} ha rebutjat una capçalera addicional. Demana al propietari que actualitzi la configuració del servidor.",
                    headersForNewAddress:
                        "L'adreça ha canviat: torna a introduir les capçaleres addicionals o elimina-les.",
                },
            },
        },
    },
};

export default mapEditor;
