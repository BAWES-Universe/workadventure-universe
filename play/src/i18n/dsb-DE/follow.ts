import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const follow: DeepPartial<Translation["follow"]> = {
    interactStatus: {
        following: "Slědujoš {leader}",
        waitingFollowers: "Cakanje na wobtwarźenje...",
        followed: {
            one: "{follower} slědujo śi",
            two: "{firstFollower} a {secondFollower} slědujotej śi",
            many: "{followers} a {lastFollower} slěduju śi",
        },
    },
    interactMenu: {
        yes: "Jo",
        no: "Ně",
    },
    actionName: "Lokalizěrowaś",
    ask: {
        one: "Pšosy {name}, aby śi slědował",
        many: "Pšosy {count} luźi, aby śi slědowali",
    },
    request: {
        titleOne: "Sy {name} pšosył, aby śi slědował",
        titleMany: "Sy {count} luźi pšosył, aby śi slědowali",
        waiting: "Cakanje na wótegrono",
        anyone: "Kenž jo groni, slědujo śi ned",
        cancel: "Pšosbu pśetergnuś",
        state: {
            waiting: "Caka…",
            following: "Slědujo",
            declined: "Jo wótpokazał",
        },
    },
    question: {
        title: "{leader} co, aby slědował",
        desc: "Twój Woka źo za {leader}, daniž njepśestanjoš",
        notNow: "Nic něnto",
        follow: "Slědowaś",
    },
    stop: "Stoj",
    notes: {
        saidNo: "{name} jo wótpokazał",
        noAnswer: "{name} njejo wótegronił",
        nobodySaidYes: "Nichten njejo jo groni",
        cancelled: "{leader} jo pšosbu pśetergnuł",
        stoppedLeading: "{leader} wěcej njewjeźo",
        timedOut: "Pšosba jo se minuła",
    },
    // Being taken somewhere: the card at the top.
    guide: {
        coming: "{name} pśiźo k tebje",
        comingLine: "Pótom źotej gromaźe k {place}.",
        taking: "{name} wjeźo śi k {place}",
        walksAhead: "{name} źo pśed tobu. Źi za nim.",
        waiting: "Sy stojecy wóstał, togodla {name} caka",
        onTheWay: "Na droze k {place}",
        arrived: "Sy pśi {place}",
        staysHere: "{name} wóstanjo nejpjerwjej how pśi tebje.",
        wentBack: "{name} jo se wrośił",
        stillGet: "Móžoš pśecej hyšći k {place}",
        cannotFind: "{name} njenamakajo drogu k {place}",
        keepGoing: "Dalej hyś",
        walkMeThere: "Dowjeź mě tam",
        placeGone: "{place} južo how njejo",
        close: "Zacyniś",
    },
    menu: {
        cancel: "Pšosbu pśetergnuś",
        stopLeading: "Wěcej njewjasć",
    },
};

export default follow;
