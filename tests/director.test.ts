import assert from 'node:assert/strict';
import test from 'node:test';
import { Director, openingForDay, roomAction, sleepChance, timing } from '../web/director/director.js';
import { actionRoutes } from '../scene/performance.js';

const base = { workers: 0, companionRunning: false, companionStreaming: false, inputBusy: false, panelOpen: false, hour: 14 };
const ready = (action: string, camera = 'main') => ({ action, ready: true, camera: { target: camera } });
const legal = (action: string, id?: string) => !id || (actionRoutes as Record<string, { id: string }[]>)[action]!.some(edge => edge.id === id);

test('daily greeting is local, changes at five and does not repeat across midnight', () => {
  const start = openingForDay(null, new Date(2026, 11, 31, 16));
  assert.equal(start.action, 'startup-greeting');
  assert.equal(openingForDay(start.day, new Date(2027, 0, 1, 4, 59)).action, 'seated-greeting');
  assert.equal(openingForDay(start.day, new Date(2027, 0, 1, 5)).action, 'startup-greeting');
});

test('a long return uses a silent seated greeting once, following legal exits', () => {
  const director = new Director();
  const halfHour = 30 * 60_000;
  director.returned(halfHour - 1);
  assert.equal(director.step({...base,now:1},ready('seated-idle')).greet, undefined);
  director.returned(halfHour);
  assert.equal(director.step({...base,now:2},ready('handheld-play')).perform, 'handheld-dock/seated-idle');
  const stage = {state:()=>ready('seated-idle'),greet:()=>true,reply:()=>{},followPhone:()=>{}};
  assert.equal(director.direct(stage,{...base,now:3}).greet,true);
  assert.equal(director.step({...base,now:4},{...ready('seated-greeting'), frame:234}).voice,undefined);
  assert.equal(director.step({...base,now:5},ready('seated-idle')).greet,undefined);
});

test('head touch stays local to stable loops and shares one cooldown after release', () => {
  const d = new Director();
  const typing = { ...ready('typing'), camera: {target:'main', arrived:true} };
  const phone = { ...typing, action:'phone-reading', camera: {target:'phone', arrived:true} };
  for (const action of ['seated-idle','handheld-play','typing']) assert.ok(d.canTouch({...typing, action}, 0));
  for (const action of ['chin-rest','sleep-breathing','fall-asleep','startup-greeting','idle-message','phone-reply','future']) {
    assert.equal(d.canTouch({...typing, action}, 0), false);
  }
  for (const change of [{ready:false}, {pending:'phone-pickup'}, {scheduled:{}}, {touching:true},
    {camera:{target:'main',arrived:false}}, {camera:{target:'portrait',arrived:true}}]) {
    assert.equal(d.canTouch({...typing,...change},0),false);
  }
  d.step({...base, now:0, focusing:true}, typing);
  const amounts:number[] = [];
  const stage = { state: () => typing, touch: (value:number) => !!amounts.push(value) };
  assert.ok(d.touch(stage, 0));
  d.step({...base, now:900}, {...typing, touching:true});
  assert.equal(d.touch(stage, 1100),false);
  d.step({...base, now:1200},typing);
  assert.equal(d.touch(stage, 11199),false);
  assert.equal(d.canTouch(phone,11199),false);
  assert.ok(d.touch({...stage, state:()=>phone},11200));
  assert.deepEqual(amounts,[.72,1]);
});

test('visible clips describe what she is doing, not the next camera or animation destination', () => {
  const groups = {
    idle:['seated-idle','idle-message'], busy:['typing','idle-to-typing'], handheld:['handheld-pickup','handheld-play','handheld-message'],
    dozing:['fall-asleep','sleep-breathing'], waking:['sleep-message','wake-up','wake-to-phone'], phone:['phone-reading','phone-reply'],
    thinking:['chin-rest'], listening:['headphone-listen'], yawning:['recline-and-yawn'],
  };
  for (const [action,clips] of Object.entries(groups)) for (const clip of clips) assert.equal(roomAction(clip),action);
  assert.equal(roomAction('unknown'),null);
  assert.equal(roomAction(undefined),null);
});

test('every exit the director picks is a legal exit of the current loop', () => {
  const director = new Director({ random: () => .5 });
  for (const action of Object.keys(actionRoutes)) {
    for (const workers of [0, 1]) for (const userSendAt of [undefined, 1]) {
      const out = director.step({ ...base, now: 10 ** 9, workers, userSendAt }, ready(action));
      assert(legal(action, out.perform), `${action}: ${out.perform}`);
    }
  }
});

