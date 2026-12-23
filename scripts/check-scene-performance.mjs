import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, release, platform } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { app, nativeImage, screen } from 'electron';

// Inject only during an explicit performance check. No readback or synchronous GPU wait.
function installProbe(resumeDiagnostics) {
  const stage = mikuCheck.stage(), renderer = stage.renderer, gl = renderer.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const curtain = document.querySelector('#curtain canvas');
  const ctx = curtain.getContext('2d');
  let sample, pending = [], raf, fixedPose = false;
  const setCovered = stage.setCovered;
  stage.setCovered = value => {
    if (sample && value !== !!sample.cover.at(-1)?.value) sample.cover.push({ at:performance.now(), value });
    setCovered(value);
  };
  const render = renderer.render, clear = ctx.clearRect, shot = stage.shot, perform = stage.perform;
  let forcedCamera;
  stage.shot = name => shot(forcedCamera ?? name);
  stage.perform = (...args) => fixedPose ? false : perform(...args);
  const orders = new Map();
  stage.scene.traverse(o => { if (o.isMesh) orders.set(o,o.renderOrder); });
  const opaque = o => !Array.isArray(o.material) && !o.material.transparent && o.material.depthWrite && o.material.depthTest;
  function order(mode) {
    if (!['current','original','chair','actor','both'].includes(mode)) throw Error('未知的绘制顺序');
    for (const [o, current] of orders) {
      o.renderOrder = current;
      if (mode === 'current' || !opaque(o)) continue;
      // Reconstruct each ordering independently of the shipped defaults.
      if (['back','seat'].includes(o.userData.part)) o.renderOrder = mode === 'chair' || mode === 'both' ? 1 : 0;
      if (o.isSkinnedMesh && o.material.uniforms?.baseMap && o.material.lights && !o.material.defines?.PMX_ALPHA_CUTOUT) {
        o.renderOrder = mode === 'actor' || mode === 'both' ? -1 : 0;
      }
    }
  }
  function poll() {
    if (!ext) return;
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
    pending = pending.filter(({query, target}) => {
      if (!disjoint && !gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return true;
      if (!disjoint) target.gpu.push(gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(query);
      return false;
    });
  }
  renderer.render = function(...args) {
    const target = sample;
    if (!target) return render.apply(this, args);
    poll();
    const now = performance.now();
    const query = ext && pending.length < 16 ? gl.createQuery() : null;
    if (query) gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
    try { return render.apply(this, args); }
    finally {
      if (query) { gl.endQuery(ext.TIME_ELAPSED_EXT); pending.push({query, target}); }
      target.draws.push(now);
      target.cpu.push(performance.now() - now);
      const {calls, triangles} = renderer.info.render;
      target.calls.push(calls); target.triangles.push(triangles);
      target.programs.push(renderer.info.programs.length);
    }
  };
  ctx.clearRect = function(...args) {
    if (sample) sample.ribbon.push(performance.now());
    return clear.apply(this, args);
  };
  function callback(now) {
    if (sample) sample.raf.push(now);
    if (fixedPose) stage.redraw();
    poll();
    raf = requestAnimationFrame(callback);
  }
  raf = requestAnimationFrame(callback);
  const unlisten = miku.onRoomVisibility(signal => { if (sample) sample.visibility.push({at:performance.now(),...signal}); });
  const mark = (name, detail) => { if (sample) sample.marks?.push({at:performance.now(),name,detail}); };
  const documentVisibility = () => mark('document.visibilitychange',document.visibilityState);
  const resized = () => mark('window.resize',[innerWidth,innerHeight]);
  const instrumented = [];
  if (resumeDiagnostics) {
    document.addEventListener('visibilitychange',documentVisibility);
    window.addEventListener('resize',resized);
    for (const name of ['syncLighting','elapse','resume','setRunHidden','shot']) {
      const method = stage[name];
      instrumented.push([stage,name,method]);
      stage[name] = function(...args) {
        mark(`${name}:start`,args);
        try {
          const result = method.apply(this,args);
          if (result instanceof Promise) return result.finally(()=>mark(`${name}:end`));
          mark(`${name}:end`); return result;
        } catch (error) { mark(`${name}:error`); throw error; }
      };
    }
    for (const name of ['setSize','setPixelRatio']) {
      const method = renderer[name];
      instrumented.push([renderer,name,method]);
      renderer[name] = function(...args) { mark(`renderer.${name}`,args); return method.apply(this,args); };
    }
  }
  window.scenePerf = {
    camera(name) { forcedCamera = name; if (name) shot(name); },
    fixedPose(value) { fixedPose = value; stage.setPlaying(!value); },
    order,
    orderInfo() { return renderer.renderLists.get(stage.scene,0).opaque.map(({object,material,groupOrder,renderOrder}) => ({name:object.name,part:object.userData.part,skinned:!!object.isSkinnedMesh,material:material.name,groupOrder,renderOrder})); },
    programs() {
      const objects = {};
      stage.scene.traverse(o => {
        if (!o.isMesh || Array.isArray(o.material)) return;
        const program = renderer.properties.get(o.material).currentProgram;
        if (program) (objects[program.id] ??= []).push(o.name);
      });
      return renderer.info.programs.map(({id,name}) => ({id,name,objects:objects[id]??[]}));
    },
    fixedShots(modes = ['original','current','chair','actor','both']) {
      const rows = {};
      for (const mode of modes) {
        order(mode); stage.advance(0); rows[mode] = renderer.domElement.toDataURL();
      }
      order('current'); stage.advance(0);
      return rows;
    },
    environment: () => ({
      canvas: [renderer.domElement.width, renderer.domElement.height], window: [innerWidth, innerHeight],
      devicePixelRatio, screen: [screen.width, screen.height], lighting: stage.state().lighting,
      antialias: gl.getContextAttributes().antialias, samples: gl.getParameter(gl.SAMPLES),
      gpu: gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER), timerQuery: !!ext,
      parallelShaderCompile: !!gl.getExtension('KHR_parallel_shader_compile'),
      three: '0.172.0', reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    }),
    start() { sample = {start: performance.now(), draws: [], cpu: [], gpu: [], calls: [], triangles: [], programs: [], raf: [], ribbon: [], cover: [], visibility: []}; if (resumeDiagnostics) Object.assign(sample,{timeOrigin:performance.timeOrigin,marks:[]}); },
    markAction() { sample.actionAt = performance.now(); },
    async stop() {
      const result = sample;
      result.end = performance.now(); sample = undefined;
      // A query may finish a few frames after the sampled interval.
      for (let i = 0; pending.some(item => item.target === result) && i < 20; i++) {
        await new Promise(resolve => setTimeout(resolve, 25)); poll();
      }
      return result;
    },
    dispose() {
      for (const [target,name,method] of instrumented) target[name]=method;
      document.removeEventListener('visibilitychange',documentVisibility);
      window.removeEventListener('resize',resized);
      stage.setCovered = setCovered; unlisten(); cancelAnimationFrame(raf);
      renderer.render = render; ctx.clearRect = clear; stage.shot = shot; stage.perform = perform;
      for (const {query} of pending) gl.deleteQuery(query);
    },
  };
}

function statistics(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b) => a-b);
  const percentile = n => sorted[Math.ceil(sorted.length*n)-1];
  return {median: percentile(.5), p95: percentile(.95), p99: percentile(.99), max: sorted.at(-1)};
}
function timing(times) {
  const intervals = times.slice(1).map((time,i) => time-times[i]);
  const over = ms => intervals.filter(value => value > ms).length;
  return {count: times.length, fps: intervals.length ? 1000*intervals.length/(times.at(-1)-times[0]) : null,
    frameMs: statistics(intervals), over33: over(33.3), over50: over(50), over100: over(100),
    over33Ratio: intervals.length ? over(33.3)/intervals.length : null, over50Ratio: intervals.length ? over(50)/intervals.length : null};
}

