import type { firstChatEnglish } from "../en-US/brickFirstChat";

export const firstChatSpanish: typeof firstChatEnglish = {
    computer: "Tengo mi propio ordenador, así que puedo trabajar mientras estás fuera",
    apps: "Con tu permiso, uso tus aplicaciones, como el correo y el calendario",
    ask: "¿Cómo te gustaría llamarme?",
    later: "Puedes cambiarlo más tarde.",
    names: ["Rocío", "Rayo de luna", "Mancha de sol"],
    type: "Escribe un nombre",
    save: "Guardar",
    cancel: "Cancelar",
    saved: (name) => `Me llamo ${name}.`,
    failed: "No pude guardar ese nombre. Inténtalo de nuevo.",
    email: "Leo tu bandeja de entrada y redacto respuestas",
    calendar: "Reviso tu agenda y planifico reuniones",
    other: "Conecta esta aplicación para que trabaje contigo",
    connect: "Conectar",
    allow: "Dejarme usarla",
    more: "Más aplicaciones",
    stopped: "El inicio de sesión se detuvo. Inténtalo de nuevo cuando quieras.",
    unchecked: "No pude comprobar si funcionó. Inténtalo de nuevo.",
    blocked: "La ventana de inicio de sesión no se abrió. Permite las ventanas emergentes e inténtalo de nuevo.",
    notLet: "Estás conectado, pero no pude obtener acceso. Inténtalo de nuevo.",
};
