import type { firstChatEnglish } from "../en-US/brickFirstChat";

export const firstChatCatalan: typeof firstChatEnglish = {
    computer: "Tinc el meu propi ordinador, així que puc treballar mentre no hi ets",
    apps: "Amb el teu permís, faig servir les teves aplicacions, com el correu i el calendari",
    ask: "Com t'agradaria dir-me?",
    later: "Ho pots canviar més endavant.",
    names: ["Rosada", "Raig de lluna", "Taca de sol"],
    type: "Escriu un nom",
    save: "Desa",
    cancel: "Cancel·la",
    saved: (name) => `Em dic ${name}.`,
    failed: "No he pogut desar aquest nom. Torna-ho a provar.",
    email: "Llegeixo la teva safata d'entrada i redacto respostes",
    calendar: "Reviso la teva agenda i planifico reunions",
    other: "Connecta aquesta aplicació perquè la faci servir amb tu",
    connect: "Connecta",
    allow: "Deixa'm fer-la servir",
    more: "Més aplicacions",
    stopped: "L'inici de sessió s'ha aturat. Torna-ho a provar quan vulguis.",
    unchecked: "No he pogut comprovar si ha funcionat. Torna-ho a provar.",
    blocked: "La finestra d'inici de sessió no s'ha obert. Permet les finestres emergents i torna-ho a provar.",
    notLet: "Estàs connectat, però no he pogut obtenir accés. Torna-ho a provar.",
};
