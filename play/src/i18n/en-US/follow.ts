import type { BaseTranslation } from "../i18n-types";

const follow: BaseTranslation = {
    interactStatus: {
        following: "Following {leader}",
        waitingFollowers: "Waiting for followers confirmation",
        followed: {
            one: "{follower} is following you",
            two: "{firstFollower} and {secondFollower} are following you",
            many: "{followers} and {lastFollower} are following you",
        },
    },
    interactMenu: {
        yes: "Yes",
        no: "No",
    },
    actionName: "Locate",
    // Asking the bubble to follow: the menu row, the leader's card, the question, the pills and the notes.
    ask: {
        one: "Asks {name} to follow you",
        many: "Asks {count} people to follow you",
    },
    request: {
        titleOne: "You asked {name} to follow you",
        titleMany: "You asked {count} people to follow you",
        waiting: "Waiting for their answer",
        anyone: "Anyone who says yes starts following right away",
        cancel: "Cancel request",
        state: {
            waiting: "Waiting…",
            following: "Following",
            declined: "Said no",
        },
    },
    question: {
        title: "{leader} wants you to follow",
        desc: "Your Woka walks behind {leader} until you stop",
        notNow: "Not now",
        follow: "Follow",
    },
    stop: "Stop",
    notes: {
        saidNo: "{name} said no",
        noAnswer: "{name} didn't answer",
        nobodySaidYes: "Nobody said yes",
        cancelled: "{leader} cancelled the follow request",
        stoppedLeading: "{leader} stopped leading",
        timedOut: "The follow request timed out",
    },
    // Being taken somewhere: the card at the top.
    guide: {
        coming: "{name} is coming to you",
        comingLine: "Then you go to {place} together.",
        taking: "{name} is taking you to {place}",
        walksAhead: "{name} walks ahead. Follow along.",
        waiting: "You stopped, so {name} is waiting",
        onTheWay: "On the way to {place}",
        arrived: "You're at {place}",
        staysHere: "{name} stays here with you for now.",
        wentBack: "{name} went back",
        stillGet: "You can still get to {place}",
        cannotFind: "{name} can't find a way to {place}",
        keepGoing: "Keep going",
        walkMeThere: "Walk me there",
        placeGone: "{place} isn't here anymore",
        close: "Close",
    },
    menu: {
        cancel: "Cancel follow request",
        stopLeading: "Stop leading",
    },
};

export default follow;
