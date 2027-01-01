import merge from "ts-deepmerge";
import en_US from "../en-US";
import audio from "./audio";
import broadcast from "./broadcast";
import install from "./install";
import camera from "./camera";
import chat from "./chat";
import companion from "./companion";
import woka from "./woka";
import error from "./error";
import follow from "./follow";
import login from "./login";
import menu from "./menu";
import report from "./report";
import refreshPrompt from "./refreshPrompt";
import warning from "./warning";
import trigger from "./trigger";
import notification from "./notification";
import cowebsite from "./cowebsite";
import actionbar from "./actionbar";
import mapEditor from "./mapEditor";
import megaphone from "./megaphone";
import video from "./video";
import statusModal from "./statusModal";
import area from "./area";
import externalModule from "./externalModule";
import form from "./form";
import messageScreen from "./messageScreen";
import say from "./say";
import locate from "./locate";
import dailyPublishing from "./dailyPublishing";
import discover from "./discover";
import discoverShare from "./discoverShare";
import savedGallery from "./savedGallery";
import slides from "./slides";

const ar_SA = merge(en_US, {
    savedGallery,
    slides,
    discoverShare,
    discover,
    dailyPublishing,
    area,
    broadcast,
    install,
    titleBar: {
        hereLabel: "{people} هنا. افتح قائمة الأشخاص.",
        hereWithBotsLabel: "{people} و{bots} هنا. افتح قائمة الأشخاص.",
        roomLabel: "{room}. فتح Orbit.",
        inConversation: "في محادثة",
        lookingAround: "ينظر حوله",
        fullScreen: "ملء الشاشة",
    },
    audio,
    camera,
    chat,
    companion,
    woka,
    error,
    follow,
    login,
    menu,
    report,
    refreshPrompt,
    warning,
    trigger,
    notification,
    cowebsite,
    actionbar,
    mapEditor,
    megaphone,
    video,
    statusModal,
    externalModule,
    form,
    messageScreen,
    say,
    locate,
});

export default ar_SA;
