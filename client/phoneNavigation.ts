import {useEffect,useRef,useState} from 'react';
import {inApk} from './androidSpotify';

declare global {
  interface Window {dqueueBack?:()=>boolean}
}

const slop=12;
const threshold=144;

export function usePhoneNavigation(refresh:()=>void,back:()=>boolean,busy:boolean) {
  const [pull,setPull]=useState(0);
  const latest=useRef({refresh,back,busy});
  latest.current={refresh,back,busy};
  useEffect(()=>{
    if (!inApk) return;
    let origin:Touch|undefined, distance=0, list:HTMLElement|null=null;
    function cancel() {
      origin=undefined; list=null; distance=0; setPull(0);
    }
    function start(e:TouchEvent) {
      cancel();
      if (latest.current.busy || e.touches.length!==1 || !(e.target instanceof Element)
        || e.target.closest('input,textarea')) return;
      list=e.target.closest('#phone-scroll');
      if (list && list.scrollTop<=0) origin=e.touches[0];
    }
    function move(e:TouchEvent) {
      if (!origin || !list) return;
      if (e.touches.length!==1 || list.scrollTop>0 || latest.current.busy) return cancel();
      const finger=e.touches[0];
      const dy=finger.clientY-origin.clientY, dx=Math.abs(finger.clientX-origin.clientX);
      if (finger.identifier!==origin.identifier || dy<0 || dx>Math.max(slop,dy*0.65)) return cancel();
      if (!distance && dy<slop) return;
      if (!e.cancelable) return cancel();
      e.preventDefault();
      distance=dy;
      setPull(Math.max(0,Math.min(1,(dy-slop)/(threshold-slop))));
    }
    function end(e:TouchEvent) {
      const finger=e.changedTouches[0];
      const trigger=origin && finger?.identifier===origin.identifier && !e.touches.length &&
        distance>=threshold && finger.clientY-origin.clientY>=threshold &&
        !latest.current.busy && list?.isConnected && list.scrollTop<=0;
      cancel();
      if (trigger) latest.current.refresh();
    }
    const styles=document.createElement('style');
    styles.textContent=`
      [role="button"]:focus-visible, input:focus-visible {outline:3px solid #5ae4fa;outline-offset:-3px}
      [role="button"] {touch-action:manipulation}
      #phone-menu {overscroll-behavior:contain}
    `;
    document.head.appendChild(styles);
    window.dqueueBack=()=>{cancel();return latest.current.back();};
    document.addEventListener('visibilitychange',cancel);
    document.addEventListener('touchstart',start,{capture:true,passive:true});
    document.addEventListener('touchmove',move,{capture:true,passive:false});
    document.addEventListener('touchend',end,true);
    document.addEventListener('touchcancel',cancel,true);
    return ()=>{
      styles.remove();
      delete window.dqueueBack;
      document.removeEventListener('visibilitychange',cancel);
      document.removeEventListener('touchstart',start,true);
      document.removeEventListener('touchmove',move,true);
      document.removeEventListener('touchend',end,true);
      document.removeEventListener('touchcancel',cancel,true);
    };
  },[]);
  return pull;
}
