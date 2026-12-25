import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const follow: DeepPartial<Translation["follow"]> = {
    interactStatus: {
        following: "Vous suivez {leader}",
        waitingFollowers: "En attente de la confirmation des suiveurs",
        followed: {
            one: "{follower} vous suit",
            two: "{firstFollower} et {secondFollower} vous suivent",
            many: "{followers} et {lastFollower} vous suivent",
        },
    },
    interactMenu: {
        yes: "Oui",
        no: "Non",
    },
    actionName: "Localiser",
    ask: {
        one: "Demande à {name} de vous suivre",
        many: "Demande à {count} personnes de vous suivre",
    },
    request: {
        titleOne: "Vous avez demandé à {name} de vous suivre",
        titleMany: "Vous avez demandé à {count} personnes de vous suivre",
        waiting: "En attente de sa réponse",
        anyone: "Toute personne qui accepte vous suit tout de suite",
        cancel: "Annuler la demande",
        state: {
            waiting: "En attente…",
            following: "Vous suit",
            declined: "A refusé",
        },
    },
    question: {
        title: "Invitation à suivre {leader}",
        desc: "Votre Woka marche derrière {leader} jusqu'à ce que vous arrêtiez",
        notNow: "Pas maintenant",
        follow: "Suivre",
    },
    stop: "Arrêter",
    notes: {
        saidNo: "{name} a refusé",
        noAnswer: "{name} n'a pas répondu",
        nobodySaidYes: "Personne n'a accepté",
        cancelled: "{leader} a annulé la demande",
        stoppedLeading: "{leader} a arrêté de guider",
        timedOut: "La demande a expiré",
    },
    // Being taken somewhere: the card at the top.
    guide: {
        coming: "{name} vient vers vous",
        comingLine: "Ensuite, vous allez ensemble à {place}.",
        taking: "{name} vous emmène à {place}",
        walksAhead: "{name} passe devant. Suivez.",
        waiting: "Vous vous êtes arrêté, alors {name} attend",
        onTheWay: "En route vers {place}",
        arrived: "Vous êtes à {place}",
        staysHere: "{name} reste ici avec vous pour l'instant.",
        wentBack: "{name} est reparti",
        stillGet: "Vous pouvez toujours aller à {place}",
        cannotFind: "{name} ne trouve pas de chemin vers {place}",
        keepGoing: "Continuer",
        walkMeThere: "M'y emmener",
        placeGone: "{place} n'est plus là",
        close: "Fermer",
    },
    menu: {
        cancel: "Annuler la demande",
        stopLeading: "Arrêter de guider",
    },
};

export default follow;
