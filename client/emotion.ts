export type Dimensions={valence?:number; arousal?:number; scores?:Record<string,number>};
export type Evidence={n:number; valence:number; arousal:number; tags:Record<string,number>};
export type Choice={valence:number;arousal:number;tags:string[]}|{reset:true};
export type Observation=Choice & {id:string;key:string};
export type Profile={base:Dimensions; mine:Dimensions; count:number};
export const feelings = [
  ['happy','Alegría'],['relaxed','Calma'],['aggressive','Agresividad'],['sad','Tristeza'],
  ['party','Fiesta'],['nostalgia','Nostalgia'],
] as const;

const anchors:Record<string,[number,number]> = {
  happy:[.9,.68], relaxed:[.67,.13], aggressive:[.27,.94], party:[.82,.91],
  sad:[.14,.28], nostalgia:[.5,.34], melancolía:[.27,.28], euforia:[.94,.96],
};

export function baseline(source:Dimensions & {tags:string[]}):Dimensions {
  const scores={...source.scores};
  for (const tag of source.tags) {
    const name=tag.replace(/^mood_/,'');
    if (Object.hasOwn(anchors,name) && scores[name]==null) scores[name]=1;
  }
  let weight=0,v=0,a=0;
  for (const [tag,score] of Object.entries(scores)) {
    if (!Object.hasOwn(anchors,tag)) continue;
    const w=Math.max(0,score-.5)*2;
    weight+=w;
    v+=w*anchors[tag][0]; a+=w*anchors[tag][1];
  }
  return {valence:source.valence ?? (weight ? v/weight : undefined),
    arousal:source.arousal ?? (weight ? a/weight : undefined),scores};
}

export function accumulate(previous:Evidence|undefined, vote:Choice):Evidence|undefined {
  if ('reset' in vote) return undefined;
  const tags={...previous?.tags};
  for (const tag of vote.tags) tags[tag]=(tags[tag] ?? 0)+1;
  return {n:(previous?.n ?? 0)+1,valence:(previous?.valence ?? 0)+vote.valence,
    arousal:(previous?.arousal ?? 0)+vote.arousal,tags};
}

export function personalize(base:Dimensions,stats?:Evidence):Profile {
  if (!stats?.n) return {base,mine:base,count:0};
  const update=(prior:number|undefined,total:number)=>{
    const strength=prior==null ? 2 : 4;
    const mean=Math.max(.01,Math.min(.99,prior ?? .5));
    return (strength*mean+total)/(strength+4*stats.n);
  };
  const scores={...base.scores};
  for (const [name,count] of Object.entries(stats.tags)) {
    scores[name]=((scores[name] ?? .25)+count)/(1+count);
  }
  return {base,count:stats.n,mine:{scores,valence:update(base.valence,stats.valence),
    arousal:update(base.arousal,stats.arousal)}};
}

export function affectDistance(a?:Dimensions,b?:Dimensions) {
  if (!a || !b) return;
  let sum=0,n=0;
  for (const axis of ['valence','arousal'] as const) {
    if (a[axis]!=null && b[axis]!=null) {sum+=Math.abs(a[axis]-b[axis]); n++;}
  }
  if (!n) return;
  const left=a.scores ?? {},right=b.scores ?? {};
  let overlap=0,total=0;
  for (const name of new Set([...Object.keys(left),...Object.keys(right)])) {
    overlap+=Math.min(left[name] ?? 0,right[name] ?? 0);
    total+=Math.max(left[name] ?? 0,right[name] ?? 0);
  }
  return total && Object.keys(left).length && Object.keys(right).length ?
    .8*sum/n+.2*(1-overlap/total) : sum/n;
}