export async function checkScenePerformance(window, startup) {
  const page = window.webContents, read = code => page.executeJavaScript(code);
  const click = selector => read(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const output = process.env.MIKU_PERF_OUTPUT;
  if (!output) throw Error('Use npm run perf:scene to set an output directory');
  mkdirSync(output, {recursive: true});
  const quick = process.argv.includes('--quick'), visual = process.argv.includes('--visual');
  const backgroundOnly = process.argv.includes('--background-only'), ribbonOnly = process.argv.includes('--ribbon-only');
  const longOnly = process.argv.includes('--long-only');
  const panelOnly = process.argv.includes('--panel-only');
  const panelLong = process.argv.includes('--panel-long');
  const lighting = process.argv.find(arg => arg.startsWith('--lighting='))?.split('=')[1];
  const hours = {daylight:10, dusk:17, 'night-cel':21};
  if (lighting && !Object.hasOwn(hours, lighting)) throw Error('未知光照时段');
  const actionsOnly = visual && process.argv.includes('--actions-only');
  const small = process.argv.includes('--small'), fixed2k = process.argv.includes('--2k');
  window.show(); window.focus();
  if (small) window.setContentSize(1280,720); else window.maximize();
  await wait(1000);
  if (fixed2k) await read('mikuCheck.stage().setResolution("2k")');
  if (await read('!document.querySelector("#chat").classList.contains("closed")')) await click('#chat-open');
  await wait(2000);
  const startupFrames=await read('window.stopSceneStartup?.()');
  if(startupFrames){
    startup.callbacks=timing(startupFrames.raf);startup.observedDraws=timing(startupFrames.observedDraws);
    startup.roomCallbacks=timing(startupFrames.raf.filter(t=>t>=startupFrames.marks?.room));
    startup.settleCallbacks=timing(startupFrames.raf.filter(t=>t>=startupFrames.marks?.interactive));
    writeFileSync(join(output,'startup-frames.json'),JSON.stringify(startupFrames));
  }
  if (lighting) {
    await read(`Date.prototype.getHours = () => ${hours[lighting]}; mikuCheck.syncLighting()`);
    await wait(500);
  }
  const resumeDiagnostics = !visual && process.argv.includes('--resume-diagnostics');
  await read(`(${installProbe.toString()})(${resumeDiagnostics})`);
  const variant = process.argv.find(arg => arg.startsWith('--order='))?.split('=')[1];
  if (variant) await read(`scenePerf.order(${JSON.stringify(variant)})`);
  const panelFps = process.argv.includes('--panel-30') ? 30 : 60;
  const display = screen.getDisplayMatching(window.getBounds());
  const report = {commit: execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(), date: new Date().toISOString(),
    os: `${platform()} ${release()}`, cpu: cpus()[0]?.model, electron: process.versions.electron,
    display: {size:display.size, scale:display.scaleFactor, frequency:display.displayFrequency ?? null},
    gpuFeatures: app.getGPUFeatureStatus(), quality: fixed2k ? '2k' : 'auto', environment: await read('scenePerf.environment()'),
    startup, conditions: {quick, visual, small, arguments: process.argv.slice(2)}, results: {}};
  const save = () => writeFileSync(join(output,'report.json'), JSON.stringify(report,null,2));
  save();
  const capture = async name => {
    if (!visual) return;
    const state = await read('mikuCheck.scene()');
    writeFileSync(join(output, name+'.png'), (await page.capturePage()).toPNG());
    writeFileSync(join(output, name+'.json'), JSON.stringify(state,null,2));
    if (process.argv.includes('--order-visual') && (['room','chat','panel'].includes(name) || name.startsWith('lighting-'))) {
      const shots = await read('scenePerf.fixedShots()');
      compareShots(name, shots);
      save();
    }
  };
  function compareShots(name, shots) {
    const baseline = nativeImage.createFromDataURL(shots.original).toBitmap();
    report.pixelDifferences ??= {};
    report.pixelDifferences[name] = {};
    for (const [mode, url] of Object.entries(shots)) {
      const image = nativeImage.createFromDataURL(url), pixels = image.toBitmap();
      let changed = 0, largest = 0, peak = null;
      if (pixels.length !== baseline.length) throw Error('画布尺寸不一致');
      const width = image.getSize().width;
      for (let i = 0; i < pixels.length; i += 4) {
        const difference = Math.max(Math.abs(pixels[i]-baseline[i]), Math.abs(pixels[i+1]-baseline[i+1]),
          Math.abs(pixels[i+2]-baseline[i+2]), Math.abs(pixels[i+3]-baseline[i+3]));
        if (difference) changed++;
        if (difference > largest) { largest = difference; peak = [i/4 % width, Math.floor(i/4 / width)]; }
      }
      report.pixelDifferences[name][mode] = {changed, largest, peak, pixels: pixels.length/4};
      writeFileSync(join(output,`${name}-${mode}.png`),image.toPNG());
    }
  }
  const start = () => read('scenePerf.start()');
  const stop = async name => {
    const raw = await read('scenePerf.stop()');
    const result = {three:timing(raw.draws), raf:timing(raw.raf), ribbon:timing(raw.ribbon), cpuMs:statistics(raw.cpu), gpuMs:statistics(raw.gpu),
      gpuSamples:raw.gpu.length, calls:statistics(raw.calls), triangles:statistics(raw.triangles), programs:statistics(raw.programs),
      firstSubmissionMs:raw.draws.length ? raw.draws[0]-raw.start : null, durationMs:raw.end-raw.start,
      state:await read('mikuCheck.scene()'), visibility:raw.visibility, nativeWindow:{minimized:window.isMinimized(),visible:window.isVisible()},
      curtain:await read('document.querySelector("#curtain").open'),
      resources:await read('({...mikuCheck.stage().renderer.info.memory})')};
    if (raw.actionAt !== undefined) {
      result.actionWindows = Object.fromEntries([100,200,400].map(ms => [ms,timing(raw.draws.filter(at => at >= raw.actionAt && at <= raw.actionAt+ms))]));
      result.after400 = timing(raw.draws.filter(at => at >= raw.actionAt+400));
    }
    const visibleSignal = raw.visibility.find(signal => signal.mode === 'visible');
    if (visibleSignal) {
      const visibleDraws = raw.draws.filter(at => at >= visibleSignal.at);
      result.resumeFirstMs = visibleDraws.length ? visibleDraws[0]-visibleSignal.at : null;
      if (!raw.cover.some(edge=>edge.value)) {
        result.resume500 = timing(visibleDraws.filter(at => at <= visibleSignal.at+500));
        const intervals = visibleDraws.slice(1).map((at,i)=>({at:at-visibleSignal.at,ms:at-visibleDraws[i]}));
        result.resume200To250 = intervals.filter(frame=>frame.at>=200 && frame.at<=250);
      }
    }
    // Keep the raw cadence including skipped submissions. Also report the
    // visible tail so the intentional opaque interval isn't mistaken for a stall.
    const reveal = raw.cover.find(edge => !edge.value);
    if (reveal) {
      result.coveredMs = reveal.at - raw.cover[0].at;
      result.visibleThree = timing(raw.draws.filter(at => at >= reveal.at));
    }
    report.results[name]=result;
    writeFileSync(join(output,name+'.json'),JSON.stringify(raw)); save();
    console.log(name, JSON.stringify({fps:result.three.fps, maxMs:result.three.frameMs?.max, draws:result.three.count,
      gpuMs:result.gpuMs?.median, ribbonFps:result.ribbon.fps, camera:result.state.camera.target}));
  };
  // A fast machine must not shorten a route, nor a slow one leave us sampling the wrong pose.
  const arrive = (target, action) => read(`new Promise((resolve,reject)=>{
    const start=performance.now();
    function check(){
      const {camera,action,ready}=mikuCheck.scene();
      if(camera.target===${JSON.stringify(target)} && camera.arrived &&
         (${!action} || (ready && action===${JSON.stringify(action)}))) return resolve(true);
      if(performance.now()-start>15000) return reject(Error('未到达目标镜头或动作：'+camera.target+' / '+action));
      requestAnimationFrame(check);
    }
    check();
  })`);
  async function captureMessage(name) {
    await read('mikuCheck.stage().setPlaying(false); mikuCheck.stage().advance(400)');
    // Capture the composited frame, not the one before advance().
    await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    const visible = await read(`(() => {
      const nodes = document.querySelectorAll('#stage .message-bubble');
      if (nodes.length !== 1) return false;
      const box = nodes[0].getBoundingClientRect(), head = mikuCheck.head();
      return box.width > 0 && box.left >= 0 && box.right <= innerWidth &&
        box.top >= 0 && box.bottom <= innerHeight && (!head || box.right < head.x);
    })()`);
    if (!visible) throw Error(name+' 来信气泡未正常显示或遮住了脸');
    await capture(name);
    await read('mikuCheck.stage().setPlaying(true)');
  }
  const sample = async (name, action, ms = 2200) => {
    if (!visual) await start();
    if (action) await action();
    if (ms) await wait(ms);
    if (!visual) await stop(name);
    if (!visual && ['room','chat','panel-first','panel-second','crt-in'].includes(name)) {
      report.results[name].shaderPrograms = await read('scenePerf.programs()'); save();
    }
    if (visual) for (let i=0;i<40 && !await read('mikuCheck.scene().camera.arrived');i++) await wait(100);
    await capture(name);
  };
  const pressEsc = () => { page.sendInputEvent({type:'keyDown',keyCode:'Escape'}); page.sendInputEvent({type:'keyUp',keyCode:'Escape'}); };
  const diagnostics=!visual && process.argv.includes('--panel-diagnostics');
  const inspector=page.debugger;
  const metrics=async()=>Object.fromEntries((await inspector.sendCommand('Performance.getMetrics')).metrics.map(({name,value})=>[name,value]));
  async function panelSample(name) {
    const before=diagnostics && await metrics();
    const fontCount = () => read("[...document.fonts].filter(f=>f.status==='loaded').length");
    const fonts = diagnostics && await fontCount();
    if (diagnostics) await read(`window.slowPanelFrames = [];
      window.panelObserver = new PerformanceObserver(list => slowPanelFrames.push(...list.getEntries().map(frame=>frame.toJSON())));
      panelObserver.observe({type:'long-animation-frame'})`);
    await sample(name,()=>click('[data-open=settings]'),1300);
    if (diagnostics) {
      const after=await metrics();
      report.results[name].slowFrames = await read('panelObserver.disconnect(); slowPanelFrames');
      report.results[name].fontsLoaded = (await fontCount()) - fonts;
      report.results[name].chromiumMetrics=Object.fromEntries(['LayoutDuration','RecalcStyleDuration','ScriptDuration','TaskDuration','JSHeapUsedSize']
        .map(key=>[key,after[key]-before[key]])); save();
    }
  }
  try {
    if(diagnostics){inspector.attach();await inspector.sendCommand('Performance.enable');}
    const chatVariant = process.argv.find(arg=>arg.startsWith('--chat-variant='))?.split('=')[1];
    if (chatVariant) {
      const effects = {
        full: '', ui: '', scene: '#chat, #vig::after { visibility:hidden!important }',
        bubble: '.message-bubble { display:none!important }',
        shadow: '.message-bubble { filter:none!important }',
        gradient: '#vig::after { visibility:hidden!important }',
        fade: '', focus: '',
        gradientLayer: '#vig::after { will-change:opacity }',
        bubbleLayer: '.message-bubble { will-change:transform,opacity }',
      };
      const variants = chatVariant.split(',');
      if (variants.some(variant => !Object.hasOwn(effects,variant))) throw Error(`Unknown chat variant: ${chatVariant}`);
      await arrive('main','seated-idle');
      const repetitions = Number(process.argv.find(arg=>arg.startsWith('--chat-repeats='))?.split('=')[1] ?? (process.argv.includes('--chat-cold') ? 1 : 3));
      if (!Number.isInteger(repetitions) || repetitions < 1) throw Error('Expected a positive --chat-repeats value');
      for (let round=1;round<=repetitions;round++) {
        for (const variant of variants) {
          await read(`(()=>{document.querySelector('#perf-chat-variant')?.remove();const style=document.createElement('style');style.id='perf-chat-variant';style.textContent=${JSON.stringify(effects[variant])};document.head.append(style)})()`);
          await wait(500);
          await start();
          await read(`(()=>{
            const originalFocus=HTMLElement.prototype.focus, originalAnimate=Element.prototype.animate;
            if (${JSON.stringify(variant)}==='focus') HTMLElement.prototype.focus=function(){};
            if (${JSON.stringify(variant)}==='fade') Element.prototype.animate=function(frames,options){return originalAnimate.call(this,frames,this.matches('#stream,.comp')?{duration:0}:options)};
            scenePerf.markAction();
            try { if (${JSON.stringify(variant)}==='ui') document.querySelector('#chat-open').click(); else mikuCheck.chatTurn(true); }
            finally { HTMLElement.prototype.focus=originalFocus;Element.prototype.animate=originalAnimate; }
          })()`);
          await wait(1000);
          await stop(`chat-${variant}-${round}`);
          await read('mikuCheck.chatTurn(false)');
          await arrive('main','seated-idle');
          if (await read("!!document.querySelector('.message-bubble') || !document.querySelector('#chat').classList.contains('closed')"))
            throw Error('Chat close left visible content or a message bubble');
          await wait(500);
        }
      }
      return;
    }
    if (process.argv.includes('--ribbon-reference') || process.argv.includes('--ribbon-cases')) {
      const { captureRibbonReference, checkRibbonCases } = await import('./check-ribbon-performance.mjs');
      if (process.argv.includes('--ribbon-reference')) await captureRibbonReference(window,output);
      if (process.argv.includes('--ribbon-cases')) await checkRibbonCases(window,output);
      return;
    }
    if (process.argv.includes('--order-matrix')) {
      await read('scenePerf.fixedPose(true)');
      for (const camera of ['main','phone','portrait']) {
        await read(`scenePerf.camera('${camera}')`);
        await arrive(camera);
        for (let round=1;round<=3;round++) {
          const modes=['original','chair','actor','both'];
          for (const mode of [...modes.slice(round-1),...modes.slice(0,round-1)]) {
            await read(`scenePerf.order('${mode}')`); await wait(250);
            await sample(`${camera}-${mode}-${round}`,null,2200);
          }
        }
      }
      await read('scenePerf.order("current");scenePerf.fixedPose(false);scenePerf.camera(null)');
      return;
    }
    if (!actionsOnly) {
      await arrive('main','seated-idle');
      await sample('room', null, 3500);
      report.opaqueOrder = await read('scenePerf.orderInfo()'); save();
    }
    if (!backgroundOnly && !ribbonOnly && !actionsOnly && !longOnly) {
      if (!panelOnly) {
        await sample('chat-in', async () => {
          await read('mikuCheck.chatTurn(true)');
          if (visual) await captureMessage('message');
          await arrive('phone','phone-reading');
          if (visual && await read("!!document.querySelector('.message-bubble')")) throw Error('近景残留消息气泡');
        }, 0);
        await sample('chat', null, 3500);
        await sample('chat-out', async () => { await read('mikuCheck.chatTurn(false)'); await arrive('main','seated-idle'); }, 0);
      }
      await panelSample('panel-first');
      await arrive('portrait');
      await read(`mikuCheck.stage().setMaxFps(${panelFps})`);
      if(panelLong)app.getAppMetrics();
      await sample('panel', null, panelLong?20000:3500);
      if (visual) {
        await read('mikuCheck.stage().popBubble()');
        await captureMessage('message-panel');
      }
      if(panelLong) {
        report.panelProcesses=app.getAppMetrics().map(({type,cpu,memory})=>({type,cpuPercent:cpu.percentCPUUsage,workingSetKB:memory?.workingSetSize}));
        await click('[data-page=general]');
        await wait(600);window.unmaximize();window.setContentSize(1280,720);await wait(700);
        const point=await read(`(()=>{const box=document.querySelector('#ws .pg').getBoundingClientRect();return {x:Math.round(box.x+box.width/2),y:Math.round(box.y+box.height/2)}})()`);
        await sample('panel-scroll-small',async()=>{
          for(let i=0;i<8;i++) {page.sendInputEvent({type:'mouseWheel',...point,deltaX:0,deltaY:-120,canScroll:true});await wait(40);}
        },1600);
        report.panelScroll=await read(`(()=>{const p=document.querySelector('#ws .pg');return {top:p.scrollTop,content:p.scrollHeight,viewport:p.clientHeight}})()`);
        save();window.maximize();await wait(500);
      }
      await read('mikuCheck.stage().setMaxFps(60)');
      await sample('panel-out', () => click('[data-open=settings]'), 1300);
      await panelSample('panel-second');
      await sample('panel-out-second', () => click('[data-open=settings]'), 1300);
      if (panelOnly) return;
      await sample('crt-in', async () => { await read('mikuCheck.openCrt()'); await arrive('crt'); }, 0);
      if (visual && await read("mikuCheck.stage().popBubble(); !!document.querySelector('.message-bubble')"))
        throw Error('终端不应显示消息气泡');
      await sample('crt', null, 2200);
      await sample('crt-out', async () => { await read('mikuCheck.leaveCrt()'); await arrive('main'); }, 0);
      if (visual && !lighting) {
        const original = await read('mikuCheck.scene().lighting');
        for (const [period,hour] of [['daylight',10],['dusk',17],['night-cel',21]]) {
          await read(`(async()=>{const getHours=Date.prototype.getHours;Date.prototype.getHours=()=>${hour};try{await mikuCheck.syncLighting()}finally{Date.prototype.getHours=getHours}})()`);
          await wait(500); await capture('lighting-'+period);
        }
        await read(`(async()=>{const getHours=Date.prototype.getHours;Date.prototype.getHours=()=>${{'daylight':10,'dusk':17,'night-cel':21}[original]};try{await mikuCheck.syncLighting()}finally{Date.prototype.getHours=getHours}})()`);
      }
      if (process.argv.includes('--render-only')) return;
    }
    async function background(name, ms, tray = false, skip = false) {
      const resumeFrames = visual && process.argv.includes('--resume-frames');
      if (resumeFrames) await capture(name+'-before');
      if (!visual) await start();
      if (tray) window.close(); else window.minimize();
      await wait(ms);
      if (!visual) {
        await stop(name+'-hidden');
        const hidden = report.results[name+'-hidden'];
        if (hidden.visibility.some(signal=>signal.mode==='visible')) {
          hidden.interrupted=true; save(); console.warn(name+': visibility changed during hidden sampling');
        }
      }
      if (!visual) await start();
      const nativeTimeline = [];
      const nativeEvents = ['restore','show','focus'].map(event=>[event,()=>nativeTimeline.push({event,epochMs:Date.now()})]);
      if (resumeDiagnostics) for (const [event,listener] of nativeEvents) window.on(event,listener);
      if (tray) window.show(); else window.restore();
      window.focus();
      if (resumeFrames) {
        const restoredAt = performance.now();
        const captures = [];
        for (const offset of [0,100,200,300,500]) {
          await wait(Math.max(0,restoredAt+offset-performance.now()));
          const startMs = performance.now()-restoredAt;
          const state = await read('mikuCheck.scene()');
          const image = await page.capturePage();
          captures.push({offset,startMs,endMs:performance.now()-restoredAt,state,image});
        }
        // PNG encoding can exceed the requested spacing at 2K. Keep it out of
        // the visual sampling interval and record when each capture was requested.
        for (const {offset,state,image} of captures) {
          const label = name+'-after-'+offset+'ms';
          writeFileSync(join(output,label+'.png'),image.toPNG());
          writeFileSync(join(output,label+'.json'),JSON.stringify(state,null,2));
        }
        writeFileSync(join(output,name+'-visual-timeline.json'),JSON.stringify(captures.map(({offset,startMs,endMs})=>({offset,startMs,endMs})),null,2));
      } else if (visual) { await capture(name+'-start'); await wait(700); await capture(name+'-middle'); }
      if (skip) { await wait(500); if (skip==='click') await click('#curtain'); else pressEsc(); }
      await wait(2400);
      if (!visual) await stop(name+'-restore');
      if (resumeDiagnostics) {
        for (const [event,listener] of nativeEvents) window.off(event,listener);
        report.results[name+'-restore'].nativeTimeline=nativeTimeline;
        save();
      }
      await capture(name+'-end');
      if (await read('document.querySelector("#curtain").open')) throw Error(name+': curtain did not close');
      if (!visual && report.results[name+'-hidden'].interrupted) throw Error(name+': 后台采样被打断，请重测');
      if (!visual && ms >= 10000 && tray && !report.results[name+'-restore'].ribbon.count)
        throw Error(name+': 未采集到恢复过渡');
    }
    if (longOnly) { await background('minimize-65s',65000); return; }
    if (!ribbonOnly && !actionsOnly) {
      await background('minimize-3s',3000);
      if (process.argv.includes('--short-resume-only')) return;
      if (!quick) { await background('minimize-30s',30000); await background('minimize-65s',65000); }
    }
    if (!actionsOnly) await background('tray-11s',11000,true);
    if (!actionsOnly && (!quick || visual)) {
      await background('tray-skip',11000,true,'esc');
      await background('tray-click',11000,true,'click');
    }
    if (visual) {
      // Advance the existing performer through legal routes rather than editing the model or its pose.
      const shots = await read(`(() => {
        const stage=mikuCheck.stage(), shots={};
        stage.setActive(false); stage.cancel(); stage.followPhone(false);
        const waitFor=(condition)=>{for(let i=0;i<3000;i++){if(condition())return true;stage.elapse(100)}return false};
        const route=(to)=>{if(!waitFor(()=>stage.state().ready))return false;
          if(stage.state().action===to)return true;
          const edge=stage.routes().find(r=>r.to===to);
          return !!edge && stage.perform(edge.id,false,true) && waitFor(()=>stage.state().action===to && stage.state().ready)};
        function take(name) {
          stage.resume();
          stage.setActive(false);
          const state=stage.state();
          shots[name]=${process.argv.includes('--order-visual')}
            ? {state, pair:scenePerf.fixedShots(['original','current'])}
            : {state, png:stage.renderer.domElement.toDataURL()};
        }
        if(!route('seated-idle')){route('typing');route('seated-idle')}
        if(stage.state().action==='seated-idle')take('seated-idle');
        if(route('typing')){
          take('typing');
          const yawn=stage.routes().find(r=>r.clip==='recline-and-yawn');
          if(yawn && stage.perform(yawn.id,false,true)){
            for(const time of [600,1200,1800,2400,3000]) {
              stage.elapse(600);
              take(time===1800?'yawn':'yawn-'+time);
            }
            waitFor(()=>stage.state().action==='typing' && stage.state().ready);
          }
          if(route('phone-reading'))take('phone-reading');
        }
        stage.resume();return shots;
      })()`);
      for (const key of ['seated-idle','typing','yawn','phone-reading']) {
        if (!shots[key]) throw Error('未采集到动作：'+key);
      }
      for (const [name, shot] of Object.entries(shots)) {
        if (shot.pair) compareShots('action-'+name,shot.pair);
        else writeFileSync(join(output,`action-${name}.png`),nativeImage.createFromDataURL(shot.png).toPNG());
        writeFileSync(join(output,`action-${name}.json`),JSON.stringify(shot.state,null,2));
      }
      save();
    }
  } finally { if(diagnostics && inspector.isAttached())inspector.detach(); await read('scenePerf.dispose()'); save(); }
}
