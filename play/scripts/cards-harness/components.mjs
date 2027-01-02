// Build the same Svelte components as the app with deterministic fixtures for the surrounding stores and APIs.
// The map, live account, network and persistence are not part of these checks.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import { build, transform } from "esbuild";
import { preprocess, compile } from "svelte/compiler";

const here = process.cwd();
const require = createRequire(import.meta.url);
const tabler = require("@iconify-json/tabler/icons.json").icons;

const stubs = {
    LocalUserStore:
        "export const localUserStore={getAuthToken:()=>'owner',getLocalUser:()=>({uuid:'owner'}),isLogged:()=>true, getName:()=> 'Sara'}",
    target: "export function signIn(){};export function openCard(){}",
    CoWebsiteStore:
        "import {readable} from 'svelte/store'; export const coWebsites=readable([]),windowSize=readable({width:innerWidth,height:innerHeight}),coWebsiteManager={},openedByPersonCoWebsite=()=>{},openedFromChat=()=>{}",
    BlackListManager:
        "import {NEVER} from 'rxjs'; export const blackListManager={onBlockStream:NEVER,onUnBlockStream:NEVER,isBlackListed:()=>false}",
    ArtifactCoWebsite: "export class ArtifactCoWebsite {}",
    artifactLinkCard: "export function refreshLinkedArtifactCard(){}",
    openArtifact: "export function openArtifactFromCard(){}",
    EnvironmentVariable: "export const ADMIN_URL='https://test.invalid/'",
    sendTo: "export const mayOfferSendTo=()=>true",
    nearbyPeople: "export const nearbyPeopleNames=()=>undefined",
    codeHighlight: "export const codeKindOfArtifact=()=>'',codeLinesOf=()=>[]",
    textFiles: "export const renderMarkdown=()=>''",
    artifactDownload:
        "export const fileNameOf=()=>'',markdownFile=()=>{},markdownTables=()=>[],saveFile=()=>{},spreadsheetFile=()=>{}",
    ChatSheetStore:
        "import {readable} from 'svelte/store';export const chatOwnSheetHeightStore=readable(0),lowerChatSheet=()=>{}",
    OpenHereSheetStore:
        "import {writable} from 'svelte/store';export const askOpenHereForRoom=()=>{},openHereShareOpenStore=writable(0)",
    mount: "export function dailyPublishing(){}",
    window: "export function showSharingResult(){}",
    ArtifactApi: `
 export class ArtifactRequestError extends Error {}
 export const artifactLink=id=>'https://test.invalid/a/'+id;
 export const fetchArtifactPicture=async(id)=>window.answers[id];
 export const fetchChatArtifacts=async()=>[],fetchYourArtifacts=async()=>({artifacts:[]});
 export const fetchArtifact=async(id)=>window.artifact,fetchArtifactCode=async()=>({}),fetchArtifactVersions=async()=>[];
 export const saveArtifactPicture=async(id,version,chat,edit,locale)=>window.save(id,edit,locale);
 export const publishArtifact=()=>{},unpublishArtifact=()=>{},restoreArtifactVersion=()=>{},shareArtifact=()=>{},payOnArtifact=()=>{},reportArtifactRender=()=>{};
 export const post=async(path,body)=>{
   if(path.endsWith('/panel'))return {teams:[{id:'sunny',name:'Sunny Studio',slug:'sunny',members:4}]};
   if(path==='discover/shelves')return {shelves:window.shelves};
   if(path==='discover/page')return {items:body.shelf==='picks'?[]:window.items,next:null};
   if(path.endsWith('/discover/status'))return {discover:{state:'off',on:false,version:null,shelf:{maker:{state:'none'}}}};
   return {};
 }`,
};
// Named with their folder: more than one file is called "open", "state" or "api".
const byPath = {
    "Artifacts/Discover/open": "export function openDiscover(){}",
    "Artifacts/Share/open":
        "import {writable} from 'svelte/store';export const shareRequest=writable(undefined);export function openSharePanel(){}",
    "Artifacts/Library/state": `
 import {writable} from 'svelte/store';
 export const libraryChanges=writable(0),libraryChanged=()=>{},showLibrary=()=>{},rememberTeam=()=>{},defaultTeam=(teams)=>teams[0];`,
    "Artifacts/Library/api": `
 export const codeOf=(error)=>error?.code,checkCopy=async()=>({action:'add'});
 export const fetchTeams=async()=>({teams:[]}),addCopy=async()=>({}),followCopy=async()=>({}),updateCopy=async()=>({}),withdrawCopy=async()=>({});`,
    "Chat/Bricks/BrickChat": "export const openBrickChat=async()=>{}",
    "Chat/Bricks/MyBricksStore":
        "import {readable} from 'svelte/store';export const myBricksStore=readable([]),loadMyBricks=async()=>{}",
    "Chat/Stores/ComposerWordsStore": "export const putInComposer=()=>{}",
};
const icons =
    "Apps FileText Photo World Search X Dots Flag Star StarFilled AlertTriangle Check Code Copy Download Eye EyeOff History Lock Link Loader Refresh Share User ArrowRight ArrowUpRight ChevronDown ChevronLeft ChevronRight Compass CompassOff DoorExit Key LinkOff PhotoEdit Share2 Sparkles Users Clock UserCheck".split(
        " "
    );