test('choosing music owns the CRT shot until the picker closes', () => {
  const director = new Director();
  const music = { ...base, now: 0, choosingMusic: true };
  assert.equal(director.step(music, ready('typing', 'phone')).shot, 'crt');
  assert.equal(director.step(music, ready('typing', 'crt')).shot, undefined);
  assert.equal(director.step({ ...music, choosingMusic: false }, ready('typing', 'crt')).shot, 'main');
});

test('leaving a panel follows the pickup cue even while the hands are still blending', () => {
  const sent = { ...base, userSendAt: 1, now: 1 };
  const d = new Director();
  const pickup = { ...ready('idle-to-phone', 'portrait'), ready: false, phonePushInMs: -3 };
  assert.equal(d.step({ ...sent, panelOpen: true }, pickup).shot, undefined);
  assert.equal(d.step(sent, { ...pickup, phonePushInMs: 850 }).shot, 'phone');
  assert.equal(d.step(sent, { ...pickup, phonePushInMs: 1200 }).shot, 'main');
  assert.equal(d.step({ ...sent, now: 100 }, pickup).shot, 'phone');
  const reading = { ...ready('phone-reading', 'portrait'), ready: false };
  assert.equal(d.step({ ...sent, now: 200 }, reading).shot, 'phone');
  assert.equal(d.step({ ...sent, now: 300, panelOpen: true }, reading).shot, undefined);
  assert.equal(d.step({ ...sent, now: 400, choosingMusic: true }, reading).shot, 'crt');
  assert.equal(d.step({ ...sent, now: 500 }, ready('phone-reading', 'crt')).shot, 'phone');
});

test('closing near putdown skips a short visit to the phone, without dropping an existing close-up early', () => {
  for (const overlay of ['portrait', 'crt']) {
    const d = new Director();
    const sent = { ...base, userSendAt: 1 };
    d.step({ ...sent, now: 1 }, ready('seated-idle'));
    const now = timing.quietChat - 300;
    assert.equal(d.step({ ...sent, now }, ready('phone-reading', overlay)).shot, 'main');
    assert.equal(d.step({ ...sent, now: now + 100 }, ready('phone-reading')).shot, undefined);
    assert.equal(d.step({ ...sent, now: now + 200 }, ready('phone-reading', 'phone')).shot, undefined);
    assert.equal(d.step({ ...sent, now: now + 301 }, ready('phone-reading', 'phone')).shot, 'main');
  }
  // Enough time from main, but not after the extra 1.8 s out of CRT.
  const crt = new Director();
  crt.step({ ...base, userSendAt: 1, now: 1 }, ready('seated-idle'));
  assert.equal(crt.step({ ...base, userSendAt: 1, now: 13400 }, ready('phone-reading', 'crt')).shot, 'main');
  assert.equal(crt.step({ ...base, userSendAt: 1, now: 13500 }, ready('phone-reading')).shot, undefined);
  const d = new Director();
  const sent = { ...base, userSendAt: 1, panelOpen: true };
  d.step({ ...sent, now: 1, companionRunning: true }, ready('phone-reading', 'portrait'));
  d.step({ ...sent, now: 10, workers: 1 }, ready('phone-reading', 'portrait'));
  const close = { ...sent, now: 50, workers: 1, panelOpen: false };
  assert.equal(d.step(close, ready('phone-reading', 'portrait')).shot, 'main');
  assert.equal(d.step({ ...close, now: 150 }, ready('phone-reading')).shot, undefined);
});

test('putting chat away before pickup cancels only the pending close-up until the next send', () => {
  const d = new Director();
  const sent = { ...base, userSendAt: 1, chatOpen: true };
  d.step({ ...sent, now: 1 }, ready('handheld-play'));
  const out = d.step({ ...sent, now: 500, chatOpen: false }, { ...ready('handheld-message'), ready: false });
  assert.equal(out.follow, false);
  assert.equal(out.holdReply, true);
  assert.equal(d.step({ ...sent, now: 12000 }, ready('phone-reading')).shot, undefined);
  assert.equal(d.step({ ...sent, now: 13000, userSendAt: 13000 }, ready('phone-reading')).shot, 'phone');
});

