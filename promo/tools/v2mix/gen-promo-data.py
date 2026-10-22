import json, os, sys
A='/root/projects/ai-toolbox-promo/v2/assets'
r=json.load(open(sys.argv[1]))
t1=json.load(open(f'{A}/T1.json'))
D='D:/Helabogen素材/中秋批量混剪'
clipw={'C1.mp4':[1080,1920,5.17],'C2.mp4':[1080,1920,5.17],'C3.mp4':[1080,1920,5.17],'C4.mp4':[1080,1920,5.17],'C5.mp4':[1080,1920,5.17],
 'V1.mp4':[2560,1440,5.17],'V1_minimax1080.mp4':[1920,1056,5.17]}
for n in ['A1_p_kb','A2_l_pan','A3_p_kb','A4_l_pan','A5_l_pan','A6_p_kb','A7_l_pan','A8_p_kb']: clipw[n+'.mp4']=[1080,1920,3]
items=[]
for k,it in enumerate(r['items']):
    nn=f'{k+1:02d}'
    items.append({'path':f'{D}/导出/{os.path.basename(it["path"])}','cover':f'promo/V2/{nn}.jpg','duration':it['duration'],'order':it['order'],'clips':it['clips'],'style':it.get('style'),'bgm':f'{D}/BGM/promo60.m4a'})
out={'outputs':[i['path'] for i in items],'items':items}
open(sys.argv[2],'w').write('/** 宣传片截图（local/promo-ui 本地分支）用的真实素材数据，由 scratchpad 脚本生成 */\n'
 f'export const PROMO_CLIP_W: Record<string, number[]> = {json.dumps(clipw, ensure_ascii=False)}\n'
 f'export const PROMO_MIX = {json.dumps(out, ensure_ascii=False)}\n'
 f'export const PROMO_T1 = {json.dumps(t1, ensure_ascii=False)}\n')
