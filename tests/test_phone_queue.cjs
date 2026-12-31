const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('../client/node_modules/typescript');
const fs = require('node:fs');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpile(fs.readFileSync(file, 'utf8'), {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022}), file);
const {apply} = require('../client/phoneQueue.ts');
const {align,selection,skipTiming,spotifyTiming} = require('../client/phonePlayback.ts');
const track = (id, tag) => ({id,title:`Track ${id}`,artist:`Artist ${id}`,spotify_uri:`spotify:track:${id}`,tags:tag ? [`mood_${tag}`] : [],tempo:null,loudness:null,ab_loudness:null,onset_rate:null});
const session = tracks => ({id:'test',title:'test',revision:0,pass_number:1,current_id:null,tracks,manual_queue:[],upcoming:[],direction:'seguir',history:[]});
test('different sessions vary both following tracks within a close mood, even without exact ties',()=>{
  const {replan,restorePlan}=require('../client/phoneQueue.ts');
  for (const local of [false,true]) {
    const tracks=Array.from({length:14},(_,i)=>({
      ...track(i+1,i<7?'sad':'party'),tempo:90+i,
      ...(local && {spotify_uri:undefined}),
    }));
    const first=new Set(),second=new Set(),pairs=new Set();
    for (let j=0;j<48;j++) {
      const s=apply({...session(tracks),id:'visit-'+j},'play',{id:1});
      const [a,b]=s.upcoming;
      first.add(a); second.add(b); pairs.add([a,b].sort().join());
      assert.ok(s.upcoming.slice(0,6).every(id=>id>1 && id<=7));
      assert.equal(new Set(s.upcoming).size,8);
      assert.deepEqual(replan({...s,revision:10}).upcoming,s.upcoming);
      assert.deepEqual(restorePlan({...s,upcoming:s.upcoming.slice(0,2)}).upcoming,s.upcoming);
      const next=apply(s,'finish',{id:1});
      assert.equal(next.current_id,a);
      assert.equal(next.upcoming[0],b);
    }
    assert.ok(first.size>=4 && second.size>=4 && pairs.size>=6);
  }
});
test('genre context does not lock a sparse opening to the only collaborator with missing data',()=>{
  const tracks=Array.from({length:5},(_,i)=>({...track(i+1),artist:i===4?'Other':'Shared',
    genreContext:i===1?undefined:{genres:[i===4?'rock':'pop'],weight:0.3}}));
  const choices=new Set();
  for(let i=0;i<48;i++) {
    const s=apply({...session(tracks),id:'genre-'+i},'play',{id:1});
    choices.add(s.upcoming[0]);
  }
  assert.ok(choices.has(3) && choices.has(4) && !choices.has(5));
});
test('new passes vary sparse ties while manual choices, explicit shuffle and obvious matches stay stable',()=>{
  const tracks=Array.from({length:18},(_,i)=>track(i+1));
  const choices=new Set(),shuffled=new Set();
  let s={...session(tracks),web:true};
  for(let i=0;i<24;i++) {
    s=apply(s,'play',{id:1});
    choices.add(s.upcoming[0]);
    shuffled.add(apply({...s,shuffle:'fixed'},'play',{id:2}).upcoming.join());
    const manual=apply(apply(s,'queue',{id:5}),'queue',{id:6});
    assert.deepEqual(manual.manual_queue,[5,6]);
    assert.ok(!manual.upcoming.some(n=>n===5 || n===6));
    const clear=apply({...session([track(1,'sad'),track(2,'sad'),track(3,'party')]),
      pass_number:s.pass_number},'play',{id:1});
    assert.deepEqual(clear.upcoming,[2,3]);
    s=apply(s,'restart',{});
  }
  assert.ok(choices.size>=5);
  assert.equal(shuffled.size,1);
});
test('energy set at 0:00 stays on for the first choice without starting or filling an idle queue',()=>{
  const tracks=[track(1),track(2,'relaxed'),track(3,'party')];
  const ready=apply({...session(tracks),web:true},'direction',{direction:'calma'});
  assert.equal(ready.current_id,null);
  assert.deepEqual(ready.upcoming,[]);
  const started=apply(ready,'play',{id:1});
  assert.equal(started.direction,'calma');
  assert.deepEqual(started.upcoming,[2,3]);
  assert.equal(apply(started,'play',{id:3}).direction,'seguir');
});
test('language index only resolves an exact recording, even at either boundary',()=>{
  const {trackLanguage}=require('../client/phoneQueue.ts');
  const bytes=Buffer.from('ARAAA2600001esUSAAA2600002en');
  const lang=recording_id=>trackLanguage({...track(1),recording_id},bytes);
  assert.equal(lang('ar-aaa-26-00001'),'es');
  assert.equal(lang('USAAA2600002'),'en');
  for (const code of [null,'ARAAA2600000','ESAAA2600001','USAAA2600003']) assert.equal(lang(code),undefined);
});
test('a language restricts all automatic slots, leaving the current track and manual order intact',()=>{
  const tracks=Array.from({length:30},(_,i)=>({...track(i+1,'sad'),
    language:i===0 || i===4 ? undefined : i%2 ? 'en' : 'es'}));
  let s=apply({...session(tracks),web:true},'play',{id:1});
  const original=s.upcoming;
  const filtered=apply(s,'language',{language:'es'});
  assert.deepEqual(apply(filtered,'language',{}).upcoming,original);
  assert.throws(()=>apply(s,'language',{language:'Spanish'}));
  s=apply(filtered,'queue',{id:2});
  s=apply(s,'queue',{id:5});
  assert.equal(s.current_id,1);
  assert.deepEqual(s.manual_queue,[2,5]);
  s=apply(s,'skip',{id:1});
  assert.equal(s.current_id,2);
  s=apply(s,'finish',{id:2});
  assert.equal(s.current_id,5);
  s=apply(s,'direction',{direction:'calma'});
  s=apply(s,'shuffle',{});
  const seen=new Set();
  do {
    assert.ok(s.upcoming.every(i=>tracks[i-1].language==='es'));
    s=apply(s,seen.size%2?'skip':'finish',{id:s.current_id});
    if (s.current_id) {
      assert.equal(tracks[s.current_id-1].language,'es');
      seen.add(s.current_id);
    }
  } while (s.current_id);
  assert.equal(seen.size,tracks.filter(t=>t.language==='es').length);
  assert.deepEqual(s.upcoming,[]);
  const restarted=apply(apply(s,'restart',{}),'play',{});
  assert.equal(tracks[restarted.current_id-1].language,'es');
  assert.ok(apply(apply(s,'language',{}),'play',{}).current_id);
});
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
test('duplicate recordings can be queued explicitly but never displace another mood', () => {
  const tracks=[track(1,'happy'),track(2,'happy'),track(3,'happy')];
  tracks[0].recording_id=tracks[1].recording_id='USABC1200001';
  let s=apply(session(tracks),'play',{id:1});
  assert.deepEqual(s.upcoming,[3]);
  assert.equal(require('../client/phoneQueue.ts').availableCount(s),2);
  s=apply(s,'queue',{id:2});
  s=apply(s,'skip',{id:1});
  assert.equal(s.current_id,2);
});
test('a long mixed pass excludes repeats across pages, skips, shuffle and old snapshots',()=>{
  const {availableCount,restorePlan}=require('../client/phoneQueue.ts');
  const tracks=Array.from({length:40},(_,i)=>track(i+1,i<4?'sad':'happy'));
  tracks[0].recording_id='USABC1200001';
  tracks[30].recording_id='us-abc-12-00001';
  tracks[31].spotify_uri=tracks[1].spotify_uri;
  let s=apply({...session(tracks),web:true},'play',{id:1});
  s=restorePlan({...s,upcoming:[31,2,32]});
  assert.equal(s.upcoming[0],2);
  assert.ok(!s.upcoming.includes(31) && !s.upcoming.includes(32));
  const played=new Set();
  while(s.current_id) {
    assert.equal(availableCount(s),38-played.size);
    const id=s.current_id;
    const uri=tracks[id-1].spotify_uri;
    assert.ok(!played.has(uri) && id!==31);
    played.add(uri);
    if(played.size===10) s=apply(s,'shuffle',{});
    if(played.size===12) s=apply(s,'direction',{direction:'calma'});
    s=apply(s,played.size%5?'finish':'skip',{id});
  }
  assert.equal(played.size,38);
  assert.equal(availableCount(s),0);
  assert.equal(apply(s,'play',{id:1}).current_id,1);
});
test('depleted mood transitions through the nearest known track, even with an empty saved window',()=>{
  const tracks=[track(1,'sad'),track(2,'sad'),track(3,'party'),track(4),track(5,'relaxed')];
  const {baseline,personalize}=require('../client/emotion.ts');
  for (const t of tracks) t.emotion=personalize(baseline(t));
  let s=apply(session(tracks),'play',{id:1});
  assert.deepEqual(s.upcoming.slice(0,2),[2,5]);
  s=apply(s,'finish',{id:1});
  s=apply({...s,upcoming:[]},'finish',{id:2});
  assert.equal(s.current_id,5);
  assert.deepEqual(s.upcoming.slice().sort(),[3,4]);
});
test('a queued transition can arrive early, but an explicit rewind or pause must not advance', async t=>{
  const {webPlayer}=require('../client/webPlayer.ts');
  const ends=[], submitted=[];
  let player;
  globalThis.Spotify={Player:class {
    constructor(){player=this;this.events={};}
    addListener(event,fn){this.events[event]=fn;}
    async connect(){this.events.ready({device_id:'test'});return true;}
    disconnect(){}
    async getVolume(){return 1;}
    async getCurrentState(){return this.state;}
    async pause(){this.emit(this.state.track_window.current_track.uri,this.state.position,true);}
    async seek(ms){this.emit(this.state.track_window.current_track.uri,ms);}
    emit(uri,position,paused=false){
      this.state={paused,position,duration:180000,track_window:{current_track:{uri},previous_tracks:[]}};
      this.events.player_state_changed(this.state);
    }
  }};
  const tab=webPlayer(async()=>'token',async()=>{},()=>{},(...ev)=>ends.push(ev),
    assert.fail,()=>{},()=>{},async uri=>submitted.push(uri));
  t.after(()=>{tab.close();delete globalThis.Spotify;});
  await tab.play('first');
  player.emit('first',175100);
  await tab.queueNext('first','next');
  await tab.queueNext('first','next');
  player.emit('next',120);
  player.emit('next',140);
  assert.deepEqual(ends,[['next',true]]);
  assert.deepEqual(submitted,['next']);
  assert.equal(player.state.paused,false);
  player.emit('next',179900);
  await tab.seek('next',0);
  player.emit('next',179950);
  await tab.toggle('next');
  assert.equal(player.state.paused,true);
  assert.equal(ends.length,1);
  player.emit('next',179990);
  player.emit('next',50);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(ends,[['next',true],[undefined,true]]);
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
