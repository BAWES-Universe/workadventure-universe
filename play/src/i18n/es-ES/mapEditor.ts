import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const mapEditor: DeepPartial<Translation["mapEditor"]> = {
    edit: {
        bots: {
            page: {
                tools: {
                    keyRefused: "Clave rechazada",
                    keyRefusedAt: "Clave rechazada a las {time}",
                    keyRefusedSince: "Clave rechazada · desde las {time}",
                    keyWorking: "Funciona · puede hacer {count} cosa{{s}}",
                    keyWorkingNoList: "Funciona",
                    keyNotChecked: "Clave sin comprobar · puede hacer {count} cosa{{s}}",
                    keyPressTest: "Toca «Test server» para comprobar la clave.",
                    keyCantTell:
                        "{server} muestra su lista a cualquiera, así que aún no se sabe si la clave es correcta. Se sabrá cuando {bot} la use.",
                    untilKeyReplaced:
                        "Hasta que se sustituya la clave, {bot} responde sin {server} y se lo dice a quien lo pida.",
                    keyDidntWork:
                        "{server} no la aceptó. Copia la clave otra vez y vuelve a intentarlo. La clave que tenías sigue guardada.",
                    keyOnAppPage: "Sustitúyela en la página de la aplicación, en Apps.",
                    replaceKey: "Sustituir clave",
                    headersForNewAddress:
                        "La dirección ha cambiado: vuelve a introducir las cabeceras adicionales o quítalas.",
                },
            },
        },
    },
};

export default mapEditor;
