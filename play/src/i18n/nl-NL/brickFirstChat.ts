import type { firstChatEnglish } from "../en-US/brickFirstChat";

export const firstChatDutch: typeof firstChatEnglish = {
    computer: "Ik heb mijn eigen computer, dus ik kan werken terwijl je weg bent",
    apps: "Met jouw toestemming gebruik ik je apps, zoals e-mail en agenda",
    ask: "Hoe wil je me noemen?",
    later: "Je kunt dit later wijzigen.",
    names: ["Dauwdruppel", "Maanstraal", "Zonnevlek"],
    type: "Typ een naam",
    save: "Opslaan",
    cancel: "Annuleren",
    saved: (name) => `Vanaf nu heet ik ${name}.`,
    failed: "Ik kon die naam niet opslaan. Probeer het opnieuw.",
    email: "Ik lees je inbox en schrijf conceptantwoorden",
    calendar: "Ik bekijk je agenda en plan afspraken",
    other: "Koppel deze app zodat ik ermee kan werken",
    connect: "Koppelen",
    allow: "Laat me hem gebruiken",
    more: "Meer apps",
    stopped: "Het inloggen is gestopt. Probeer het opnieuw wanneer je klaar bent.",
    unchecked: "Ik kon niet controleren of het gelukt is. Probeer het opnieuw.",
    blocked: "Het inlogvenster ging niet open. Sta pop-ups toe en probeer het opnieuw.",
    notLet: "Je bent gekoppeld, maar ik kreeg geen toegang. Probeer het opnieuw.",
};
