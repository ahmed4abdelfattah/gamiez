const repeat=(n,markup)=>Array.from({length:n},(_,i)=>'<g transform="rotate('+360*i/n+')">'+markup+'</g>').join('')
const gold='#ffc565', paper='#fff1ca', mint='#52dfc5', red='#ed6249', dark='#301920'
const leaf='<path d="M0 0Q-18-13 0-32Q18-13 0 0"/>'
const star='<path d="M0-11Q1-1 8 0Q1 1 0 11Q-1 1-8 0Q-1-1 0-11"/>'
const flowers=repeat(8,'<g transform="translate(0 -7)" fill="'+red+'" stroke="'+gold+'" stroke-width="1.7">'+leaf+'<path d="M0-5L-3-17L0-23L3-17Z" fill="#ab2440" stroke="none"/></g>')
const motifs={
 flower:repeat(8,'<g transform="rotate(22.5) translate(0 -12)" fill="'+mint+'">'+leaf+'</g>')+flowers+'<circle r="12" fill="'+gold+'"/><circle r="7" fill="#8a2233"/><circle r="3" fill="'+paper+'"/>',
 moon:'<path d="M-4-41A42 42 0 1 0 39 13Q-21 26-4-41" fill="'+gold+'"/><g fill="'+paper+'" transform="translate(17 -14) scale(1.6)">'+star+'</g><g transform="translate(-19 15) scale(.22)">'+flowers+'</g>',
 skull:'<path d="M-17 36V24Q-37 21-36-6C-36-53 36-53 36-6Q37 21 17 24V36Q0 43-17 36" fill="'+paper+'"/><g fill="'+dark+'"><path d="M0 8L-5 16H5ZM-10 29h3v10h-3zM-1.5 29h3v12h-3zM7 29h3v10H7z"/>'+[-15,15].map(x=>'<g transform="translate('+x+' 0)"><circle r="11"/><g transform="scale(.2)">'+flowers+'</g></g>').join('')+'</g><g transform="translate(0 -22) scale(.29)">'+flowers+'</g><path d="M-12 23Q0 17 12 23" fill="none" stroke="'+red+'" stroke-width="3"/>',
 back:repeat(8,'<path d="M0-45L14-14L0 0L-14-14Z" fill="var(--ink)" stroke="'+gold+'" stroke-width="1.5"/><path d="M0-34L5-18L0-12L-5-18Z" fill="'+paper+'"/>')+'<circle r="15" fill="'+dark+'"/>'
}
export const marks=['✦','✿','◆','☀','✤','✧']
export const colors=['#11877d','#c24938','#935493','#426bb0','#ce852e','#648331']
export function art(face,i){
 return `<svg viewBox="-80 -80 160 160" aria-hidden="true"><circle r="78" fill="var(--ink)" stroke="${gold}" stroke-width="3"/><circle r="73" fill="#21141a"/>
 ${repeat(20,'<path d="M0-71L8-61L0-55L-8-61Z" fill="var(--ink)" stroke="'+gold+'" stroke-width="1.3"/><circle cy="-63" r="2.6" fill="'+paper+'"/>')}
 <circle r="52" fill="${face==='skull'?'#801f30':'#103837'}" stroke="${gold}" stroke-width="2"/>
 <circle r="48" stroke="${paper}" stroke-dasharray="1 4" fill="none"/>
 ${motifs[face]}${face==='back'?'<text y="7" text-anchor="middle" font-size="20" fill="'+gold+'">'+marks[i]+'</text>':''}</svg>`
}
export function disc(face,i){
 return `<span class="disc" style="--ink:${colors[i]}">${art(face,i)}</span>`
}
export function fresco(){
 const palm='<path d="M0 0Q3-88-17-140Q-27-109-67-89Q-53-129-24-146Q-56-135-95-150Q-64-173-22-153Q-59-178-62-209Q-22-196-15-156Q-9-200 25-215Q29-181-8-151Q26-177 63-159Q45-137-7-145Q35-139 43-93Q14-107-10-136Q15-63 17 0Z"/>'
 return `<svg class="land" viewBox="0 0 540 560" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
 <defs><linearGradient id="dusk" x2="0" y2="1"><stop stop-color="#052e32"/><stop offset=".51" stop-color="#137877"/><stop offset=".76" stop-color="#ed9a57"/></linearGradient>
 <filter id="dust"><feTurbulence baseFrequency=".63" numOctaves="3" stitchTiles="stitch"/></filter></defs>
 <path fill="url(#dusk)" d="M0 0H540V560H0Z"/>
 <g transform="translate(270 295)" fill="none" stroke="#ffdf90" opacity=".48">
 <circle r="232" stroke-dasharray="2 7" stroke-width="6"/><circle r="222"/>
 ${repeat(48,'<path d="M0-217L8-193L0-173L-8-193Z"/>')}</g>
 <g fill="${gold}">${Array.from({length:54},(_,i)=>'<g transform="translate('+((i*119)%540)+' '+(i*i*19%334)+') scale('+(i%4+1)*.22+')">'+star+'</g>').join('')}</g>
 <circle cx="270" cy="294" r="164" fill="#ffb556"/>
 <path fill="#ea7441" d="M0 280L135 361L294 295L390 348L540 233V560H0"/>
 <path fill="#ad3e2b" d="M0 293Q190 315 303 418Q456 313 540 339V560H0"/>
 <path fill="#67282a" d="M0 360Q190 446 540 370V560H0"/>
 <g fill="#28171c"><g transform="translate(40 424) rotate(8)">${palm}</g><g transform="translate(493 414) scale(-.75 .75)">${palm}</g>
 <path d="M0 383Q204 457 540 386V560H0"/></g>
 <rect width="540" height="560" filter="url(#dust)" opacity=".16"/>
 <g transform="translate(270 492)" fill="${gold}">${star}<path d="M20 0H114M-20 0H-114" stroke="${gold}"/></g></svg>
 <div class="heroDisc">${disc('flower',0)}${disc('moon',4)}${disc('skull',1)}</div>`
}

export const skullPop='<span class="pop"><svg viewBox="-55 -55 110 110" aria-hidden="true">'+motifs.skull+'</svg></span>'