test('returning for the room tour ends the close-up without interrupting the phone action', () => {
  const d = new Director();
  const sent = { ...base, userSendAt: 1, chatOpen: true };
  assert.equal(d.step({ ...sent, now: 1 }, ready('phone-reading')).shot, 'phone');
  const closed = { ...sent, chatOpen: false, returnToRoom: true };
  const out = d.step({ ...closed, now: 200 }, ready('phone-reading', 'phone'));
  assert.equal(out.shot, 'main');
  assert.equal(out.follow, false);
  assert.equal(out.perform, undefined);
  d.step({ ...closed, now: 300 }, ready('phone-reading'));
  assert.equal(d.step({ ...sent, now: 2600 }, ready('phone-reading')).shot, undefined);
});

test('a user message picks up the phone with the close-up; quiet chat puts it down', () => {
  const d = new Director({ random: () => .5 });
  let out = d.step({ ...base, now: 0 }, ready('seated-idle'));
  assert.equal(out.perform, undefined);
  out = d.step({ ...base, now: 1000, userSendAt: 1000 }, ready('seated-idle'));
  assert.deepEqual([out.perform, out.follow, out.quiet], ['idle-message/phone-reading', true, undefined], 'Her message arrives as a bubble');
  out = d.step({ ...base, now: 2000, userSendAt: 1000, companionRunning: true, companionRunId: 'r1', companionSource: 'user', companionStreaming: true }, ready('phone-reading', 'phone'));
  assert.deepEqual([out.perform, out.reply], [undefined, true]);
  out = d.step({ ...base, now: 3000, userSendAt: 1000, companionRunId: 'r1' }, ready('phone-reading', 'phone'));
  assert.equal(out.reply, false);
  out = d.step({ ...base, now: 3000 + timing.quietChat - 1, userSendAt: 1000, companionRunId: 'r1' }, ready('phone-reading', 'phone'));
  assert.equal(out.perform, undefined);
  out = d.step({ ...base, now: 3000 + timing.quietChat, userSendAt: 1000, companionRunId: 'r1' }, ready('phone-reading', 'phone'));
  assert.equal(out.perform, 'phone-putdown/seated-idle');
  assert.equal(out.shot, 'main', 'The close-up pulls back with the phone');
  out = d.step({ ...base, now: 3000 + timing.quietChat + 100, userSendAt: 1000, companionRunId: 'r1' }, { action: 'seated-idle', ready: true, camera: { target: 'phone' } });
  assert.equal(out.shot, 'main', 'A stale close-up returns to the main shot');
});

test('a turn that delegates puts the phone down soon and goes to type; chat during work stays at the computer', () => {
  const d = new Director({ random: () => .5 });
  d.step({ ...base, now: 1, userSendAt: 1 }, ready('typing'));
  d.step({ ...base, now: 100, userSendAt: 1, companionRunning: true, companionRunId: 'r1', companionSource: 'user' }, ready('phone-reading', 'phone'));
  let out = d.step({ ...base, now: 500, userSendAt: 1, companionRunId: 'r1', workers: 1 }, ready('phone-reading', 'phone'));
  assert.equal(out.perform, undefined);
  out = d.step({ ...base, now: 500 + timing.afterDelegation, userSendAt: 1, companionRunId: 'r1', workers: 1 }, ready('phone-reading', 'phone'));
  assert.equal(out.perform, 'phone-putdown/typing');
  out = d.step({ ...base, now: 9000, userSendAt: 9000, workers: 1 }, ready('typing'));
  assert.notEqual(out.perform, 'phone-pickup/phone-reading');
  assert.equal(out.follow, false);
});

test('her own report after the last worker uses the phone without the close-up; a panel keeps the portrait shot', () => {
  const d = new Director({ random: () => .5 });
  let out = d.step({ ...base, now: 0, companionRunning: true, companionRunId: 'n1', companionSource: 'notification' }, ready('typing'));
  assert.deepEqual([out.perform, out.follow, out.quiet], ['phone-pickup/phone-reading', false, true]);
  out = d.step({ ...base, now: 10, companionRunning: true, companionRunId: 'n1', companionSource: 'notification', userSendAt: 10 }, ready('phone-reading'));
  assert.deepEqual([out.follow, out.shot], [true, 'phone']);
  out = d.step({ ...base, now: 20, companionRunning: true, companionRunId: 'n1', companionSource: 'notification', userSendAt: 10, panelOpen: true }, ready('phone-reading', 'phone'));
  assert.deepEqual([out.follow, out.shot], [false, 'portrait']);
  const busy = new Director();
  out = busy.step({ ...base, now: 0, workers: 1, companionRunning: true, companionRunId: 'n2', companionSource: 'notification' }, ready('typing'));
  assert.notEqual(out.perform, 'phone-pickup/phone-reading');
});

