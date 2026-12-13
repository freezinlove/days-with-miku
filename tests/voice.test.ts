import assert from 'node:assert/strict';
import test from 'node:test';
import { Director } from '../web/director/director.js';
import { VoiceCues } from '../web/director/voice.js';

test('voice follows local frames and does not replay on a held pose, a loop or a skipped cue', () => {
  for (const [action, at, name] of [
    ['startup-greeting',234,'startup'], ['chin-rest',47,'think'], ['fall-asleep',148,'sleepy'],
    ['handheld-play',273,'win'],
  ] as const) {
    const cues = new VoiceCues(() => 0);
    const step = (frame:number) => cues.step({action,frame}, null);
    assert.equal(step(at-1),undefined);
    assert.equal(step(at+2),name);
    assert.equal(step(at+2),undefined);
    assert.equal(step(1),undefined);
    assert.equal(step(at),undefined);
    cues.step({action:'typing',frame:1},null);
    assert.equal(step(at+20),undefined);
  }
  const silent = new VoiceCues(() => .99);
  assert.equal(silent.step({action:'chin-rest',frame:47},null),undefined);
  assert.equal(silent.step({action:'handheld-play',frame:273,pending:'handheld-message'},null),undefined);
});

test('one reaction per phone approach, with a separate welcome only for a return greeting', () => {
  const facts = { now:1000, workers:0, companionRunning:false, companionStreaming:false,
    inputBusy:false, panelOpen:false, hour:12 };
  const pose = (action:string, frame:number) => ({action, frame, ready:false, camera:{target:'main'}});
  for (const [action,frame,voice] of [
    ['idle-to-phone',23,'notice'], ['handheld-message',19,'turn'], ['sleep-message',86,'wake'],
  ] as const) {
    const d = new Director();
    d.voice = new VoiceCues(() => 0);
    const sent = {...facts,userSendAt:1000};
    assert.equal(d.step(sent,pose(action,1)).voice,undefined);
    assert.equal(d.step(sent,pose(action,frame)).voice,voice);
    assert.equal(d.step({...sent,userSendAt:1001},pose(action,frame+1)).voice,undefined);
    assert.equal(d.step(sent,pose('phone-reading',1)).voice,undefined);
  }
  for (const trigger of ['greeting','outreach','focus-start','notification']) {
    const d = new Director();
    d.voice = new VoiceCues(() => 0);
    const auto = {...facts,companionRunning:true,companionRunId:'r',companionSource:trigger==='notification'?'notification':'review',
      companionTrigger:trigger,outreach:trigger!=='notification'};
    assert.equal(d.step(auto,pose('handheld-message',19)).voice,undefined);
    assert.equal(d.step(auto,pose('phone-reading',2)).voice,trigger==='greeting'?'welcome':undefined);
    assert.equal(d.step(auto,pose('phone-reading',3)).voice,undefined);
  }
});
