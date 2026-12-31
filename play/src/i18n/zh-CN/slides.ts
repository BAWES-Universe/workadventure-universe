import type en from "../en-US/slides";
const slides: typeof en = {
    list: "幻灯片",
    slide: "幻灯片 {page}",
    countOne: "1 张幻灯片",
    countFew: "{count} 张幻灯片",
    count: "{count} 张幻灯片",
    progress: "第 {page} 张，共 {count} 张",
    failed: "无法在此处打开这些幻灯片",
    password: "该文件有密码。请下载后在您的设备上打开。",
    invalid: "无法读取幻灯片文件。请下载后尝试在您的设备上打开。",
    unsupported: "这些幻灯片包含无法在此处显示的内容。请下载文件后在您的设备上打开。",
    size: "文件太大，无法在此处显示。请下载后在您的设备上打开。",
    download: "下载",
};
export default slides;
