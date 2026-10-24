// 仓仓 v3 静态示例生成器：手写 SVG 图形，输出 SVG 源文件 + HTML 版面
import fs from 'node:fs'
const MARK = fs.readFileSync(new URL('./mark-path.txt', import.meta.url), 'utf8')

export const PAL = {
  light: { bg:'#FFFFFF', ink:'#141414', belly:'#E4E4E4', eyeW:'#FFFFFF', pupil:'#141414', nose:'#BDBDBD',
           blush:'#F3C4C4', p1:'#C9C9C9', p2:'#8E8E8E', p3:'#FFFFFF', line:'#D6D6D6', text:'#141414', sub:'#8E8E8E' },
  dark:  { bg:'#141414', ink:'#F2F2F2', belly:'#BDBDBD', eyeW:'#141414', pupil:'#F2F2F2', nose:'#8E8E8E',
           blush:'#F3C4C4', p1:'#6E6E6E', p2:'#A8A8A8', p3:'#F7F7F7', line:'#3A3A3A', text:'#F2F2F2', sub:'#8E8E8E' },
}

// 眼睛：浅色=白眼白 + 黑瞳；深色=整体反相（黑眼白 + 白瞳）
const EY = 97, EX = [82, 118]
function eyes(c, t, look=[1,-3], mode='open') {
  const out = []
  for (const cx of EX) {
    if (mode === 'happy') { out.push(`<path d="M${cx-8.5} ${EY+4} Q${cx} ${EY-9} ${cx+8.5} ${EY+4}" fill="none" stroke="${c.eyeW}" stroke-width="5.5" stroke-linecap="round"/>`); continue }
    out.push(`<circle cx="${cx}" cy="${EY}" r="13" fill="${c.eyeW}"/>`)
    out.push(`<circle cx="${cx+look[0]}" cy="${EY+look[1]}" r="7.6" fill="${c.pupil}"/>`)
    out.push(`<circle cx="${cx+look[0]-2.3}" cy="${EY+look[1]-2.5}" r="2.2" fill="${c.eyeW}"/>`)
  }
  return out.join('')
}

// 饭团形剪影：顶边平、肩圆、下摆外扩 —— 方中带圆、矮墩墩
const BODY = 'M80 52H120Q156 52 162 92L170 150Q174 182 142 182H58Q26 182 30 150L38 92Q44 52 80 52Z'
const nose = c => `<ellipse cx="100" cy="111" rx="3.6" ry="2.8" fill="${c.nose}"/>`
const blushG = (c, a, puff) => a>0 ? `<g fill="${c.blush}"><ellipse cx="${puff?56:61}" cy="115" rx="9.5" ry="5.5"/><ellipse cx="${puff?144:139}" cy="115" rx="9.5" ry="5.5"/></g>` : ''

// 基础坐姿。opts: look, eyeMode, blush(0..1), paws: 'rest'|'hold'|'chin'|'none', cheeks, feet
export function body(c, t, o={}) {
  const { look=[1,-3], eyeMode='open', blush=0, paws='rest', cheeks=false, feet='sit' } = o
  const ink = c.ink
  let s = `<circle cx="61" cy="58" r="10.5" fill="${ink}"/><circle cx="139" cy="58" r="10.5" fill="${ink}"/>`
  s += `<path d="${BODY}" fill="${ink}"/>`
  s += cheeks ? `<circle cx="39" cy="114" r="19" fill="${ink}"/><circle cx="161" cy="114" r="19" fill="${ink}"/>`
             : `<ellipse cx="42" cy="113" rx="12" ry="14" fill="${ink}"/><ellipse cx="158" cy="113" rx="12" ry="14" fill="${ink}"/>`
  if (feet === 'sit') s += `<ellipse cx="72" cy="183" rx="14" ry="6.5" fill="${ink}"/><ellipse cx="128" cy="183" rx="14" ry="6.5" fill="${ink}"/>`
  if (feet === 'run') s += `<ellipse cx="50" cy="178" rx="15" ry="7" fill="${ink}" transform="rotate(-28 50 178)"/><ellipse cx="146" cy="186" rx="15" ry="7" fill="${ink}" transform="rotate(8 146 186)"/>`
  s += `<ellipse cx="100" cy="157" rx="30" ry="22" fill="${c.belly}"/>`
  s += blushG(c, blush, cheeks)
  s += eyes(c, t, look, eyeMode) + nose(c)
  const P = (x,y)=>`<ellipse cx="${x}" cy="${y}" rx="8.5" ry="7.5" fill="${ink}"/>`
  if (paws === 'rest') s += P(89,125) + P(111,125)
  if (paws === 'hold') s += P(84,127) + P(116,127)
  if (paws === 'chin') s += P(89,125) + P(118,117)
  if (paws === 'run') s += P(124,122) + P(78,128)
  return s
}

export const mark = (fill, x, y, size, rot=0) =>
  `<g transform="translate(${x} ${y}) rotate(${rot}) translate(${-size/2} ${-size/2}) scale(${size/1024})"><path fill="${fill}" d="${MARK}"/></g>`
