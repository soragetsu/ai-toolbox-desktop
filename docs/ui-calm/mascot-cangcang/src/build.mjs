import fs from 'node:fs'; import {chromium} from 'playwright'
import * as M from './cangcang.mjs'
const OUT=new URL('..', import.meta.url).pathname.replace(/\/$/,''), P=M.PAL
const CROP='16 26 168 168'   // 头像裁切：只保留角色本体
const svg=(f,t,w,vb='0 0 200 200',h=w)=>M.wrap(f(P[t],t),vb,w,h)
const STATES=[['idle','待命','坐着等你，脸颊不红',M.stIdle],['think','思考','腮帮鼓起，眼睛往上看',M.stThink],['work','工作中','踩上风车跑轮',M.stWork],['done','完成','捧出纸团，脸红',M.stDone]]
// ---- SVG 源文件 ----
fs.mkdirSync(OUT+'/svg',{recursive:true})
for(const t of ['light','dark']){
  for(const [id,,,f] of STATES){ const vb=id==='work'?'-6 -6 212 212':'0 0 200 200'; fs.writeFileSync(`${OUT}/svg/state-${id}-${t}.svg`, `<!-- 仓仓 · ${id} · ${t} -->\n`+M.wrap((id==='work'?`<rect x="-6" y="-6" width="212" height="212" fill="${P[t].bg}"/>`:`<rect width="200" height="200" fill="${P[t].bg}"/>`)+f(P[t],t),vb)) }
  for(const e of M.EXPERTS) fs.writeFileSync(`${OUT}/svg/expert-${e.id}-${t}.svg`, `<!-- 仓仓 · ${e.name}（${e.role}）· 道具：${e.prop} · ${t} -->\n`+M.wrap(`<rect x="16" y="26" width="168" height="168" fill="${P[t].bg}"/>`+e.svg(P[t],t),CROP))
}
const css=`*{margin:0;box-sizing:border-box}body{font-family:'Noto Sans SC',sans-serif;-webkit-font-smoothing:antialiased}svg{display:block;overflow:visible}`
const brand=(t)=>`<div style="display:flex;align-items:center;gap:10px;color:${P[t].sub};font-size:20px;letter-spacing:.5px">${M.wrap(M.mark(P[t].sub,512,512,1024),'0 0 1024 1024',22,22)}Hela · 仓仓</div>`
// ---- main ----
const half=(t,f,line,sub)=>`<div style="width:800px;height:900px;background:${P[t].bg};position:relative;padding:72px 80px">
 ${brand(t)}
 <div style="position:absolute;left:96px;bottom:150px">${svg(f,t,300)}</div>
 <div style="position:absolute;left:96px;bottom:84px;color:${P[t].text};font-size:34px;font-weight:500;letter-spacing:1px">${line}</div>
 <div style="position:absolute;right:80px;top:78px;color:${P[t].sub};font-size:16px;letter-spacing:2px">${sub}</div></div>`
const main=`<style>${css}</style><body style="display:flex;width:1600px">${half('light',M.stIdle,'资料我先塞进腮帮子，整理好就给你。','LIGHT')}${half('dark',M.stDone,'搞定啦，你看看合不合心意～','DARK')}</body>`
// ---- states ----
const card=([id,name,note,f])=>`<div style="width:340px"><div style="background:#F6F6F6;border-radius:28px;padding:20px">${svg(f,'light',300)}</div>
 <div style="margin-top:18px;font-size:26px;font-weight:600;color:#141414">${name}</div><div style="margin-top:4px;font-size:17px;color:#8E8E8E">${note}</div></div>`
const sizes=(t)=>`<div style="flex:1;background:${P[t].bg};border-radius:28px;padding:34px 40px;display:flex;align-items:flex-end;gap:44px">
 ${[24,40,96].map(n=>`<div style="display:flex;flex-direction:column;align-items:center;gap:12px">${svg((c,tt)=>M.body(c,tt,{}),t,n,CROP,Math.round(n))}<div style="font-size:15px;color:${P[t].sub}">${n}px</div></div>`).join('')}
 <div style="display:flex;flex-direction:column;align-items:center;gap:12px">${svg((c,tt)=>M.body(c,tt,{eyeMode:'happy',blush:1}),t,40,CROP,40)}<div style="font-size:15px;color:${P[t].sub}">40px 完成</div></div>
 <div style="margin-left:auto;align-self:center;font-size:15px;line-height:1.7;color:${P[t].sub};text-align:right">${t==='light'?'浅色':'深色（反相）'}<br/>≤40px 不画跑轮</div></div>`
const states=`<style>${css}</style><body style="width:1600px;background:#fff;padding:64px 72px">
 <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:36px"><div style="font-size:34px;font-weight:600;color:#141414">仓仓 · 四个状态</div>${brand('light')}</div>
 <div style="display:flex;justify-content:space-between">${STATES.map(card).join('')}</div>
 <div style="margin:52px 0 18px;font-size:22px;font-weight:600;color:#141414">小尺寸可读性</div>
 <div style="display:flex;gap:24px">${sizes('light')}${sizes('dark')}</div></body>`
// ---- experts ----
const tile=(e)=>`<div style="width:264px"><div style="background:#F6F6F6;border-radius:28px;padding:22px">${svg(e.svg,'light',220,CROP,220)}</div>
 <div style="margin-top:18px;display:flex;align-items:baseline;gap:10px"><span style="font-size:26px;font-weight:600;color:#141414">${e.name}</span><span style="font-size:18px;color:#8E8E8E">${e.role}</span></div>
 <div style="margin-top:6px;font-size:17px;color:#5A5A5A">道具：${e.prop}</div></div>`
const experts=`<style>${css}</style><body style="width:1600px;background:#fff;padding:64px 72px 56px">
 <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:36px"><div style="font-size:34px;font-weight:600;color:#141414">专家团 · 同一只仓仓，换灰阶道具</div>${brand('light')}</div>
 <div style="display:flex;justify-content:space-between">${M.EXPERTS.map(tile).join('')}</div>
 <div style="margin-top:40px;background:${P.dark.bg};border-radius:28px;padding:26px 40px;display:flex;align-items:center;gap:0;justify-content:space-between">
  ${M.EXPERTS.map(e=>`<div style="display:flex;align-items:center;gap:14px">${svg(e.svg,'dark',64,CROP,64)}${svg(e.svg,'dark',40,CROP,40)}${svg(e.svg,'light',40,CROP,40).replace('<svg','<svg style="background:#fff;border-radius:10px"')}<span style="color:#8E8E8E;font-size:15px">${e.name}</span></div>`).join('')}
 </div></body>`
fs.mkdirSync(OUT+'/src/html',{recursive:true})
const ONLY=process.argv[2]; const pages=Object.fromEntries(Object.entries({main:[main,900],states:[states,0],experts:[experts,0]}).filter(([k])=>!ONLY||k===ONLY))
const b=await chromium.launch({executablePath:'/usr/local/bin/chromium'})
for(const [k,[h,ht]] of Object.entries(pages)){ const f=`${OUT}/src/html/${k}.html`; fs.writeFileSync(f,h)
  const p=await b.newPage({viewport:{width:1600,height:ht||600},deviceScaleFactor:2}); await p.goto('file://'+f)
  await p.screenshot({path:`${OUT}/${k}.png`,fullPage:!ht}); await p.close() }
await b.close(); console.log('ok')
