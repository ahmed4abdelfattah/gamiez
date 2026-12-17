let ctx,gain,noise
export function volume(level){
 localStorage.moonVolume=level
 if(gain) gain.gain.value=level/100*.42
}
export function unlock(){
 if(!window.AudioContext)return
 if(!ctx){
  ctx=new AudioContext()
  gain=ctx.createGain();gain.connect(ctx.destination)
  noise=ctx.createBuffer(1,ctx.sampleRate,ctx.sampleRate)
  const data=noise.getChannelData(0)
  for(let i=0;i<data.length;i++)data[i]=Math.random()*2-1
  volume(localStorage.moonVolume??65)
 }
 if(ctx.state==='suspended')ctx.resume()
}
function tone(hz,length,delay=0,level=.35,end=hz){
 if(!ctx)return
 const start=ctx.currentTime+delay,env=ctx.createGain()
 const source=hz?ctx.createOscillator():ctx.createBufferSource()
 if(hz){
  source.frequency.setValueAtTime(hz,start)
  source.frequency.exponentialRampToValueAtTime(end,start+length)
 }else source.buffer=noise
 env.gain.setValueAtTime(.001,start)
 env.gain.linearRampToValueAtTime(level,start+.008)
 env.gain.exponentialRampToValueAtTime(.001,start+length)
 source.connect(env).connect(gain)
 source.start(start);source.stop(start+length)
}
export function sound(type,n=0){
 switch(type){
 case 'tap':tone(650,.075);tone(0,.04,0,.09);break
 case 'place':tone(360-n*35,.21,0,.7,82);tone(0,.12,0,.33);break
 case 'bid':tone(430*2**(n/12),.65);tone(870*2**(n/12),.4,.04);break
 case 'pass':tone(0,.36,0,.1);tone(170,.24,0,.2,60);break
 case 'tick':tone(800,.06,0,.18,350);break
 case 'heart':tone(74,.29,0,.42,45);tone(65,.19,.18,.31,40);break
 case 'lift':tone(200,.52,0,.22,920);tone(0,.4,0,.075);break
 case 'flower':case 'moon':
  ;[1,1.25,1.5,2].forEach((r,k)=>tone([523,587,659,784][Math.min(3,n)]*r,.84,k*.06));break
 case 'skull':tone(0,.21,0,.9);tone(125,1.4,0,1,32);[183,276,416,598].forEach(h=>tone(h,1.6,0,.2));break
 case 'destroy':for(let k=0;k<8;k++){tone(0,.15,k*.05,.3);tone(900+k*169,.19,k*.04,.2)}break
 case 'score':tone(1060,.72);tone(150,.33,.38,.8,73);break
 case 'win':[294,311,370,392,440,392,370,587].forEach((h,k)=>{
  tone(h,.51,k*.14,.48);tone(h*2,.18,k*.14,.17);tone(120,.2,k*.14,.4,52)
 });break
 }
}
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
export function burst(el,kind){
 if(!el||reduced.matches)return
 const b=el.getBoundingClientRect(),win=kind==='win'
 const ring=document.createElement('div')
 ring.className='ring '+kind
 ring.style.left=b.left+b.width/2+'px';ring.style.top=b.top+b.height/2+'px'
 document.body.append(ring)
 for(let i=0;i<(win?90:22);i++){
  const part=document.createElement('i'),a=i*2.4
  ring.append(part)
  const r=55+Math.random()*105
  part.style.background=(kind==='skull'||kind==='destroy'?['#991b1b','#faf7f2']:['#facc15','#ec4899','#14b8a6','#e05a47'])[i% (kind==='skull'||kind==='destroy'?2:4)]
  part.animate([{transform:win?'translate('+Math.random()*110+'vw,-10vh)':'none'},
    {transform:'translate3d('+(win?Math.random()*100+'vw':Math.sin(a)*r+'px')+','+(win?'110vh':Math.cos(a)*r-40+'px')+',100px) rotateY(450deg) rotateZ(270deg)',opacity:0}],
   {duration:win?2600:850,easing:win?'ease-in':'ease-out',delay:win?Math.random()*900:0,fill:'both'})
 }
 setTimeout(()=>ring.remove(),win?3600:930)
}