test('idle life: seated, then the handheld or a nap for a random while; typing gestures come and go', () => {
  const d = new Director({ random: () => .9 });
  assert.equal(d.step({ ...base, now: 0 }, ready('seated-idle')).perform, undefined);
  const later = timing.idleBeforeActivity[1];
  assert.equal(d.step({ ...base, now: later }, ready('seated-idle')).perform, 'handheld-pickup/handheld-play');
  // Once playing, she keeps playing for the drawn while; the loop is never cut short.
  for (const t of [later + 1, later + 60_000, later + timing.handheld[0] - 1]) {
    assert.equal(d.step({ ...base, now: t }, ready('handheld-play')).perform, undefined, 'handheld ended early');
  }
  assert.equal(d.step({ ...base, now: later + timing.handheld[1] }, ready('handheld-play')).perform, 'handheld-dock/seated-idle');
  assert.equal(d.step({ ...base, now: later + timing.handheld[1] + 1 }, ready('seated-idle')).perform, undefined, 'back to sitting, not straight into another activity');
  const night = new Director({ random: () => .1 });
  night.step({ ...base, now: 0, hour: 1 }, ready('seated-idle'));
  assert.equal(night.step({ ...base, now: later, hour: 1 }, ready('seated-idle')).perform, 'fall-asleep/sleep-breathing');
  assert.equal(night.step({ ...base, now: later + timing.sleep[0] - 1, hour: 1 }, ready('sleep-breathing')).perform, undefined, 'woke early');
  assert(sleepChance(2) > sleepChance(22) && sleepChance(22) > sleepChance(14));
  const typing = new Director({ random: () => 0 });
  assert.equal(typing.step({ ...base, now: 0, workers: 1 }, ready('typing')).perform, undefined);
  assert.equal(typing.step({ ...base, now: timing.gesture[0], workers: 1 }, ready('typing')).perform, 'chin-rest/typing');
  assert.equal(typing.step({ ...base, now: timing.gesture[0] + 1, workers: 1 }, ready('startup-greeting')).perform, undefined);
});

test('her own time types like work and never naps', () => {
  const d = new Director({ random: () => .99 });
  let out = d.step({ ...base, now: 10 ** 9, ownTime: true, hour: 3 }, ready('seated-idle'));
  assert.equal(out.perform, 'typing');
  out = d.step({ ...base, now: 10 ** 9 + 1, ownTime: true, hour: 3 }, ready('sleep-breathing'));
  assert.equal(out.perform, 'wake-up/seated-idle');
});

test('while the user focuses she types the whole phase; a pause lets her sit back', () => {
  const d = new Director({ random: () => .5 });
  let out = d.step({ ...base, now: 0, focusing: true }, ready('seated-idle'));
  assert.equal(out.perform, 'typing');
  out = d.step({ ...base, now: 1, focusing: true }, ready('handheld-play'));
  assert.equal(out.perform, 'handheld-dock/seated-idle', 'Focus starting mid-game puts the handheld away');
  assert.equal(out.herPlay, undefined, 'A game cut short is not a finished session');
  out = d.step({ ...base, now: 2, focusing: true }, ready('sleep-breathing'));
  assert.equal(out.perform, 'wake-up/seated-idle');
  out = d.step({ ...base, now: 3, focusing: false }, ready('typing'));
  assert.equal(out.perform, 'seated-idle', 'Paused or resting: back to idle');
});

test('she picks up the phone herself to reach out: no message bubble from any idle loop', () => {
  for (const action of ['typing', 'seated-idle', 'handheld-play', 'sleep-breathing']) {
    const d = new Director({ random: () => .5 });
    const out = d.step({ ...base, now: 0, companionRunning: true, companionRunId: 'o1', companionSource: 'review', outreach: true }, ready(action));
    assert(out.perform?.endsWith('/phone-reading'), action + ': ' + out.perform);
    assert.equal(out.quiet, true, action);
    assert.equal(out.follow, false, 'No close-up for her own message');
  }
});

