const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('../client/node_modules/typescript');
const fs = require('node:fs');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpile(fs.readFileSync(file, 'utf8'), {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022}), file);
const {apply} = require('../client/phoneQueue.ts');
const {align,selection,skipTiming,spotifyTiming} = require('../client/phonePlayback.ts');
const track = (id, tag) => ({id,title:`Track ${id}`,artist:`Artist ${id}`,spotify_uri:`spotify:track:${id}`,tags:tag ? [`mood_${tag}`] : [],tempo:null,loudness:null,ab_loudness:null,onset_rate:null});
const session = tracks => ({id:'test',title:'test',revision:0,pass_number:1,current_id:null,tracks,manual_queue:[],upcoming:[],direction:'seguir',history:[]});
test('skip samples require a known position and an unambiguous current track', () => {
  const s={...session([track(1),track(2)]),current_id:1,upcoming:[2]};
  const live={uri:s.tracks[1].spotify_uri,ms:5000,duration:180000};
  assert.equal(spotifyTiming(s,live),undefined);
  const aligned=align(s,[1,2],live.uri);
  assert.deepEqual(spotifyTiming(aligned,live,[1,2]),{position_ms:5000,duration_ms:180000});
  assert.equal(spotifyTiming(aligned,live,[1,2,2]),undefined);
  assert.equal(spotifyTiming(aligned,undefined),undefined);
  assert.deepEqual(skipTiming(0,180000),{position_ms:0,duration_ms:180000});
  assert.deepEqual(skipTiming(175000,180000),{position_ms:175000,duration_ms:180000});
  for(const ms of [-1,null,undefined,Infinity,NaN,180001]) assert.equal(skipTiming(ms,180000),undefined);
  assert.equal(skipTiming(0,0),undefined);
});
test('private genre aids sparse tracks but cannot create mood, energy, or a personal vote', () => {
  const {refreshTracks,validContext,energy,coverage,neighbors}=require('../client/phoneQueue.ts');
  const tracks=[track(1),track(2),track(3),track(4)];
  for(const t of tracks) {t.recordingKey=String(t.id).repeat(64);t.recording_id='USTST250000'+t.id;}
  const base=session(tracks);
  const alternate=apply(base,'play',{id:1}).upcoming.at(-1);
  const context=Object.fromEntries(tracks.map(t=>[t.recordingKey,{genres:[t.id===1 || t.id===alternate?'rock':'soul'],weight:0.6}]));
  const catalog={patches:new Map(),personal:new Map(),context};
  assert.ok(validContext({version:'f'.repeat(64),items:context}));
  assert.ok(!validContext({version:'f'.repeat(64),items:{[tracks[0].recordingKey]:{genres:['rock'],weight:2}}}));
  const updated=refreshTracks(base,new Uint8Array(),catalog);
  assert.equal(apply(updated,'play',{id:1}).upcoming[0],alternate);
  assert.equal(neighbors(updated,updated.tracks[0]).neighbors[0].id,alternate);
  assert.equal(coverage(updated).with_styles,4);
  assert.ok(updated.tracks.every(t=>energy(t)===null && t.emotion.count===0 && !t.tags.length));
  const cleared=refreshTracks(updated,new Uint8Array(),{...catalog,context:{}});
  assert.equal(coverage(cleared).with_styles,0);
  assert.deepEqual(apply(cleared,'play',{id:1}).upcoming,apply(base,'play',{id:1}).upcoming);
});
test('a live batch may move ahead without proving why previous positions ended', () => {
  const s={...session(Array.from({length:6},(_,i)=>track(i+1))),current_id:1,
    manual_queue:[2],upcoming:[3,4,5,6]};
  const order=selection(s), uri=s.tracks[2].spotify_uri;
  assert.equal(align(s,order,'unrelated'),s);
  assert.equal(align(s,[1,4,3],uri),s);
  assert.equal(align(s,[1,2,3,3],uri),s);
  const next=align(s,order,uri);
  assert.deepEqual(next.history,[{id:1,action:'past'},{id:2,action:'past'}]);
  assert.equal(next.automatic,1);
  assert.deepEqual(selection(next),[3,4,5,6]);
  const replay=apply(next,'play',{id:2});
  assert.equal(replay.current_id,2);
  assert.ok(!replay.history.some(h=>h.id===2));
  assert.equal(apply({...next,shuffle:'old'},'direction',{direction:'calma'}).shuffle,undefined);
});
test('one skip retains a completed reference; repeated skips explore another branch', () => {
  let s=apply(session([track(1,'happy'),track(2,'happy'),track(3,'sad'),track(4,'happy'),
    track(5,'happy'),track(6,'happy'),track(7,'sad')]),'play',{id:1});
  s=apply(s,'finish',{id:1});
  const skipped=s.current_id;
  s=apply(s,'skip',{id:skipped});
  assert.ok(s.tracks[s.current_id-1].tags.includes('mood_happy'));
  assert.ok(!s.upcoming.includes(skipped));
  s=apply(s,'skip',{id:s.current_id});
  s=apply(s,'skip',{id:s.current_id});
  assert.ok(s.tracks[s.current_id-1].tags.includes('mood_sad'));
});
test('manual order is preserved through a skip and a finish clears the temporary signal', () => {
  let s=apply(session([track(1,'happy'),track(2,'happy'),track(3,'sad'),track(4,'sad'),track(5,'happy')]),'play',{id:1});
  s=apply(s,'queue',{id:2}); s=apply(s,'queue',{id:5});
  s=apply(s,'skip',{id:1});
  assert.equal(s.current_id,2); assert.deepEqual(s.manual_queue,[5]);
  s=apply(s,'finish',{id:2});
  assert.equal(s.current_id,5); assert.equal(s.rejected,undefined);
});
test('sparse data keeps every occurrence eligible and consecutive skips progress', () => {
  let s=apply(session(Array.from({length:6},(_,i)=>track(i+1))), 'play',{id:1});
  s=apply(s,'skip',{id:1});
  const second=s.current_id;
  s=apply(s,'skip',{id:second});
  assert.ok(s.current_id && s.current_id!==second && s.current_id!==1);
  assert.equal(new Set([s.current_id,...s.upcoming,...s.history.map(x=>x.id)]).size,6);
});
test('successive skips can change a tied Spotify plan without inventing song features', () => {
  const tracks=Array.from({length:30},(_,i)=>track(i+1));
  let changed=0;
  for (const t of tracks) {
    const opening=apply(session(tracks),'play',{id:t.id});
    const first=apply(opening,'skip',{id:t.id});
    const second=apply(first,'skip',{id:first.current_id});
    if (second.current_id!==first.upcoming[0]) changed++;
    assert.ok(!second.history.some(h=>h.id===second.current_id));
    assert.ok(second.tracks.every(x=>!x.emotion && !x.tags.length));
  }
  assert.ok(changed>0);
});
test('coverage only counts pairs with a shared comparable feature', () => {
  const {coverage}=require('../client/phoneQueue.ts');
  const tracks=[track(1,'happy'),track(2,'sad'),track(3),track(4),track(5)];
  tracks[2].tempo=100; tracks[3].tempo=120;
  const result=coverage(session(tracks));
  assert.equal(result.comparable_pairs,2);
  assert.equal(result.with_comparable_peer,4);
  assert.equal(result.possible_pairs,10);
});
test('Android and web use the same Spotify ordering with sparse metadata', () => {
  const tracks=Array.from({length:10},(_,i)=>track(i+1));
  tracks[1].artist=tracks[0].artist;
  const base=session(tracks);
  const android=apply(base,'play',{id:1});
  const web=apply({...base,web:true},'play',{id:1});
  assert.deepEqual(android.upcoming,web.upcoming);
  assert.deepEqual(apply(android,'skip',{id:1}).upcoming,apply(web,'skip',{id:1}).upcoming);
});
test('recording repetitions yield to comparable alternatives and remain eligible', () => {
  const tracks=[track(1,'happy'),track(2,'happy'),track(3,'happy')];
  tracks[0].recording_id=tracks[1].recording_id='USABC1200001';
  let s=apply(session(tracks),'play',{id:1});
  assert.equal(s.upcoming[0],3);
  assert.ok(s.upcoming.includes(2));
  s=apply(s,'queue',{id:2});
  s=apply(s,'skip',{id:1});
  assert.equal(s.current_id,2);
});
test('explicit dislike redirects sooner without storing a lasting preference', () => {
  const tracks=[track(1,'happy'),track(2,'happy'),track(3,'happy'),track(4,'sad')];
  let s=apply(session(tracks),'play',{id:1});
  s=apply(s,'finish',{id:1});
  const weak=apply(s,'skip',{id:s.current_id});
  const explicit=apply(s,'skip',{id:s.current_id,rating:'dislike'});
  assert.ok(tracks[weak.current_id-1].tags.includes('mood_happy'));
  assert.ok(tracks[explicit.current_id-1].tags.includes('mood_sad'));
  const finished=apply(explicit,'finish',{id:explicit.current_id});
  assert.equal(finished.rejected,undefined);
  const manualId=weak.current_id;
  const queued=apply(s,'queue',{id:manualId});
  assert.equal(apply(queued,'skip',{id:queued.current_id,rating:'dislike'}).current_id,manualId);
});

test('successive provider events consume only confirmed batch positions', () => {
  const {followBatch,seekPosition}=require('../client/phonePlayback.ts');
  const s={...session([track(1),track(2),track(3),track(4)]),current_id:1,manual_queue:[2],upcoming:[3,4]};
  const order=selection(s);
  const second=followBatch(s,order,'spotify:track:2');
  assert.deepEqual(second.order,[2,3,4]);
  const third=followBatch(second.queue,second.order,'spotify:track:3');
  assert.equal(third.queue.current_id,3);
  assert.equal(third.queue.revision,2);
  assert.deepEqual(third.queue.history,[{id:1,action:'past'},{id:2,action:'past'}]);
  assert.equal(followBatch(third.queue,third.order,'spotify:track:3').queue,third.queue);
  assert.equal(followBatch(s,[1,2,2],'spotify:track:2'),undefined);
  assert.equal(followBatch(s,[1,3,2],'spotify:track:2'),undefined);
  assert.equal(followBatch(s,order,'other'),undefined);
  assert.equal(seekPosition(200000,180000),179999);
  assert.equal(seekPosition(-1,180000),0);
  assert.equal(seekPosition(0,0),undefined);
  assert.equal(seekPosition(NaN,180000),undefined);
});