const star = (c,x,y,r)=>`<path d="M${x} ${y-r}Q${x+r*.18} ${y-r*.18} ${x+r} ${y}Q${x+r*.18} ${y+r*.18} ${x} ${y+r}Q${x-r*.18} ${y+r*.18} ${x-r} ${y}Q${x-r*.18} ${y-r*.18} ${x} ${y-r}Z" fill="${c.p2}"/>`

// ---------- 四个状态（viewBox 0 0 200 200） ----------
export function stIdle(c,t){ return `<g transform="rotate(-3 100 182)">${body(c,t,{look:[2,-2]})}</g>` }
export function stThink(c,t){ return body(c,t,{cheeks:true, look:[-3,-5], paws:'chin'})
  + `<g fill="${c.p1}"><circle cx="160" cy="62" r="4"/><circle cx="172" cy="46" r="5.5"/><circle cx="184" cy="26" r="7.5"/></g>` }
export function stDone(c,t){
  const paper = t==='dark' ? c.p1 : c.p3, crease = t==='dark' ? '#E4E4E4' : c.p2
  return body(c,t,{eyeMode:'happy', blush:1, paws:'hold'})
  + `<circle cx="100" cy="129" r="13.5" fill="${paper}" stroke="${crease}" stroke-width="2.2"/><path d="M91 127L97 123L100 129M103 134L108 130" fill="none" stroke="${crease}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`
  + `<ellipse cx="86" cy="131" rx="8.5" ry="7.5" fill="${c.ink}"/><ellipse cx="114" cy="131" rx="8.5" ry="7.5" fill="${c.ink}"/>`
  + star(c,26,70,8) + star(c,174,58,6) + `<circle cx="180" cy="86" r="2.4" fill="${c.p2}"/>` }
export function stWork(c,t){
  // 跑轮 = 灰阶圆环 + 风车标志作轮辐；仓仓踩在轮顶往前跑。跑轮外径 ≈ 仓仓身宽 0.9 倍
  const G = 105, R = 44, C = 151, A = R + 13
  let s = `<path d="M56 ${C+R+4}H144" stroke="${c.p1}" stroke-width="4" stroke-linecap="round"/>`
  s += `<circle cx="100" cy="${C}" r="${R}" fill="${c.bg}" stroke="${c.p1}" stroke-width="6"/>` + mark(c.p1, 100, C, 60, 18) + `<circle cx="100" cy="${C}" r="3.5" fill="${c.p2}"/>`
  const pt = (deg)=>[100+A*Math.cos(deg*Math.PI/180), C+A*Math.sin(deg*Math.PI/180)].map(v=>v.toFixed(1)).join(' ')
  s += `<g fill="none" stroke="${c.p1}" stroke-width="3.5" stroke-linecap="round"><path d="M${pt(200)}A${A} ${A} 0 0 0 ${pt(160)}"/><path d="M${pt(20)}A${A} ${A} 0 0 0 ${pt(-20)}"/>`
  const [ax,ay]=pt(-20).split(' ').map(Number); s += `<path d="M${ax-6} ${ay-1}l6 1-1 6"/></g>`
  s += `<g transform="translate(100 ${G}) rotate(6) scale(.74) translate(-100 -186)">` + body(c,t,{feet:'run', paws:'run', look:[4,-1]}) + `</g>`
  s += `<g stroke="${c.p1}" stroke-width="3" stroke-linecap="round"><path d="M14 36H28"/><path d="M8 50H24"/><path d="M14 64H26"/></g>`
  return s
}

