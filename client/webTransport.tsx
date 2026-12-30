import {useEffect,useEffectEvent,useRef,useState,type ReactNode} from 'react';
import Feather from '@expo/vector-icons/Feather';
import type {Clock} from './webPlayer';

export type Repeat='off'|'all'|'one';
type Props={
  title:string;artist:string;cover:ReactNode;playing:boolean;busy:boolean;blocked:boolean;
  current:boolean;canNext:boolean;complete:boolean;shuffle:boolean;repeat:Repeat;
  clock?:Clock;duration:number;level:number;
  play:()=>void;previous:()=>void;next:()=>void;mix:()=>void;loop:()=>void;
  seek:(ms:number)=>void;volume:(level:number)=>void;
};

function stamp(ms:number) {
  const seconds=Math.floor(ms/1000);
  return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
}

export function Timeline({clock,duration,busy,blocked,seek}:Pick<Props,'clock'|'duration'|'busy'|'blocked'|'seek'>) {
  const [now,tick]=useState(()=>performance.now());
  const [drag,setDrag]=useState<number>();
  useEffect(()=>{
    tick(performance.now());
    if (!clock || clock.paused) return;
    const timer=setInterval(()=>tick(performance.now()),250);
    return ()=>clearInterval(timer);
  },[clock]);
  const total=clock?.duration || duration;
  const elapsed=clock ? clock.position+(clock.paused ? 0 : Math.max(0,now-clock.at)) : 0;
  const ms=drag ?? Math.min(total,Math.round(elapsed));
  return <div className="dq-time">
    <span>{stamp(ms)}</span>
    <input aria-label="Posición de reproducción" aria-valuetext={stamp(ms)+' de '+stamp(total)}
      type="range" min={0} max={total} step={1} value={ms}
      style={{backgroundSize:(total?100*ms/total:0)+'% 4px,100% 4px'}}
      disabled={!clock || !total || busy || blocked}
      onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
      onChange={e=>setDrag(e.currentTarget.valueAsNumber)}
      onPointerCancel={()=>setDrag(undefined)}
      onPointerUp={e=>{seek(e.currentTarget.valueAsNumber);setDrag(undefined);}}
      onKeyDown={e=>{
        const delta=e.key==='ArrowLeft'||e.key==='ArrowDown' ? -5000 :
          e.key==='ArrowRight'||e.key==='ArrowUp' ? 5000 : 0;
        if (delta || e.key==='Home' || e.key==='End') {
          e.preventDefault();
          seek(e.key==='Home'?0:e.key==='End'?total:Math.max(0,Math.min(total,ms+delta)));
        }
      }}
      onKeyUp={e=>{if (drag!=null) {seek(e.currentTarget.valueAsNumber);setDrag(undefined);}}}/>
    <span>{stamp(total)}</span>
  </div>;
}

export function WebTransport(p:Props) {
  const audible=useRef(1);
  const controlMedia=useEffectEvent(({action,seekTime}:MediaSessionActionDetails)=>{
    if (p.busy || p.blocked) return;
    if (action==='previoustrack') p.previous();
    if (action==='nexttrack' && p.canNext) p.next();
    if (action==='seekto' && seekTime!=null) p.seek(seekTime*1000);
    if ((action==='play' && !p.playing) || (action==='pause' && p.playing)) p.play();
  });
  useEffect(()=>{
    if (!p.current || !p.clock || !navigator.mediaSession) return;
    const media=navigator.mediaSession;
    media.playbackState=p.playing?'playing':'paused';
    if (typeof MediaMetadata!=='undefined') media.metadata=new MediaMetadata({title:p.title,artist:p.artist});
    const keys:MediaSessionAction[]=['play','pause','nexttrack','previoustrack','seekto'];
    for (const key of keys) {
      try {media.setActionHandler(key,controlMedia);} catch {}
    }
    return ()=>{
      for (const key of keys) {try {media.setActionHandler(key,null);} catch {}}
      media.metadata=null;
      media.playbackState='none';
    };
  },[p.current,p.clock?.uri,p.playing,p.title,p.artist]);
  const repeatLabel=p.repeat==='off'?'Repetir lista':p.repeat==='all'?'Repetir canción':'Desactivar repetición';
  function control(icon:React.ComponentProps<typeof Feather>['name'],name:string,action:()=>void,
    disabled=false,selected?:boolean,main=false) {
    return <button type="button" title={name} aria-label={name} aria-pressed={selected}
      className={main?'dq-play':''} disabled={disabled} onClick={action}>
      <Feather name={icon} size={main?22:18} color="currentColor"/>
      {icon==='repeat' && p.repeat==='one' && <b>1</b>}
    </button>;
  }
  return <div className="dq-bar" role="group" aria-label="Reproductor de DQueue">
    <style>{styles}</style>
    <div className="dq-song">{p.cover}<div><strong>{p.title}</strong><span>{p.artist}</span></div></div>
    <div className="dq-buttons">
      {control('shuffle','Aleatorio',p.mix,p.busy || p.complete,p.shuffle)}
      {control('skip-back','Anterior en DQueue',p.previous,p.busy || !p.current)}
      {control(p.playing?'pause':'play',p.current?(p.playing?'Pausar Spotify':'Reanudar Spotify'):
        p.complete?'Otra pasada':'Reproducir lista',p.play,p.busy,undefined,true)}
      {control('skip-forward','Siguiente en DQueue',p.next,p.busy || !p.canNext)}
      {control('repeat',repeatLabel,p.loop,false,p.repeat!=='off')}
    </div>
    <Timeline key={p.clock?.uri} {...p}/>
    <div className="dq-volume">
      {p.blocked && <span>Control en otro dispositivo</span>}
      {control(p.level?'volume-2':'volume-x',p.level?'Silenciar':'Activar sonido',()=>{
        if (p.level) audible.current=p.level;
        p.volume(p.level?0:audible.current);
      })}
      <input aria-label="Volumen" type="range" min={0} max={100} value={Math.round(p.level*100)}
        style={{backgroundSize:p.level*100+'% 4px,100% 4px'}} onChange={e=>p.volume(e.currentTarget.valueAsNumber/100)}/>
    </div>
  </div>;
}