test('a ready-made greeting uses the same quiet pickup, thumb track and hold as a generated greeting', () => {
  for (const trigger of ['greeting', 'introduction']) {
    const d = new Director();
    const turn = { ...base, now: 0, companionRunId: 'hello', companionSource: 'review',
      companionTrigger: trigger, outreach: true, companionRunning: trigger === 'greeting' };
    const pickup = d.step(turn, ready('seated-idle'));
    assert.equal(pickup.perform, 'idle-message/phone-reading');
    assert.equal(pickup.quiet, true);
    assert.equal(pickup.follow, false);
    assert.equal(pickup.holdReply, true);
    const writing = d.step({ ...base, now: 3600, revealing: true }, { ...ready('phone-reading'), ready: false });
    assert.equal(writing.reply, true);
    assert.equal(writing.holdReply, true);
    const delivered = d.step({ ...base, now: 4000, revealing: true }, ready('phone-reading'));
    assert.equal(delivered.holdReply, false);
    assert.equal(delivered.shot, undefined);
    assert.equal(d.step({ ...base, now: 4100 }, ready('phone-reading')).reply, false);
    assert.equal(d.step({ ...base, now: 4000 + timing.afterOwn }, ready('phone-reading')).perform, 'phone-putdown/seated-idle');
  }
});

test('a handheld session played through is reported once; one cut short by a message is not', () => {
  const d = new Director({ random: () => .9 });
  let now = 0;
  d.step({ ...base, now }, ready('seated-idle'));
  now += timing.idleBeforeActivity[1] + 1;
  assert.equal(d.step({ ...base, now }, ready('seated-idle')).perform, 'handheld-pickup/handheld-play');
  now += timing.handheld[1] + 1;
  let out = d.step({ ...base, now }, ready('handheld-play'));
  assert.deepEqual([out.perform, out.herPlay], ['handheld-dock/seated-idle', true]);
  out = d.step({ ...base, now: now + 1 }, ready('seated-idle'));
  assert.equal(out.herPlay, undefined);

  const e = new Director({ random: () => .9 });
  now = 0;
  e.step({ ...base, now }, ready('seated-idle'));
  now += timing.idleBeforeActivity[1] + 1;
  e.step({ ...base, now }, ready('seated-idle'));
  out = e.step({ ...base, now: now + 10, userSendAt: now + 10 }, ready('handheld-play'));
  assert.deepEqual([out.perform, out.herPlay], ['handheld-message/phone-reading', undefined]);
});

test('her reply is held until she is reading the phone; no hold while workers keep her typing', () => {
  const d = new Director({ random: () => .5 });
  let out = d.step({ ...base, now: 1, userSendAt: 1 }, ready('seated-idle'));
  assert.equal(out.holdReply, true);
  out = d.step({ ...base, now: 2, userSendAt: 1, companionRunning: true, companionRunId: 'r', companionSource: 'user' }, { action: 'idle-message', ready: false, camera: { target: 'main' } });
  assert.equal(out.holdReply, true);
  out = d.step({ ...base, now: 3, userSendAt: 1, companionRunning: true, companionRunId: 'r', companionSource: 'user' }, ready('phone-reading'));
  assert.equal(out.holdReply, false);
  const e = new Director({ random: () => .5 });
  out = e.step({ ...base, now: 1, userSendAt: 1, workers: 1 }, ready('typing'));
  assert.equal(out.holdReply, false);
});

