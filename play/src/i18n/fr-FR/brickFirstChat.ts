import type { firstChatEnglish } from "../en-US/brickFirstChat";

export const firstChatFrench: typeof firstChatEnglish = {
    computer: "J'ai mon propre ordinateur, je peux donc travailler pendant ton absence",
    apps: "Avec ton accord, j'utilise tes applications, comme la messagerie et l'agenda",
    ask: "Comment voudrais-tu m'appeler ?",
    later: "Tu pourras le changer plus tard.",
    names: ["Rosée", "Rayon de lune", "Tache de soleil"],
    type: "Saisis un nom",
    save: "Enregistrer",
    cancel: "Annuler",
    saved: (name) => `Je m'appelle désormais ${name}.`,
    failed: "Je n'ai pas pu enregistrer ce nom. Réessaie.",
    email: "Je lis ta boîte de réception et rédige des réponses",
    calendar: "Je consulte ton agenda et planifie des réunions",
    other: "Connecte cette application pour que je l'utilise avec toi",
    connect: "Connecter",
    allow: "Me laisser l'utiliser",
    more: "Plus d'applications",
    stopped: "La connexion a été interrompue. Réessaie quand tu veux.",
    unchecked: "Je n'ai pas pu vérifier si cela a fonctionné. Réessaie.",
    blocked: "La fenêtre de connexion ne s'est pas ouverte. Autorise les fenêtres contextuelles et réessaie.",
    notLet: "Tu es connecté, mais je n'ai pas pu obtenir l'accès. Réessaie.",
};