// ---------- 专家道具（全部灰阶） ----------
export const EXPERTS = [
  { id:'guan', name:'小管', role:'管家', prop:'领结', svg:(c,t)=> body(c,t,{paws:'none'})
     + `<path d="M100 127L85 119Q81 118 81 122V132Q81 136 85 135L100 127L115 135Q119 136 119 132V122Q119 118 115 119Z" fill="${c.p1}"/><rect x="95.5" y="122.5" width="9" height="9" rx="3" fill="${c.p2}"/>` },
  { id:'ya', name:'小雅', role:'视觉设计师', prop:'贝雷帽 + 画笔', svg:(c,t)=> body(c,t,{paws:'none'})
     + `<g transform="rotate(-10 90 52)"><ellipse cx="90" cy="52" rx="38" ry="13" fill="${c.p1}"/><path d="M89 39q1-8 7-9" fill="none" stroke="${c.p1}" stroke-width="5" stroke-linecap="round"/></g>`
     + `<g transform="translate(2 -12) rotate(30 124 136)"><rect x="120" y="92" width="8" height="48" rx="4" fill="${c.p1}"/><rect x="119" y="108" width="10" height="6" rx="1.5" fill="${c.p2}"/><path d="M120.5 94Q124 74 127.5 94Z" fill="${c.p2}" stroke="${c.p2}" stroke-width="3" stroke-linejoin="round"/></g>`
     + `<ellipse cx="89" cy="125" rx="8.5" ry="7.5" fill="${c.ink}"/><ellipse cx="122" cy="122" rx="8.5" ry="7.5" fill="${c.ink}"/>` },
  { id:'jian', name:'阿剪', role:'剪辑师', prop:'场记板', svg:(c,t)=> body(c,t,{paws:'none'})
     + `<rect x="74" y="136" width="52" height="34" rx="5" fill="${c.p1}"/><path d="M82 148H118M82 158H106" stroke="${c.p2}" stroke-width="3" stroke-linecap="round"/>`
     + `<g transform="rotate(-12 74 134)"><rect x="74" y="124" width="52" height="11" rx="3" fill="${c.p2}"/><path d="M84 124l-5 11M96 124l-5 11M108 124l-5 11M120 124l-5 11" stroke="${c.p1}" stroke-width="4"/></g>`
     + `<ellipse cx="74" cy="156" rx="8.5" ry="7.5" fill="${c.ink}"/><ellipse cx="126" cy="156" rx="8.5" ry="7.5" fill="${c.ink}"/>` },
  { id:'nuan', name:'暖暖', role:'客服主管', prop:'头戴耳麦', svg:(c,t)=> body(c,t,{})
     + `<path d="M40 92Q40 34 100 34Q160 34 160 92" fill="none" stroke="${c.p1}" stroke-width="7" stroke-linecap="round"/>`
     + `<rect x="30" y="82" width="18" height="30" rx="8" fill="${c.p1}"/><rect x="152" y="82" width="18" height="30" rx="8" fill="${c.p1}"/>`
     + `<path d="M40 110Q44 121 64 120" fill="none" stroke="${c.p2}" stroke-width="4" stroke-linecap="round"/><ellipse cx="69" cy="120" rx="6" ry="5" fill="${c.p2}"/>` },
  { id:'tuo', name:'阿拓', role:'获客顾问', prop:'放大镜', svg:(c,t)=> body(c,t,{paws:'none', look:[4,-1]})
     + `<path d="M148 146L158 129" stroke="${c.p2}" stroke-width="8" stroke-linecap="round"/><circle cx="166" cy="116" r="14" fill="${c.p3}" stroke="${c.p1}" stroke-width="6"/>`
     + `<ellipse cx="89" cy="125" rx="8.5" ry="7.5" fill="${c.ink}"/><ellipse cx="150" cy="144" rx="8.5" ry="7.5" fill="${c.ink}"/>` },
  { id:'dao', name:'阿导', role:'爆款导演', prop:'扩音器', svg:(c,t)=> body(c,t,{paws:'none', look:[4,-2]})
     + `<path d="M150 88Q158 104 150 122M160 80Q172 104 160 130" fill="none" stroke="${c.p1}" stroke-width="4" stroke-linecap="round" transform="translate(16 -6)"/>`
     + `<path d="M118 116L156 98Q163 112 157 128L118 124Z" fill="${c.p1}"/><ellipse cx="157" cy="113" rx="5.5" ry="15.5" fill="${c.p2}" transform="rotate(-8 157 113)"/><rect x="110" y="114" width="10" height="12" rx="3" fill="${c.p2}"/><path d="M126 124l-2 14" stroke="${c.p2}" stroke-width="6" stroke-linecap="round"/>`
     + `<ellipse cx="89" cy="125" rx="8.5" ry="7.5" fill="${c.ink}"/><ellipse cx="124" cy="138" rx="8.5" ry="7.5" fill="${c.ink}"/>` },
  { id:'wen', name:'小文', role:'文案', prop:'圆框眼镜 + 铅笔', svg:(c,t)=> body(c,t,{paws:'none'})
     + `<g fill="none" stroke="${c.p2}" stroke-width="4"><circle cx="82" cy="97" r="16.5"/><circle cx="118" cy="97" r="16.5"/><path d="M98.5 95Q100 92 101.5 95" stroke-linecap="round"/><path d="M65.5 95L52 91M134.5 95L148 91" stroke-linecap="round"/></g>`
     + `<g transform="translate(4 -10) rotate(28 124 136)"><rect x="120" y="96" width="8" height="42" rx="1.5" fill="${c.p1}"/><rect x="120" y="96" width="8" height="7" rx="2" fill="${c.p2}"/><path d="M120 138L124 149L128 138Z" fill="${c.p3}" stroke="${c.p2}" stroke-width="1.5" stroke-linejoin="round"/><circle cx="124" cy="147" r="1.6" fill="${c.p2}"/></g>`
     + `<ellipse cx="89" cy="125" rx="8.5" ry="7.5" fill="${c.ink}"/><ellipse cx="122" cy="122" rx="8.5" ry="7.5" fill="${c.ink}"/>` },
]

export const wrap = (inner, vb='0 0 200 200', w, h) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}"${w?` width="${w}" height="${h}"`:''}>${inner}</svg>`