// 第二轮修订 #14：手机放下的时机从最后一个气泡显示出来算起。
test('the phone stays up while bubbles are still showing, then goes down after the hold for that kind of turn', () => {
  const own = new Director({ random: () => .5 });
  own.step({ ...base, now: 0, companionRunning: true, companionRunId: 'o1', companionSource: 'review', companionTrigger: 'outreach', outreach: true }, ready('seated-idle'));
  own.step({ ...base, now: 1000, companionRunId: 'o1', revealing: true }, ready('phone-reading'));
  let out = own.step({ ...base, now: 9000, companionRunId: 'o1', revealing: true }, ready('phone-reading'));
  assert.equal(out.perform, undefined, 'Still showing her bubbles');
  out = own.step({ ...base, now: 9100, companionRunId: 'o1' }, ready('phone-reading'));
  out = own.step({ ...base, now: 9000 + timing.afterOwn - 1, companionRunId: 'o1' }, ready('phone-reading'));
  assert.equal(out.perform, undefined);
  out = own.step({ ...base, now: 9000 + timing.afterOwn, companionRunId: 'o1' }, ready('phone-reading'));
  assert.equal(out.perform, 'phone-putdown/seated-idle', 'A turn she started: down about 5 s after the last bubble');

  const start = new Director({ random: () => .5 });
  start.step({ ...base, now: 0, companionRunning: true, companionRunId: 'f1', companionSource: 'review', companionTrigger: 'focus-start', outreach: true }, ready('seated-idle'));
  start.step({ ...base, now: 1000, companionRunId: 'f1', focusing: true }, ready('phone-reading'));
  out = start.step({ ...base, now: 1000 + timing.afterFocusStart, companionRunId: 'f1', focusing: true }, ready('phone-reading'));
  assert.equal(out.perform, 'phone-putdown/typing', 'Focus start: down about 2 s after her line, straight to typing');

  const chat = new Director({ random: () => .5 });
  chat.step({ ...base, now: 0, userSendAt: 1 }, ready('seated-idle'));
  chat.step({ ...base, now: 100, userSendAt: 1, companionRunning: true, companionRunId: 'u1', companionSource: 'user' }, ready('phone-reading', 'phone'));
  chat.step({ ...base, now: 200, userSendAt: 1, companionRunId: 'u1' }, ready('phone-reading', 'phone'));
  out = chat.step({ ...base, now: 200 + timing.quietChat - 1, userSendAt: 1, companionRunId: 'u1', inputBusy: true }, ready('phone-reading', 'phone'));
  out = chat.step({ ...base, now: 200 + timing.quietChat + 10, userSendAt: 1, companionRunId: 'u1', inputBusy: true }, ready('phone-reading', 'phone'));
  assert.equal(out.perform, undefined, 'Text in the box keeps the phone up');
  assert(timing.quietChat >= 15_000 && timing.quietChat <= 20_000);
  assert.equal(timing.afterOwn, 5000);
  assert.equal(timing.afterFocusStart, 2000);
  const lastBusy = 200 + timing.quietChat + 10;
  out = chat.step({ ...base, now: lastBusy + timing.quietChat - 1, userSendAt: 1, companionRunId: 'u1' }, ready('phone-reading', 'phone'));
  assert.equal(out.perform, undefined, 'Clearing the draft does not drop the phone early');
  out = chat.step({ ...base, now: lastBusy + timing.quietChat, userSendAt: 1, companionRunId: 'u1' }, ready('phone-reading', 'phone'));
  assert.equal(out.perform, 'phone-putdown/seated-idle');
  assert.equal(out.shot, 'main');
});

// 第二轮修订 #15：她在敲键盘时，用户发消息也不拿手机、不换镜头。
test('a user message while she types (worker, own time or a focus phase) keeps her at the keyboard', () => {
  for (const facts of [{ workers: 1 }, { ownTime: true }, { focusing: true }]) {
    const d = new Director({ random: () => .5 });
    let out = d.step({ ...base, ...facts, now: 0, userSendAt: 1 }, ready('typing'));
    assert.notEqual(out.perform, 'phone-pickup/phone-reading', JSON.stringify(facts));
    out = d.step({ ...base, ...facts, now: 100, userSendAt: 1, companionRunning: true, companionRunId: 'u1', companionSource: 'user', companionStreaming: true }, ready('typing'));
    assert.notEqual(out.perform, 'phone-pickup/phone-reading', JSON.stringify(facts));
    assert.deepEqual([out.follow, out.holdReply, out.shot], [false, false, undefined], 'No close-up, no held reply: ' + JSON.stringify(facts));
  }
  // A rest is not a focus phase: the ordinary rules are back.
  const rest = new Director({ random: () => .5 });
  const out = rest.step({ ...base, pomodoro: true, now: 0, userSendAt: 1 }, ready('seated-idle'));
  assert.equal(out.perform, 'idle-message/phone-reading');
});

// 第二轮修订 #16：番茄钟休息时，闲坐不转去玩掌机和打盹。
test('seated idle in a focus rest never turns into the handheld or a nap', () => {
  const d = new Director({ random: () => .01 });
  let out;
  for (let now = 0; now < 60 * 60_000; now += 30_000) {
    out = d.step({ ...base, pomodoro: true, now, hour: 23 }, ready('seated-idle'));
    assert.equal(out.perform, undefined, 'at ' + now);
  }
  const after = new Director({ random: () => .01 });
  let moved;
  for (let now = 0; now < 60 * 60_000 && !moved; now += 30_000) moved = after.step({ ...base, now, hour: 23 }, ready('seated-idle')).perform;
  assert(moved, 'Outside a focus set the idle life goes on');
});
