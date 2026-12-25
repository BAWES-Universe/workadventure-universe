import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const follow: DeepPartial<Translation["follow"]> = {
    interactStatus: {
        following: "{leader} をフォローします",
        waitingFollowers: "フォロワーの確認を待っています",
        followed: {
            one: "{follower} がフォローしています",
            two: "{firstFollower} と {secondFollower} がフォローしています",
            many: "{followers} と {lastFollower} がフォローしています",
        },
    },
    interactMenu: {
        yes: "はい",
        no: "いいえ",
    },
    actionName: "位置を特定",
    ask: {
        one: "{name} にフォローを頼みます",
        many: "{count} 人にフォローを頼みます",
    },
    request: {
        titleOne: "{name} にフォローを頼みました",
        titleMany: "{count} 人にフォローを頼みました",
        waiting: "返事を待っています",
        anyone: "「はい」と答えた人からすぐにフォローを始めます",
        cancel: "リクエストを取り消す",
        state: {
            waiting: "待機中…",
            following: "フォロー中",
            declined: "断りました",
        },
    },
    question: {
        title: "{leader} がフォローを頼んでいます",
        desc: "止めるまで、あなたの Woka が {leader} の後ろを歩きます",
        notNow: "今はしない",
        follow: "フォローする",
    },
    stop: "やめる",
    notes: {
        saidNo: "{name} が断りました",
        noAnswer: "{name} から返事がありませんでした",
        nobodySaidYes: "誰も「はい」と答えませんでした",
        cancelled: "{leader} がリクエストを取り消しました",
        stoppedLeading: "{leader} が先導をやめました",
        timedOut: "フォローのリクエストが期限切れになりました",
    },
    // Being taken somewhere: the card at the top.
    guide: {
        coming: "{name}がこちらに向かっています",
        comingLine: "そのあと一緒に{place}へ行きます。",
        taking: "{name}が{place}へ案内しています",
        walksAhead: "{name}が先を歩きます。ついて行きましょう。",
        waiting: "立ち止まったので、{name}が待っています",
        onTheWay: "{place}へ向かう途中",
        arrived: "{place}に着きました",
        staysHere: "{name}はしばらくここで一緒にいます。",
        wentBack: "{name}は戻りました",
        stillGet: "{place}へはまだ行けます",
        cannotFind: "{name}は{place}への道が見つかりません",
        keepGoing: "進む",
        walkMeThere: "連れて行って",
        placeGone: "{place}はもうここにありません",
        close: "閉じる",
    },
    menu: {
        cancel: "リクエストを取り消す",
        stopLeading: "先導をやめる",
    },
};

export default follow;
