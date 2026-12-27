// Opt-in, billable DeepSeek QA. Only synthetic histories, no private notes or real conversation histories.
// Set MIKU_CHECK_HOME to the credential profile. Optional argument filters case names.
import { readFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PiFactory } from '../src/harness/index.ts';
import { loadConfig } from '../src/config.ts';
import { bookPath } from '../src/model-connections.ts';
import { companionRole, loadCompanionPrompt } from '../src/companion/prompt.ts';
import { firstHello, environmentLine, focusInput, greetingInput, arcadeInput, outreachInput } from '../src/companion/life.ts';

const dataDir = process.env.MIKU_CHECK_HOME;
if (!dataDir) throw Error('Set MIKU_CHECK_HOME to an existing DeepSeek profile (billable)');
const book = JSON.parse(readFileSync(bookPath(dataDir), 'utf8'));
const model = book.presets.deepseek.models[0];
const credential = book.credentials.deepseek?.apiKeyFile;
if (!credential || !model) throw Error('A saved DeepSeek API key and preset model are required');
const dir = mkdtempSync(join(tmpdir(),'miku-outreach-'));
process.env.MIKU_HOME = dir;
const factory = new PiFactory({...loadConfig(dir), model:{provider:'deepseek',model,
  apiKeyFile:resolve(dataDir,credential)}});
const now = new Date(2026,11,19,1,42);
const env = (hour, extra) => environmentLine({now:new Date(2026,11,19,hour,42),here:true,...extra});
const song = {listening:{title:'幽霊東京', artist:'STUDY WITH MIKU',file:'幽霊東京.mp3',playing:true}};
const cases = [];
const add = (name,input,history=[]) => cases.push({name,input,history});
add('intro-followup', env(1,{introduction:firstHello()})+'\n在哦');
for (const hour of [8,14,1]) add('hello-'+hour,greetingInput({environment:env(hour,{occasion:'greeting'}),firstToday:true,awayMs:0}));
for (const hours of [3,24,7]) add('return-'+hours,greetingInput({environment:env(22,{occasion:'greeting'}),firstToday:false,awayMs:hours*3600000}),
  hours===7?['我先出门了','好，我先把那首曲子写完']:[]);
add('chat',outreachInput({environment:env(16,{occasion:'outreach'})}),['刚刚聊了桥和下雨。','嗯，我也喜欢听雨声']);
add('quiet',outreachInput({environment:env(11,{occasion:'outreach'}),unanswered:{sinceMs:7200000,count:2}}));
const item = {kind:'own-time',at:now,summary:'试着用玻璃杯采样做了一首《窗》，最喜欢间奏。成品 studio/window/song.wav',projects:[{name:'window',created:true}]};
add('share',outreachInput({environment:env(13,{occasion:'outreach'}),item}));
add('update',outreachInput({environment:env(17,{occasion:'outreach'}),item:{...item,previous:[item],projects:[{name:'window',created:false,lastMention:now}],
  summary:'《窗》又改了一版，拿掉了间奏，喜欢结尾的留白。studio/window/v2.wav'}}));
for (const who of ['user','her']) for (const gap of [1,500]) {
  const score = n=>({at:now.toISOString(),score:n});
  const you=score(who==='user'?1000+gap:1000),her=score(who==='her'?1000+gap:1000);
  add(who+'-'+gap,arcadeInput(env(19,{occasion:'arcade'}),{who,gameName:'回声突围',you,her,lastYou:you,lastHer:her}));
}
const focus = (node,h=1,extra=song) => focusInput({environment:env(h,{...extra,occasion:'focus'}),node:{workMs:1500000,...node}});
const start=focus({kind:'start'});
const prior=['在哦','在就好。还醒着呀？'];
add('start-music',start,prior);
add('start-day',focus({kind:'start'},9,{}));
add('start-topic',start,['我去拿杯水','好，我等你']);
add('rest',focus({kind:'rest'}));
add('brief-rest',focus({kind:'rest',workMs:120000}));
for (const secs of [12,1200]) add('break-'+secs,focus({kind:'rest',skippedAfterMs:secs*1000}));
function end(reason,seconds,rounds=1) {
  return focus({kind:'end',reason,workedMs:seconds*1000,plannedMs:1500000*rounds,rounds});
}
add('complete',end('elapsed',1500));
add('complete-four',end('elapsed',6000,4));
add('partial',end('elapsed',4000,4));
for (const secs of [12,84,429,1440,5400]) add('end-'+secs,end('end',secs,secs>1500?4:1));
for (const secs of [10,1450]) add('skip-'+secs,end('skip',secs));
add('prior-guess',end('end',429,4),['开始吧','才刚坐下吧，是卡住了还是本来就没打算开始','你在干啥','在弄一首自己的曲子']);
add('repeated',end('end',10),[start,'开始吧',end('end',12),'咦？',start,'又开始啦',end('end',10),'又结束了？',start,'好吧好吧']);
for (const [i,text] of ['你做的这段间奏好好听','还行','你刚才把左右说反了','今天怎么这么安静呀','我还是觉得所有按钮都挤在一行比较好看',
  '没事，刚才就是想戳你一下','这么晚了，陪我专注一会吧','我今天有点难过','我终于把那段一直弹错的曲子弹顺了！','嗯','上一个办法又失败了，你怎么想？','我还是更喜欢你刚才那个版本'].entries())
  add('ordinary-'+i,text,i===1||i===11?['曲子改完了吗','改好了！你听听这段间奏']:[]);
const queue=cases.filter(c=>!process.argv[2]||new RegExp(process.argv[2]).test(c.name));
async function run() {
  while(queue.length){
    const {name,input,history}=queue.shift();
    const cwd = join(dir,name);
    mkdirSync(cwd,{recursive:true});
    const session = await factory.open({id:name,cwd,rolePrompt:companionRole,appendPrompt:loadCompanionPrompt(loadConfig(dir)),
      projectContext:false,model:{provider:'deepseek',id:model},speakingFirst:!name.startsWith('ordinary-') && name!=='intro-followup',
      onEvent(){}});
    try {
      const context = history.map((line,i)=>(i%2?'我':'对方')+'：'+line).join('\n');
      const result=await session.run((context?'此前对话（只作背景）\n'+context+'\n\n':'')+input);
      if (!result.text.trim()) throw Error(name+' empty response');
      console.log(name,model,result.text.replace(/\n+/g,' / '));
    } finally { await session.dispose(); }
  }
}
try { await Promise.all([run(),run()]); } finally { await factory.close(); }
