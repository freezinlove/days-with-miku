// A player always owns the same IPC slot. Only a playing (or deliberately
// paused and ready) candidate can replace the audible player.
export function musicBuffer(api, bind, create = () => new Audio()) {
  const slots=Array(4).fill(null), players=[], ahead=[];
  let active, candidate, recent, expiry;
  function player(id) {
    if (!players[id]) {
      players[id]=create();
      bind(players[id]);
    }
    return players[id];
  }
  function release(plan) {
    if (!plan || slots[plan.id]!==plan) return;
    slots[plan.id]=null;
    if (plan===recent) { clearTimeout(expiry); recent=undefined; }
    if (plan===candidate) candidate=undefined;
    if (plan===active) active=undefined;
    if (ahead.includes(plan)) ahead.splice(ahead.indexOf(plan),1);
    void api.cancelPrepare?.(plan.id,plan.request)?.catch(()=>{});
    const el=plan.player;
    el.pause();
    el.removeAttribute('src');
    el.load();
  }
  function discard() { for (const plan of [...ahead]) release(plan); }
  function reserve(folder,file,preload,preferred) {
    const id=preferred ?? slots.findIndex((s,i)=>!s && (!preload || active || candidate || i!==0));
    if (id<0) return;
    const plan=slots[id]={id,folder,file,request:crypto.randomUUID(),player:player(id)};
    plan.loading=api.prepare(folder,file,id,plan.request,preload).catch(()=>({error:'network'})).then(result=>{
      if (slots[id]!==plan) return {error:'changed'};
      plan.loading=undefined;
      if (result.src && ahead.includes(plan)) {
        plan.player.preload='auto';
        plan.player.src=result.src;
      }
      return result;
    });
    return plan;
  }
  function preload(folder,file) {
    if (ahead.length>=2 || ahead.some(p=>p.folder===folder && p.file===file)) return;
    const plan=reserve(folder,file,true);
    if (!plan) return;
    ahead.push(plan);
    return plan.loading;
  }
  function take(folder,file) {
    release(candidate);
    const matches=p=>p && p.folder===folder && p.file===file;
    let plan=ahead.find(matches), returning=false;
    if (plan) {
      if (plan===ahead[0]) ahead.shift();
      else { ahead.splice(ahead.indexOf(plan),1); discard(); }
    } else {
      discard();
      if (matches(recent)) {
        plan=recent;
        returning=true;
        recent=undefined;
        clearTimeout(expiry);
      }
    }
    if (plan && !plan.loading && (!plan.player.hasAttribute('src') || plan.player.error)) {
      release(plan);
      plan=reserve(folder,file,false,plan.id);
    }
    candidate=plan ?? reserve(folder,file,false);
    return candidate.loading ?? {buffered:true,returning};
  }
  function commit() {
    if (!candidate) return;
    const old=active;
    active=candidate;
    candidate=undefined;
    if (old) {
      release(recent);
      if (old.player.error || old.player.ended || (old.file===active.file && old.folder===active.folder)) release(old);
      else {
        recent=old;
        expiry=setTimeout(()=>release(old),30000);
      }
    }
    return recent?.player;
  }
  player(0);
  return {
    get player(){ return active?.player ?? candidate?.player ?? players[0]; },
    get active(){ return active; },
    get incoming(){ return candidate?.player; },
    get queued(){ return ahead; },
    // Consume each shuffle choice once even if playback is deferred.
    nextShuffle(current) {
      const plan=ahead.find(p=>!p.chosen && p.file!==current);
      if (plan) plan.chosen=true;
      return plan?.file;
    },
    discard, take, preload, commit,
    cancel(){release(candidate);},
    forget(test){for (const p of slots) if (p && test(p)) release(p);},
    reset(){for (const p of slots) release(p);},
  };
}
