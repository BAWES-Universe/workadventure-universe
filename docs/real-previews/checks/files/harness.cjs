// Run after npm ci at repo root. Pass path to play, output directory with fixtures, executable path as arguments.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const play=path.resolve(process.argv[2]||'play'), output=path.resolve(process.argv[3]||'file-evidence');
const fixture=path.join(output,'fixtures');
const get=require('node:module').createRequire(path.join(play,'package.json'));
const esbuild=get('esbuild'),compiler=get('svelte/compiler'),ts=get('typescript');
const icons=get('@iconify-json/tabler/icons.json').icons;
const chromium=get('playwright').chromium;
const psd=get('ag-psd');
for(const present of [true,false]) {
 const thumbnailRaw={width:400,height:252,data:fs.readFileSync(path.join(fixture,'Photo.jpg'))};
 const obj=psd.writePsdBuffer({width:400,height:252,imageResources:present?{thumbnailRaw}:{}});
 fs.writeFileSync(path.join(fixture,(present?'Artwork':'Unstored')+'.psd'),obj);
}
const xlsx=get('xlsx');
if(!fs.existsSync(path.join(fixture,'Bakery.xls')))xlsx.writeFile(xlsx.readFile(path.join(fixture,'Bakery.xlsx')),path.join(fixture,'Bakery.xls'));
const entry=`
import DriveTile from './src/front/Chat/Bricks/Drive/DriveTile.svelte';
import ChatCard from './src/front/Chat/Components/Room/Message/ViewableFileCard.svelte';
import {renderFile} from './src/front/FileViewer/preview/render';
import {forgetPreviews} from './src/front/FileViewer/preview/preview';
import {matrixPreview} from './src/front/Chat/Connection/Matrix/MatrixMedia';
import {senderPreview} from './src/front/Chat/Connection/Matrix/MatrixPreview';
import {loadLocale} from './src/i18n/i18n-util.sync';
import {setLocale} from './src/i18n/i18n-svelte';
const mounted=[];
const urls=[];
const files={};
async function load(name){
    if(!files[name]) {
        const response=await fetch('/files/'+encodeURIComponent(name));
        const blob=await response.blob();
        files[name]=new File([blob],name,{type:blob.type});
    }
    return files[name];
}
window.inspectFile=async(name)=>renderFile(await load(name));
window.inspectSend=async(name)=>{
    let received=null;
    let ciphertext;
    const room={hasEncryptionStateEvent:()=>true,client:{uploadContent:async(blob)=>{
        received={size:blob.size,mime:blob.type};
        ciphertext=blob;
        return {content_uri:"mxc://matrix.test/object"};
    }}};
    const result=await senderPreview(room,await load(name),()=>false);
    let decoded=false;
    if(result?.thumbnail_file && ciphertext) {
        const href=URL.createObjectURL(ciphertext);
        try {
            const raster=await matrixPreview({getAccessToken:()=>'fixture',mxcUrlToHttp:()=>href},result.thumbnail_file,new AbortController().signal);
            decoded=!!raster?.startsWith('data:image/jpeg;base64,');
        }finally{URL.revokeObjectURL(href);}
    }
    return {received,fields:Object.keys(result||{}),decoded};
};
let shifts=0;new PerformanceObserver(list=>{for(const shift of list.getEntries())shifts+=shift.value}).observe({type:"layout-shift",buffered:true});
window.shift=()=>shifts;
window.draw=async(items,lang,mode)=>{
    const ar=lang==='ar-SA';
    document.documentElement.dir=ar?'rtl':'ltr';document.documentElement.lang=lang;
    loadLocale(lang);setLocale(lang);
    const target=document.querySelector('main');
    document.querySelector('h1').textContent=mode==='drive'?(ar?'ملفاتك':'Drive'):(ar?'ملفات المحادثة':'Chat files');
    target.className=mode==='drive'?'drv-grid':'chat';
    for(const name of items) {
        const file=await load(name);
        const href=URL.createObjectURL(file);urls.push(href);
        const line=file.size>1024?Math.ceil(file.size/1024)+' KB':file.size+' B';
        const component=mode==='drive'?new DriveTile({target,props:{name,line,href,sizeBytes:file.size}}):new ChatCard({target,props:{name,url:href,size:file.size}});
        mounted.push(component);
    }
};
window.clearAll=()=>{for(const comp of mounted)comp.$destroy();mounted.length=0;for(const url of urls)URL.revokeObjectURL(url);urls.length=0;forgetPreviews();shifts=0;};
`;
async function build(){
const options={generate:'dom',css:'injected'};
const plugins=[{name:'local',setup(build){
    build.onResolve({filter:/^@wa-icons$|BotApiService$|EnvironmentVariable$|availableActions$|openFileViewer$/},args=>({path:args.path,namespace:'stub'}));
    build.onLoad({filter:/.*/,namespace:'stub'},args=>{
        const contents=args.path==='@wa-icons'?['Download','Folder','Dots','File'].map(icon=>'export {default as Icon'+icon+'} from "icon:'+icon.toLowerCase()+'";').join('\n'):
        'import {readable} from "svelte/store";export const openFileViewerKeys=readable(new Set()),openChatFileInViewer=()=>{},openChatFileInNewTab=()=>{},saveMessageFiles=()=>Promise.resolve(),UPLOADER_URL="",botApiService={filePreview(){throw Error("Offline preview");}};';
        return {contents,resolveDir:play}
    });
    build.onResolve({filter:/^icon:/},args=>({path:args.path.slice(5),namespace:'icon'}));
    build.onLoad({filter:/.*/,namespace:'icon'},args=>({contents:compiler.compile('<svg width="18" height="18" viewBox="0 0 24 24">'+icons[args.path].body+'</svg>',options).js.code,resolveDir:play}));
    build.onLoad({filter:/\.svelte$/},async args=>{
        const markup=await compiler.preprocess(fs.readFileSync(args.path,'utf8'),{script({content,attributes}){return attributes.lang==='ts'?{code:ts.transpileModule(content,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,verbatimModuleSyntax:true}}).outputText}:undefined}},{filename:args.path});
        return {contents:compiler.compile(markup.code,{filename:args.path,...options}).js.code,resolveDir:path.dirname(args.path)};
    });
}}];
const bundle=await esbuild.build({stdin:{contents:entry,resolveDir:play},bundle:true,plugins,write:false,format:'iife',target:'es2022',define:{'process.env.NODE_ENV':'"production"'}});
const css=(await get('postcss')([get('tailwindcss')({content:[path.join(play,'src/front/Chat/Components/Room/Message/ViewableFileCard.svelte')]})]).process('@tailwind base; @tailwind utilities;',{from:undefined})).css;
const styles=css+fs.readFileSync(path.join(play,'src/front/Chat/Bricks/Drive/Drive.css'),'utf8')+`
body{background:#16131f;color:#f5f1fc;font:15px/1.4 system-ui,sans-serif;margin:0}
section{margin:0 auto;max-width:1180px;padding:22px}
main.chat{display:grid;grid-template-columns:repeat(auto-fit,minmax(264px,1fr));gap:18px;justify-items:center}
h1{margin:0 0 18px;font-size:22px;font-weight:650}
@media(min-width:900px){.drv-grid{grid-template-columns:repeat(4,minmax(0,1fr));gap:22px 16px}}
@media(max-width:460px){section{padding:14px}.drv-grid{gap:18px 10px}}
`;
const html='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+styles+'</style></head><body><section><h1>Drive</h1><main></main></section><script src="/bundle.js"></script></body></html>';
return {html,js:bundle.outputFiles[0].contents};
}
(async()=>{
const assets=await build();
const pdf=path.resolve(path.dirname(get.resolve('pdfjs-dist/package.json')));
const server=http.createServer((req,res)=>{
    const url=decodeURIComponent(req.url.split('?')[0]);
    if(url==='/') {res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(assets.html);}
    if(url==='/bundle.js'){res.setHeader('Content-Type','application/javascript');return res.end(assets.js);}
    if(url.startsWith('/files/') && !url.slice(7).includes('/')) {
        const file=path.join(fixture,path.basename(url));
        res.setHeader('Content-Type',url.endsWith('.mp4')?'video/mp4':'application/octet-stream');
        return res.end(fs.readFileSync(file));
    }
    if(url.startsWith('/static/pdfjs/') && !url.includes('..')) {
        const name=url.slice(14);
        const file=path.join(pdf,name.includes('/')?'':name.includes('viewer')?'legacy/web':'legacy/build',name);
        if(fs.existsSync(file)){res.setHeader('Content-Type',file.endsWith('.mjs')?'application/javascript':file.endsWith('.css')?'text/css':'application/octet-stream');return res.end(fs.readFileSync(file));}
    }
    res.writeHead(404);res.end();
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const host='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:process.argv[4],args:['--no-sandbox','--disable-dev-shm-usage','--use-angle=swiftshader-webgl']});
try {
const page=await browser.newPage({viewport:{width:1440,height:960}});
const outside=[];
page.on('pageerror',e=>console.error('browser:',e.message));
page.on('console',msg=>{if(msg.type()==='error'||msg.type()==='warning')console.error('console:',msg.text().slice(0,200));});
await page.route('**/*',route=>{
    const url=route.request().url();
    if(url.startsWith(host+'/')||url.startsWith('blob:')||url.startsWith('data:'))return route.continue();
    outside.push(url);return route.abort();
});
await page.goto(host);
const all=process.env.SCENES_ONLY?[]:fs.readdirSync(fixture).filter(file=>!file.startsWith('.'));
const results={};
for(const name of all){
    const answer=await page.evaluate(n=>window.inspectFile(n),name);
    const {picture,cover,...rest}=answer;
    results[name]={...rest,bytes:picture?Buffer.from(picture.split(',')[1],'base64').length:0,cover:!!cover};
    console.log(name,results[name]);
    if(picture)fs.writeFileSync(path.join(output,name+'.jpg'),Buffer.from(picture.split(',')[1],'base64'));
}
const sends={};
for(const name of all)sends[name]=await page.evaluate(n=>window.inspectSend(n),name);
if(process.env.FILES_ONLY) {
  fs.writeFileSync(path.join(output,'files-only.json'),JSON.stringify({results,sends,outside},null,2));
  return;
}
const grid=['Catering agreement.docx','Winter opening.pptx','Bakery.xlsx','Menu.pdf','Stage.mp4','Sample.mp3','Photo.jpg','Pictures.zip','Lantern.obj','Lantern.ts','Notes.md','Meeting.ics'];
const chat=['Catering agreement.docx','Winter opening.pptx','Pictures.zip','Bakery.xlsx','Locked.pdf','Empty.txt','Broken.pdf','Wrong.png'];
for(const width of [390,1440]) for(const lang of ['en-US','ar-SA']) for(const mode of ['drive','chat']){
    console.log('scene',width,lang,mode);
    await page.setViewportSize({width,height:width===390?844:960});
    await page.evaluate(([items,lang,mode])=>window.draw(items,lang,mode),[mode==='drive'?grid:chat,lang,mode]);
    await page.evaluate(async()=>{for(let top=0;top<document.body.scrollHeight;top+=500){scrollTo(0,top);await new Promise(resolve=>setTimeout(resolve,350));}});
    await page.waitForTimeout(650);
    await page.evaluate(()=>scrollTo(0,0));
    await page.waitForTimeout(120);
    await page.screenshot({path:path.join(output,mode+'-'+width+'-'+lang+'.png'),fullPage:true});
    await page.evaluate(()=>window.clearAll());
    if(mode==='chat')await page.reload();
}
if(process.env.SCENES_ONLY)return;
console.log('stress');
const cdp=await page.context().newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});
await page.setViewportSize({width:390,height:844});
await cdp.send('HeapProfiler.collectGarbage');
const before=(await cdp.send('Runtime.getHeapUsage')).usedSize;
await page.evaluate(items=>window.draw(items,'en-US','chat'),Array.from({length:50},(_,i)=>chat[i%4]));
const stress=await page.evaluate(async()=>{
    const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    const heights=()=>Array.from(document.querySelectorAll('[data-testid="fileCard"]')).map(node=>node.offsetHeight);
    const initial=heights();
    await wait(200);const shifts=window.shift();
    const times=[];let last=performance.now(),done=false;
    function measure(now){if(!done){times.push(now-last);last=now;requestAnimationFrame(measure);}}
    requestAnimationFrame(measure);
    for(let top=0;top<document.body.scrollHeight;top+=450){scrollTo(0,top);await wait(340);}
    await wait(800);done=true;
    return {count:initial.length,changedHeights:heights().filter((h,i)=>h!==initial[i]).length,ready:document.querySelectorAll('[data-testid="filePreview"] img').length,layoutShift:window.shift()-shifts,p95frame:times.sort((a,b)=>a-b)[Math.floor(.95*times.length)]};
});
stress.peak=(await cdp.send('Runtime.getHeapUsage')).usedSize;stress.before=before;
await page.evaluate(()=>window.clearAll());
await page.waitForTimeout(2000);await cdp.send('HeapProfiler.collectGarbage');
stress.after=(await cdp.send('Runtime.getHeapUsage')).usedSize;
console.log({outside,stress});
fs.writeFileSync(path.join(output,'observations.json'),JSON.stringify({results,sends,outside,stress},null,2));
}finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exit(1);});
