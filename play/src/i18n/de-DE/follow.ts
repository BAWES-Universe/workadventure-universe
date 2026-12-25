import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const follow: DeepPartial<Translation["follow"]> = {
    interactStatus: {
        following: "{leader} folgen",
        waitingFollowers: "Warten auf Bestätigung...",
        followed: {
            one: "{follower} folgt dir",
            two: "{firstFollower} und {secondFollower} folgen dir",
            many: "{followers} und {lastFollower} folgen dir",
        },
    },
    interactMenu: {
        yes: "Ja",
        no: "Nein",
    },
    actionName: "Lokalisieren",
    ask: {
        one: "Bittet {name}, dir zu folgen",
        many: "Bittet {count} Personen, dir zu folgen",
    },
    request: {
        titleOne: "Du hast {name} gebeten, dir zu folgen",
        titleMany: "Du hast {count} Personen gebeten, dir zu folgen",
        waiting: "Warte auf die Antwort",
        anyone: "Wer zusagt, folgt dir sofort",
        cancel: "Anfrage abbrechen",
        state: {
            waiting: "Wartet…",
            following: "Folgt dir",
            declined: "Abgelehnt",
        },
    },
    question: {
        title: "{leader} möchte, dass du folgst",
        desc: "Dein Woka läuft hinter {leader}, bis du stoppst",
        notNow: "Nicht jetzt",
        follow: "Folgen",
    },
    stop: "Stopp",
    notes: {
        saidNo: "{name} hat abgelehnt",
        noAnswer: "{name} hat nicht geantwortet",
        nobodySaidYes: "Niemand hat zugesagt",
        cancelled: "{leader} hat die Anfrage abgebrochen",
        stoppedLeading: "{leader} führt nicht mehr",
        timedOut: "Die Anfrage ist abgelaufen",
    },
    // Being taken somewhere: the card at the top.
    guide: {
        coming: "{name} kommt zu dir",
        comingLine: "Dann geht ihr zusammen zu {place}.",
        taking: "{name} bringt dich zu {place}",
        walksAhead: "{name} geht voraus. Komm einfach mit.",
        waiting: "Du bist stehen geblieben, also wartet {name}",
        onTheWay: "Unterwegs zu {place}",
        arrived: "Du bist bei {place}",
        staysHere: "{name} bleibt erst einmal hier bei dir.",
        wentBack: "{name} ist zurückgegangen",
        stillGet: "Du kommst noch immer zu {place}",
        cannotFind: "{name} findet keinen Weg zu {place}",
        keepGoing: "Weitergehen",
        walkMeThere: "Bring mich hin",
        placeGone: "{place} ist nicht mehr hier",
        close: "Schließen",
    },
    menu: {
        cancel: "Anfrage abbrechen",
        stopLeading: "Nicht mehr führen",
    },
};

export default follow;
