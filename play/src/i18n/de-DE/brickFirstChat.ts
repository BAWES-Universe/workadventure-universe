import type { firstChatEnglish } from "../en-US/brickFirstChat";

export const firstChatGerman: typeof firstChatEnglish = {
    computer: "Ich habe meinen eigenen Computer und kann arbeiten, während du weg bist",
    apps: "Mit deinem OK nutze ich deine Apps, etwa E-Mail und Kalender",
    ask: "Wie möchtest du mich nennen?",
    later: "Du kannst das später ändern.",
    names: ["Tautropfen", "Mondstrahl", "Sonnenfleck"],
    type: "Namen eingeben",
    save: "Speichern",
    cancel: "Abbrechen",
    saved: (name) => `Ab jetzt heiße ich ${name}.`,
    failed: "Ich konnte den Namen nicht speichern. Versuche es erneut.",
    email: "Ich lese dein Postfach und entwerfe Antworten",
    calendar: "Ich prüfe deinen Terminplan und plane Meetings",
    other: "Verbinde diese App, damit ich mit ihr arbeiten kann",
    connect: "Verbinden",
    allow: "Nutzung erlauben",
    more: "Weitere Apps",
    stopped: "Die Anmeldung wurde abgebrochen. Versuche es erneut, wenn du bereit bist.",
    unchecked: "Ich konnte nicht prüfen, ob es geklappt hat. Versuche es erneut.",
    blocked: "Das Anmeldefenster hat sich nicht geöffnet. Erlaube Pop-ups und versuche es erneut.",
    notLet: "Du bist verbunden, aber ich habe keinen Zugriff bekommen. Versuche es erneut.",
};