const styles=`
.dq-bar{display:grid;grid-template-columns:minmax(0,1fr) minmax(300px,44%) minmax(0,1fr);
 grid-template-areas:"song buttons volume" "song time volume";align-items:center;gap:3px 18px;
 color:#f8f8ff;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.dq-song,.dq-buttons,.dq-volume,.dq-time{display:flex;align-items:center;min-width:0}
.dq-song{grid-area:song;gap:12px}.dq-song>div:first-child{flex-shrink:0;border-radius:6px;overflow:hidden}
.dq-song>div:last-child{min-width:0}.dq-song strong,.dq-song span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dq-song span,.dq-volume span{color:#b4bfd7;font-size:13px;margin-top:3px}
.dq-volume{grid-area:volume;justify-content:flex-end;gap:4px}.dq-volume input{width:min(110px,54%)}
.dq-buttons{grid-area:buttons;gap:5px;justify-content:center}
.dq-bar button{display:flex;align-items:center;justify-content:center;position:relative;cursor:pointer;
 width:38px;height:38px;color:#d7deed;background:none;border:0;border-radius:50%;padding:0;flex-shrink:0}
.dq-bar button:hover:not(:disabled){background:#242940;color:white}
.dq-bar button:disabled{opacity:.35;cursor:default}
.dq-bar button[aria-pressed=true]{color:#ff8854}.dq-bar button[aria-pressed=true]::after{
 content:"";width:4px;height:4px;border-radius:50%;background:currentColor;position:absolute;bottom:1px}
.dq-bar b{position:absolute;font-size:10px;background:#101124;right:4px;top:0}
.dq-bar .dq-play{width:44px;height:44px;background:#ff8149;color:#160e17;margin:0 6px}
.dq-bar .dq-play:hover:not(:disabled){background:#ff9b70;color:#100e18}
.dq-time{grid-area:time;gap:10px;font-size:12px;font-variant-numeric:tabular-nums;color:#c5cee2}
.dq-time span{min-width:33px}.dq-time span:first-child{text-align:right}.dq-time input{flex:1}
.dq-bar input{appearance:none;min-width:0;height:20px;cursor:pointer;margin:0;touch-action:none;
 background:linear-gradient(#ff8854,#ff8854) left center no-repeat,linear-gradient(#414966,#414966) left center/100% 4px no-repeat}
.dq-bar input::-webkit-slider-thumb{appearance:none;background:white;width:11px;height:11px;border-radius:50%}
.dq-bar input::-moz-range-thumb{background:white;width:11px;height:11px;border:none;border-radius:50%}
.dq-bar input:disabled{opacity:.5;cursor:default}
.dq-bar :focus-visible{outline:2px solid #5ae4fa;outline-offset:2px}
@media(max-width:760px){
.dq-bar{grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"song volume" "time time" "buttons buttons";gap:2px 8px}
.dq-song{gap:8px}.dq-volume input{width:65px}.dq-volume span{display:none}
.dq-buttons{gap:10px}.dq-bar .dq-play{width:40px;height:40px}}
`;
