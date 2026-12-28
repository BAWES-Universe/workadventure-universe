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
                    keyNotChecked: "Acciones disponibles · clave sin comprobar",
                    keyPressTest: "Toca «Probar» para comprobar la clave.",
                    keyCantTell:
                        "{server} muestra sus acciones sin comprobar la clave. La comprobaremos cuando {bot} use una acción que la necesite.",
                    untilKeyReplaced:
                        "Hasta que se sustituya la clave, {bot} responde sin {server} y se lo dice a quien lo pida.",
                    keyDidntWork: "{server} rechazó la clave nueva. La clave anterior sigue guardada.",
                    keyOnAppPage: "Abre la aplicación en Apps y elige «Sustituir clave».",
                    replaceKey: "Sustituir clave",
                    testServer: "Probar",
                    testingServer: "Probando…",
                    editServer: "Editar servidor",
                    notSortedYet: "Las herramientas de {server} aún no están clasificadas. Toca «Probar» para leerlas.",
                    asksForSignIn: "{server} ahora pide iniciar sesión. Toca «Editar servidor» para añadirlo.",
                    extraHeaderRejectedAt: "Cabecera adicional rechazada a las {time}",
                    extraHeaderRejectedSince: "Cabecera adicional rechazada · desde las {time}",
                    extraHeaderWhy: "{server} rechazó una cabecera adicional. Toca «Editar servidor» para cambiarla.",
                    borrowedReconnect:
                        "Hay que volver a conectar {server}. Pide a quien la compartió contigo que la vuelva a conectar en Apps.",
                    borrowedHeader:
                        "{server} rechazó una cabecera adicional. Pide al propietario que actualice los ajustes del servidor.",
                    headersForNewAddress:
                        "La dirección ha cambiado: vuelve a introducir las cabeceras adicionales o quítalas.",
                },
            },
        },
    },
};

export default mapEditor;
