import type {Session} from './App';

export function selection(s:Session) {
  return s.current_id ? [s.current_id,...s.manual_queue,...s.upcoming].slice(0,40) : [];
}

// Spotify can move through a submitted batch while Android is in the background.
// Keep unknown transitions distinct from completion, skips and deliberate choices.
export function align(s:Session,submitted:number[],uri:string):Session {
  const positions=selection(s);
  const index=positions.findIndex(id=>s.tracks[id-1].spotify_uri===uri);
  if (index<=0 || positions.slice(0,index+1).some((id,i)=>submitted[i]!==id) ||
      submitted.filter(id=>s.tracks[id-1]?.spotify_uri===uri).length!==1) return s;
  const consumed=new Set(positions.slice(0,index+1));
  return {...s,current_id:positions[index],
    history:[...s.history,...positions.slice(0,index).map(id=>({id,action:'past'}))],
    manual_queue:s.manual_queue.filter(id=>!consumed.has(id)),
    upcoming:s.upcoming.filter(id=>!consumed.has(id)),
    automatic:(s.automatic ?? 0)+Math.max(0,index-s.manual_queue.length),
    rejected:undefined,skips:0};
}
