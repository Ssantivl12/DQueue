export const colors=[
  ['Rosa','#180f31','#812069','#ff5594','#ffad86'],
  ['Naranja','#080e36','#1038ba','#1dccef','#ff6226'],
  ['Cielo','#101449','#335dd3','#59cbff','#d9fff4'],
  ['Menta','#042037','#007b87','#52efb5','#f6ed95'],
  ['Lila','#180e43','#6031ba','#bf91ff','#ff82ae'],
  ['Amarillo','#361434','#b43d39','#ff9d1d','#ffe475'],
  ['Cian','#061336','#1449a3','#00eedb','#e0ff64'],
  ['Coral','#290e2b','#a02050','#ff5948','#ffcb99'],
  ['Lima','#07282d','#258555','#bfe83e','#fff5a1'],
  ['Azul','#080928','#2835ca','#168dff','#aeafff'],
  ['Orquídea','#20144c','#7620aa','#f556d7','#77dedc'],
  ['Arena','#321e33','#a5513e','#df9d69','#ffebbc'],
] as const;

export const shapes=['Corazón','Órbita','Dunas','Cumbres','Flor','Espiral',
  'Islas','Pliegues','Cañón','Estanque','Vórtice','Delta'];

const {sin,cos,abs,hypot,atan2,sqrt,min,max}=Math;
const side=176;
const reliefs=new Map<number,Uint8Array>();
const bands=[0,0,0,1,1,1,2,2,3,3,3,2,1,1,0,0,0,2,2,3,3,3,1,1];

function contour(shape:number,x:number,y:number) {
  const r=hypot(x,y), a=atan2(y,x);
  switch(shape) {
    case 0: return hypot(x*1.06,y*1.16+.75*sqrt(abs(x)+.01)-.27);
    case 1: return r*(1+.055*sin(6*a+.7)+.03*sin(11*a))+.09*x;
    case 2: return .9+.55*y+.19*sin(3*x+1.6*y)+.07*sin(5*x-2*y);
    case 3: return .86-.54*y-.49*abs(x+.14)+.068*sin(8*x+2*y);
    case 4: return r*(1+.22*cos(5*a+1.3*r)+.05*sin(10*a));
    case 5: return .42+1.22*hypot(x+.27,y-.17)+atan2(y-.17,x+.27)/Math.PI;
    case 6: return min(hypot(x-.48,y+.5),hypot(x+.44,y-.44))+.12*sin(3*x+2*y);
    case 7: return .83+.47*x+.35*y+.19*sin(4*y-2*x);
    case 8: return .13+abs(x+.23*sin(3.8*y)+.25*y);
    case 9: return hypot(x*.74,y*1.22)+.08*sin(5*x+2*y);
    case 10: return r*(1+.29*sin(3*a+4*r));
    default: return .87+.44*y-.36*x+.13*sin(5*x+5*y);
  }
}

function relief(shape:number) {
  const cached=reliefs.get(shape);
  if (cached) return cached;
  const map=new Uint8Array(side*side*2);
  let seed=shape+97;
  function noise() {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return seed/4294967296-.5;
  }
  for (let p=0;p<side*side;p++) {
    const x=2*(p%side)/side-1,y=2*Math.floor(p/side)/side-1;
    const u=x+.033*sin(5*y+3*x)+.013*sin(16*y-9*x);
    const v=y+.033*cos(6*x-2*y)+.01*sin(19*x+10*y);
    const height=contour(shape,u,v)*12+.085*sin(26*x+18*y)+.044*sin(48*y-29*x)+.09*noise();
    const layer=Math.floor(height), t=height-layer;
    const shadow=.5*Math.exp(-7*t)+.13*Math.exp(-2*t);
    const edge=.24*Math.exp(-22*(1-t));
    const grain=.17*noise()+.08*noise()+.035*sin(90*x+15*y);
    const light=1-shadow+edge+grain-.07*(x+y)+.055*sin(layer*3.7);
    map[p*2]=bands[(layer%bands.length+bands.length)%bands.length];
    map[p*2+1]=Math.max(0,Math.min(255,Math.round(160*light)));
  }
  reliefs.set(shape,map);
  return map;
}

export function drawPaper(canvas:HTMLCanvasElement,color:number,shape:number) {
  const ctx=canvas.getContext('2d');
  if (!ctx) return;
  const map=relief(shape), image=ctx.createImageData(side,side);
  const tones=colors[color].slice(1).map(hex=>parseInt(hex.slice(1),16));
  for (let i=0,p=0;i<map.length;i+=2,p+=4) {
    const rgb=tones[map[i]], light=map[i+1]/160;
    const sheen=max(0,light-1)*88;
    image.data[p]=(rgb>>16)*light+sheen;
    image.data[p+1]=((rgb>>8)&255)*light+sheen;
    image.data[p+2]=(rgb&255)*light+sheen;
    image.data[p+3]=255;
  }
  canvas.width=canvas.height=side;
  ctx.putImageData(image,0,0);
}
