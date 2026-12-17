import type { firstChatEnglish } from "../en-US/brickFirstChat";

export const firstChatItalian: typeof firstChatEnglish = {
    computer: "Ho un computer tutto mio, quindi posso lavorare mentre sei via",
    apps: "Con il tuo consenso, uso le tue app, come la posta e il calendario",
    ask: "Come vorresti chiamarmi?",
    later: "Potrai cambiarlo più tardi.",
    names: ["Rugiada", "Raggio di luna", "Macchia di sole"],
    type: "Scrivi un nome",
    save: "Salva",
    cancel: "Annulla",
    saved: (name) => `Mi chiamo ${name}.`,
    failed: "Non sono riuscito a salvare quel nome. Riprova.",
    email: "Leggo la tua posta in arrivo e preparo le risposte",
    calendar: "Controllo la tua agenda e organizzo le riunioni",
    other: "Collega questa app così posso usarla con te",
    connect: "Collega",
    allow: "Lasciami usarla",
    more: "Altre app",
    stopped: "L'accesso si è interrotto. Riprova quando vuoi.",
    unchecked: "Non sono riuscito a verificare se ha funzionato. Riprova.",
    blocked: "La finestra di accesso non si è aperta. Consenti i popup e riprova.",
    notLet: "Sei collegato, ma non sono riuscito a ottenere l'accesso. Riprova.",
};
