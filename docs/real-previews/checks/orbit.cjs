const {chromium} = require(process.cwd()+'/node_modules/playwright-core');
const {pictureDocument,captureSettings,encoded,analyse,fallbackFor,typeset}=require(process.cwd()+'/lib/artifact-picture.ts');
const path=require('node:path'),fs=require('node:fs');
const samples={
 en:['page','<style>body{margin:0;color:#fdf6ce;background:#106856;font:4vh Arial}main{padding:6vh 8vw;background:radial-gradient(ellipse at 93% 75%,#197b65,transparent 55%)}h1{margin:1vh 0 5vh;font:700 14vh Georgia}p{font-size:5vh}div{border-bottom:1px solid #ffffff88;padding:2vh 0;font-size:6vh}b{float:right}aside{font-size:5vh;letter-spacing:.17em;color:#efd18a}</style><main><aside>WILLOW QUAY</aside><h1>Winter menu</h1><p>Served by the water from 4 pm</p><div>Cardamom tea<b>1.250 KD</b></div><div>Honey cake<b>2.000 KD</b></div><div>Rose pudding<b>1.750 KD</b></div></main>'],
 ar:['page','<style>body{margin:0;color:#fff9de;background:#075349;direction:rtl;padding:5vh 8vw;font:6vh Arial}h1{font-size:13vh;color:#ffdb92;margin:0}p{font-size:6vh;margin:2vh 0 5vh}div{display:grid;grid-template-columns:1fr 1fr;gap:2vh}span{background:#ffffff21;padding:4vh 2vw;border-radius:2vh}</style><h1>ليلة الديوانية</h1><p>الخميس، الساعة ٨ مساءً في بيت العائلة</p><div><span>كوت بو ستة</span><span>قهوة وشاي</span><span>الموقع</span><span>سجّل حضورك</span></div>'],
 note:['markdown','# Desert camping list\n\nTwo nights. Pack light.\n\n- Water and a torch\n- Sleeping bag\n- Warm clothes'],
 drawing:['svg','<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 180" width="120" height="180"><path fill="none" stroke="black" d="M5 175L60 5L115 175Z"/></svg>'],
 dark:['app','<body style="background:#08090b;color:#fff"><small>Play</small>'],
 empty:['page','<body></body>'],
 slow:['page','<body><small>Loading</small><script>setTimeout(()=>{document.body.style.background="teal";document.body.innerHTML="<h1 style=font-size:64px>Ready</h1>"},4000)</script>'],
 busy:['page','<body><h1 id="clock"></h1><script>setInterval(()=>clock.textContent=Date.now(),100)</script>'],
 twoD:['app','<canvas width="640" height="384"></canvas><style>body{margin:0;background:#103057}</style><script>let c=document.querySelector("canvas").getContext("2d");c.fillStyle="#8636cb"; c.fillRect(45,55,510,230); c.fillStyle="white"; c.font="68px sans-serif"; c.fillText("Sky flight",125,200)</script>'],
 threeD:['app','<canvas width="640" height="384"></canvas><style>body{margin:0}</style><script>const gl=document.querySelector("canvas").getContext("webgl"); gl.clearColor(.06,.21,.4,1);gl.clear(gl.COLOR_BUFFER_BIT);gl.enable(gl.SCISSOR_TEST);gl.scissor(10,20,325,210); gl.clearColor(.8,.32,.18,1);gl.clear(gl.COLOR_BUFFER_BIT)</script>'],
 redirect:['page','<meta http-equiv="refresh" content="0;url=about:blank">'],
};
(async()=>{
const browser=await chromium.launch({executablePath:process.env.CHROMIUM,args:['--use-angle=swiftshader-webgl','--disable-dev-shm-usage']});
async function capture(id,kind,html,size,retry){
 const cfg=captureSettings(kind,size,retry);
 const page=await browser.newPage({viewport:{width:cfg.width,height:cfg.height},deviceScaleFactor:cfg.deviceScaleFactor});
 const folder=path.resolve(process.env.PREVIEW_OUTPUT || 'tmp-preview-output',id);fs.mkdirSync(folder,{recursive:true});const file=path.join(folder,'index.html');fs.writeFileSync(file,pictureDocument(html,kind));
 try{
  await page.goto('file://'+file);const end=Date.now()+(id==='redirect'?1000:13500);while(!(await page.evaluate(cfg.waitForExpression))){if(Date.now()>end) throw Error('did not settle');await page.waitForTimeout(80)}
  const bytes=await encoded(await page.screenshot({type:'png'}),size);
  const stats=await analyse(bytes),action=fallbackFor(kind,stats,retry);
  console.log({id,size,retry,action,bytes:bytes.length,ratio:stats.fraction.toFixed(4)});
  fs.writeFileSync(path.join(folder,size+(retry?'-retry':'')+(size==='link'?'.jpg':'.webp')),bytes);
  return action;
 }finally{await page.close()}
}
let todo=Object.entries(samples);
try{await Promise.all([0,1].map(async()=>{while(todo.length){const [id,[kind,html]]=todo.shift(); try{
 const action=await capture(id,kind,html,'card',false);
 if (action==='retry')await capture(id,kind,html,'card',true);
 if (['en','ar','note','drawing','twoD','threeD'].includes(id))await capture(id,kind,html,'link',false);
 }catch(e){console.log(id,e.message.slice(0,160));}
}}))}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
