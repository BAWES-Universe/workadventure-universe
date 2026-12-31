import type en from "../en-US/slides";
const slides: typeof en = {
    list: "スライド",
    slide: "スライド {page}",
    countOne: "1 枚のスライド",
    countFew: "{count} 枚のスライド",
    count: "{count} 枚のスライド",
    progress: "スライド {page} / {count}",
    failed: "このスライドはここでは開けません",
    password: "このファイルにはパスワードがかかっています。ダウンロードして端末で開いてください。",
    invalid: "スライドのファイルを読み取れませんでした。ダウンロードして端末で開いてみてください。",
    unsupported:
        "このスライドには、ここで表示できない内容が含まれています。ファイルをダウンロードして端末で開いてください。",
    size: "ファイルが大きすぎるため、ここでは表示できません。ダウンロードして端末で開いてください。",
    download: "ダウンロード",
};
export default slides;
