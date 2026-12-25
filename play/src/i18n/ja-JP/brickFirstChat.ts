import type { firstChatEnglish } from "../en-US/brickFirstChat";

export const firstChatJapanese: typeof firstChatEnglish = {
    computer: "私は自分専用のコンピューターを持っているので、あなたが不在の間も作業できます",
    apps: "あなたの許可があれば、メールやカレンダーなどのアプリを使います",
    ask: "私のことを何と呼びたいですか？",
    later: "あとから変更できます。",
    names: ["露", "月光", "陽だまり"],
    type: "名前を入力",
    save: "保存",
    cancel: "キャンセル",
    saved: (name) => `これからは${name}と呼んでください。`,
    failed: "その名前を保存できませんでした。もう一度お試しください。",
    email: "受信トレイを読み、返信の下書きを作ります",
    calendar: "予定を確認し、会議を計画します",
    other: "このアプリを接続すると、一緒に使えます",
    connect: "接続",
    allow: "使用を許可",
    more: "その他のアプリ",
    stopped: "サインインが中断されました。準備ができたらもう一度お試しください。",
    unchecked: "うまくいったか確認できませんでした。もう一度お試しください。",
    blocked: "サインインのウィンドウが開きませんでした。ポップアップを許可してもう一度お試しください。",
    notLet: "接続されましたが、アクセスを取得できませんでした。もう一度お試しください。",
};
