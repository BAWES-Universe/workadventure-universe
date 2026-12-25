import type { Translation } from "../i18n-types";
import type { DeepPartial } from "../DeepPartial";

const follow: DeepPartial<Translation["follow"]> = {
    interactStatus: {
        following: "Volgt {leader}",
        waitingFollowers: "Wachten op bevestiging van volgers",
        followed: {
            one: "{follower} volgt je",
            two: "{firstFollower} en {secondFollower} volgen je",
            many: "{followers} en {lastFollower} volgen je",
        },
    },
    interactMenu: {
        yes: "Ja",
        no: "Nee",
    },
    actionName: "Lokaliseren",
    ask: {
        one: "Vraagt {name} om je te volgen",
        many: "Vraagt {count} mensen om je te volgen",
    },
    request: {
        titleOne: "Je hebt {name} gevraagd je te volgen",
        titleMany: "Je hebt {count} mensen gevraagd je te volgen",
        waiting: "Wachten op antwoord",
        anyone: "Wie ja zegt, volgt je meteen",
        cancel: "Verzoek annuleren",
        state: {
            waiting: "Wacht…",
            following: "Volgt je",
            declined: "Zei nee",
        },
    },
    question: {
        title: "{leader} wil dat je volgt",
        desc: "Je Woka loopt achter {leader} tot je stopt",
        notNow: "Nu niet",
        follow: "Volgen",
    },
    stop: "Stop",
    notes: {
        saidNo: "{name} zei nee",
        noAnswer: "{name} heeft niet geantwoord",
        nobodySaidYes: "Niemand zei ja",
        cancelled: "{leader} heeft het verzoek geannuleerd",
        stoppedLeading: "{leader} leidt niet meer",
        timedOut: "Het verzoek is verlopen",
    },
    // Being taken somewhere: the card at the top.
    guide: {
        coming: "{name} komt naar je toe",
        comingLine: "Daarna gaan jullie samen naar {place}.",
        taking: "{name} brengt je naar {place}",
        walksAhead: "{name} loopt voorop. Volg maar.",
        waiting: "Je bent gestopt, dus {name} wacht",
        onTheWay: "Onderweg naar {place}",
        arrived: "Je bent bij {place}",
        staysHere: "{name} blijft voorlopig hier bij je.",
        wentBack: "{name} is teruggegaan",
        stillGet: "Je kunt nog steeds naar {place}",
        cannotFind: "{name} vindt geen weg naar {place}",
        keepGoing: "Doorlopen",
        walkMeThere: "Breng me erheen",
        placeGone: "{place} is hier niet meer",
        close: "Sluiten",
    },
    menu: {
        cancel: "Verzoek annuleren",
        stopLeading: "Stoppen met leiden",
    },
};

export default follow;
