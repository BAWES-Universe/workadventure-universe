import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const follow: DeepPartial<Translation["follow"]> = {
    interactStatus: {
        following: "{leader} sćěhować",
        waitingFollowers: "čakaj na wobkrućenje družliny",
        followed: {
            one: "{follower} tebi slěduje",
            two: "{firstFollower} a {secondFollower} sćěhujetaj tebi",
            many: "{followers} a {lastFollower} sćěhujetaj tebi",
        },
    },
    interactMenu: {
        yes: "haj",
        no: "ně",
    },
    actionName: "Lokalizować",
    ask: {
        one: "Prosy {name}, zo by tebi sćěhował",
        many: "Prosy {count} ludźi, zo bychu tebi sćěhowali",
    },
    request: {
        titleOne: "Sy {name} prosył, zo by tebi sćěhował",
        titleMany: "Sy {count} ludźi prosył, zo bychu tebi sćěhowali",
        waiting: "Čaka so na wotmołwu",
        anyone: "Štóž haj praji, tebi hnydom sćěhuje",
        cancel: "Prošstwo přetorhnyć",
        state: {
            waiting: "Čaka…",
            following: "Sćěhuje",
            declined: "Je wotpokazał",
        },
    },
    question: {
        title: "{leader} chce, zo by sćěhował",
        desc: "Twój Woka dźe za {leader}, doniž njepřestanješ",
        notNow: "Nic nětko",
        follow: "Sćěhować",
    },
    stop: "Stój",
    notes: {
        saidNo: "{name} je wotpokazał",
        noAnswer: "{name} njeje wotmołwił",
        nobodySaidYes: "Nichtó njeje haj prajił",
        cancelled: "{leader} je prošstwo přetorhnył",
        stoppedLeading: "{leader} hižo njewjedźe",
        timedOut: "Prošstwo je so minyło",
    },
    // Being taken somewhere: the card at the top.
    guide: {
        coming: "{name} přińdźe k tebi",
        comingLine: "Potom dźetaj hromadźe k {place}.",
        taking: "{name} wjedźe će k {place}",
        walksAhead: "{name} dźe před tobu. Dźi za nim.",
        waiting: "Sy stejo wostał, tohodla {name} čaka",
        onTheWay: "Po puću k {place}",
        arrived: "Sy při {place}",
        staysHere: "{name} wostanje najprjedy tu pola tebje.",
        wentBack: "{name} je so wróćił",
        stillGet: "Móžeš přeco hišće k {place}",
        cannotFind: "{name} njenamaka puć k {place}",
        keepGoing: "Dale hić",
        walkMeThere: "Dowjedź mje tam",
        placeGone: "{place} hižo tu njeje",
        close: "Začinić",
    },
    menu: {
        cancel: "Prošstwo přetorhnyć",
        stopLeading: "Hižo njewjesć",
    },
};

export default follow;
