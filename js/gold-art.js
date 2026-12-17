// Original trading cards, drawn in a common 100 × 100 coordinate space.
const drawings=[
 '<rect x="28" y="8" width="44" height="84" rx="9"/><rect x="33" y="14" width="34" height="65" rx="4" fill="none"/><path d="M45 17h10M50 84h.1M41 48l16-16M42 58l20-20"/>',
 '<path d="M33 5h34l3 24H30ZM33 95h34l3-24H30Z"/><circle cx="50" cy="50" r="29"/><circle cx="50" cy="50" r="23" fill="none"/><path d="M50 34v16l12 6M22 48h-3M78 47h5v6h-5"/>',
 '<circle cx="23" cy="63" r="18"/><circle cx="77" cy="63" r="18"/><path d="M23 63l14-27 12 27H23m26 0 18-27H37l-3-7m-7 0h14m36 34L65 24h11" fill="none"/>',
 '<circle cx="21" cy="65" r="16"/><circle cx="79" cy="65" r="16"/><path d="M79 65 61 22H51m17 11h12v9h-9M7 33l27 6q19-15 30 1L50 64H21l16-18H19Z"/><path d="M40 69H10m35-21h9"/>',
 '<path d="M7 61V47l17-4 14-15h28l15 15 12 6v14H7Z"/><path d="M31 43l10-11h22l11 11H31m22-11v11M8 52h10m64 0h10"/><circle cx="25" cy="64" r="10"/><circle cx="75" cy="64" r="10"/>',
 '<path d="M48 8v53H10ZM55 20v41h32ZM6 67h88L76 82H22Z"/><path d="M6 90q11-7 22 0t22 0t22 0t22 0" fill="none"/>',
 '<path d="M5 63l44-22 46 22-46 23Z"/><path d="M5 63v10l44 22 46-22V63M23 54l47 21M49 58V29"/><path d="M49 60Q12 12 49 8q37 4 0 52Z"/><circle cx="49" cy="26" r="7" fill="none"/>',
 '<path d="M11 83V43h78v40ZM6 44l44-33 44 33ZM24 28V16h9v6M23 83V57h10v26m10 0V61a7 7 0 0 1 14 0v22m10 0V57h10v26M5 85h90"/><circle cx="50" cy="31" r="5"/>',
 '<path d="M10 85V37h23v48m0 0V18h35v67m0 0V42h22v43ZM50 18V5M6 86h88"/><path d="M20 46v28m59-22v22M43 30h14M43 42h14M43 54h14M43 66h14"/>',
 '<path d="M6 35 24 14h52l18 21-44 53Z"/><path d="M6 35h88M24 14l7 21 19-21 19 21 7-21M31 35l19 53 19-53" fill="none"/>',
 '<g fill="#a4b9d3" stroke="#f5fcff"><path d="M9 60h52l30-20-5 21-28 20H5Z"/><path d="M9 60l29-20h53L61 60ZM26 35h41l17-12H43ZM26 35l-4 15h41l4-15m-4 15 18-12 3-15M61 60l-3 21"/></g>',
 '<g fill="#d48722"><path d="M12 55h32l9 24H4ZM56 55h32l8 24H48ZM34 28h32l9 24H26Z"/><path d="M12 55l13-10h4m41 1 18 9M34 28l11-9h29l-8 9 8-9 8 24-7 9" fill="#ffce58"/><path d="M15 61h24M59 61h25M38 34h22"/></g>'
]
export const names=[
 ['موبايل','Phone'],['ساعة','Watch'],['عجلة','Bike'],['موتوسيكل','Motorbike'],
 ['عربية','Car'],['يخت','Yacht'],['أرض','Land'],['فيلا','Villa'],
 ['برج','Tower'],['ألماس','Diamond'],['فضة','Silver'],['دهب','Gold']
]
const colors=['#4253ae','#96476c','#18887b','#b05635','#b1364b','#1965a0','#457d42','#167968','#8050a9','#288fac','#8196b1','#be7a20']
export const tint=i=>colors[i]
const emblem='<path d="M50 6 91 50 50 94 9 50Z M50 17 80 50 50 83 20 50Z" fill="none"/><path d="M30 48l20-17 20 17h-5v18H35V48Z"/><path d="M46 66V52h8v14"/>'
export function icon(i){
 return `<svg viewBox="0 0 100 100" aria-hidden="true" fill="#08192f" stroke="currentColor" stroke-width="3.3" stroke-linejoin="round" stroke-linecap="round">${drawings[i]||emblem}</svg>`
}

export function scenery(){
 const stars=Array.from({length:116},(_,i)=>`<circle cx="${(i*527)%1600}" cy="${(i*i*33)%647}" r="${i%5===0?1.8:.9}" opacity="${.15+i%6*.12}"/>`).join('')
 const town=Array.from({length:34},(_,i)=>{
  const h=36+(i*i*17)%131
  return `<g transform="translate(${i*49} ${490-h})">
  <path d="M0 0h50v210H0Z"/>${i%3===0?'<path d="M0 0Q0-23 25-37Q50-23 50 0ZM25-37v-18" stroke="#b2925e"/>':''}
  <path d="M9 13v10m10-10v10m22-10v10m-12 17v10M10 60v8" stroke="#dbac59" stroke-width="3" opacity=".48"/></g>`
 }).join('')
 return `<svg viewBox="0 0 1600 700" preserveAspectRatio="xMidYMid slice" width="100%" height="100%">
 <g fill="#ffe4a6">${stars}<path d="M396 73a48 48 0 1 0 41 73 44 44 0 0 1-41-73"/></g>
 <g fill="#09182b">${town}</g><path d="M0 490H1600V700H0Z" fill="#071321"/></svg>`
}
