import type {Session} from './App';

export type SkipTiming={position_ms:number;duration_ms:number};

// A position after seeking or resuming is not elapsed listening time.
export function skipTiming(ms:number,duration:number):SkipTiming|undefined {
  if (Number.isSafeInteger(ms) && Number.isSafeInteger(duration) &&
      ms>=0 && duration>0 && ms<=duration) return {position_ms:ms,duration_ms:duration};
}

export function spotifyTiming(s:Session,live?:{uri:string;ms:number;duration:number},order?:number[]) {
  if (!live || !s.current_id || s.tracks[s.current_id-1]?.spotify_uri!==live.uri) return;
  if (order && order.filter(id=>s.tracks[id-1]?.spotify_uri===live.uri).length!==1) return;
  return skipTiming(live.ms,live.duration);
}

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