async function component(src, filename) {
    const processed = await preprocess(
        src,
        {
            script: async ({ content, attributes }) =>
                attributes.lang === "ts"
                    ? {
                          code: (
                              await transform(content, {
                                  loader: "ts",
                                  target: "es2020",
                                  tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
                              })
                          ).code,
                      }
                    : undefined,
        },
        { filename }
    );
    const compiled = compile(processed.code, { filename, css: "injected" });
    return { loader: "js", resolveDir: dirname(filename), contents: compiled.js.code };
}
export const bundle = await build({
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
    stdin: {
        resolveDir: here,
        contents: `
 import {writable} from 'svelte/store';
 import {loadedLocales, loadedFormatters} from './src/i18n/i18n-util';
 import {setLocale} from './src/i18n/i18n-svelte';
 import en from './src/i18n/en-US/index';
 import ar from './src/i18n/ar-SA/index';
 import Discover from './src/front/Artifacts/Discover/Discover.svelte';
 import Window from './src/front/Components/Cowebsites/ArtifactCowebsiteComponent.svelte';
 import Chat from './src/front/Artifacts/ArtifactCardView.svelte';
 loadedLocales["ar-SA"]=ar; loadedLocales["en-US"]=en;
 loadedFormatters["ar-SA"]={}; loadedFormatters["en-US"]={};
 setLocale(document.documentElement.lang==="ar"?"ar-SA":"en-US");
 const target=document.querySelector("main");
 if(window.view==="discover")window.samplePage=new Discover({target,props:{visible:true}});
 if(window.view==="chat"){
    for(const item of window.items.slice(0,2)){
      const host=document.createElement("div");host.className="bubble";target.appendChild(host);
      new Chat({target:host,props:{card:{id:item.subjectId,title:item.title,version:1,kind:item.artifactKind,maker:"Brick"}}});
    }
 }
 if(window.view==="share"){
   const {title,kind}=window.artifact.artifact;
   new Window({target,props:{visible:true,actualCowebsite:{artifactId:"sky",version:writable(undefined),summary:writable({title,kind,makerName:"Brick"})}}});
 }
 `,
    },
    plugins: [
        {
            name: "screens",
            setup(build) {
                build.onResolve({ filter: /./ }, (args) => {
                    const key = args.path.split("/").pop();
                    if (key === "@wa-icons" || key === "Icons") return { path: "icons", namespace: "fixture" };
                    if (key.startsWith("fixture-icon-")) return { path: key, namespace: "fixture" };
                    if (!args.path.startsWith(".")) return;
                    const full = resolve(args.resolveDir, args.path).replace(/\.ts$/, "");
                    const named = Object.keys(byPath).find((path) => full.endsWith("/src/front/" + path));
                    if (named) return { path: named, namespace: "fixture" };
                    if (Object.hasOwn(stubs, key)) return { path: key, namespace: "fixture" };
                    if (
                        [
                            "SavedTabs.svelte",
                            "DocumentText.svelte",
                            "TeamCopyBar.svelte",
                            "TeamCopyShare.svelte",
                            "CodeView.svelte",
                            "ArtifactLeftScreen.svelte",
                            "OpenHereCountChip.svelte",
                        ].includes(key)
                    )
                        return { path: "slot.svelte", namespace: "fixture" };
                });
                build.onLoad({ filter: /.*/, namespace: "fixture" }, async ({ path }) => {
                    if (path === "slot.svelte") return component("<slot/>", resolve("slot.svelte"));
                    if (path === "icons")
                        return {
                            contents: icons
                                .map((n) => "export {default as Icon" + n + "} from 'fixture-icon-" + n + "';")
                                .join("\n"),
                            resolveDir: here,
                        };
                    if (path.startsWith("fixture-icon-")) {
                        const name = path
                            .slice(13)
                            .replace(/[A-Z]|[0-9]+/g, (c) => "-" + c.toLowerCase())
                            .slice(1);
                        const svg = tabler[name].body;
                        return component(
                            '<svg viewBox="0 0 24 24" width="1em" height="1em" {...$$restProps} aria-hidden="true">' +
                                svg +
                                "</svg>",
                            resolve(path + ".svelte")
                        );
                    }
                    return { contents: stubs[path] ?? byPath[path], resolveDir: here };
                });
                build.onLoad({ filter: /\.svelte$/ }, async ({ path }) => component(readFileSync(path, "utf8"), path));
                // A component's own stylesheet goes in, so that what it hides and shows is what the app hides and shows
                build.onLoad({ filter: /\.css$/ }, ({ path }) => ({
                    contents: path.startsWith(resolve("src"))
                        ? 'document.head.insertAdjacentHTML("beforeend",' +
                          JSON.stringify("<style>" + readFileSync(path, "utf8") + "</style>") +
                          ")"
                        : "",
                    loader: "js",
                }));
            },
        },
    ],
});
console.log("bundle built", bundle.outputFiles[0].contents.length);
