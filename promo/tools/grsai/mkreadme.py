import json, os
S = '/tmp/claude-0/-root-projects/82ae139e-eb5f-45d5-99af-abf17df754b2/scratchpad'
A = '/root/projects/ai-toolbox-promo/v2/assets'
st = {}
for f in ('jobs/all.json.state.json', 'jobs/a8.json.state.json', 'jobs/video.json.state.json'):
    p = os.path.join(S, f)
    if os.path.exists(p):
        st.update(json.load(open(p)))
P = json.load(open(os.path.join(S, 'prompts.json')))
NAMES = dict(A1='咖啡', A2='香水', A3='护肤', A4='中秋月饼', A5='运动鞋', A6='茶饮', A7='珠宝', A8='新能源车')
SEL = json.load(open(os.path.join(S, 'selection.json')))
L = ['# Helabogen 宣传片 v2 · 真实素材清单', '',
     '全部由 grsai API 真实生成（节点 https://grsaiapi.com），未做任何手绘或占位。任务 id 为 grsai 返回的 id（结果链接官方仅保留约 2 小时，原图已下载）。',
     '备选图在 `_candidates/`（不进包），选中图按 CONTRACT.md 命名，并做了中心裁切到精确比例（竖 3584×4779 = 3:4，横 5461×3072 = 16:9），JPEG q93。', '',
     '## A 系列海报', '',
     '模型：`nano-banana-pro`，`imageSize: 4K`，原始输出 竖 3584×4800 / 横 5504×3072（PNG）。同一题材竖横共用一句提示词，各生成 3 张备选。', '']
for k in sorted(NAMES):
    L += [f'### {k} {NAMES[k]}', '', f'提示词：{P[k]}', '', '| 文件 | 选中备选 | 比例 | 任务 id |', '| --- | --- | --- | --- |']
    for tag, r in (('p', '3:4'), ('l', '16:9')):
        c = SEL[f'{k}_{tag}']
        L.append(f'| `{k}_{tag}.jpg` | `_candidates/{c}.png` | {r} | `{st[c]["id"]}` |')
    others = [n for n in st if n.startswith(k + '_') and n not in SEL.values()]
    L += ['', '其余备选：' + '，'.join(f'`{n}`（{st[n]["status"]}，`{st[n]["id"]}`）' for n in sorted(others)), '']
    if SEL.get('why_' + k):
        L += ['选择理由：' + SEL['why_' + k], '']
L += ['## A0 开场提示词与成图', '', f'`A0.jpg` = `A1_l.jpg` 的拷贝（{SEL["A0_src"]}），`A0.txt` 为原样提示词：', '', '> ' + P['A1'], '', '选择理由：' + SEL['why_A0'], '']
L += ['## V1 首帧生视频', '']
for n in ('V1_agnes2k', 'V1_minimax1080'):
    if n in st:
        s = st[n]; r = s['req']
        L.append(f'- `{n}`：模型 `{r["model"]}`，{r.get("resolution")}，{r.get("duration")} 秒，比例 `{r.get("aspectRatio")}`，首帧 `{r.get("firstFrame")}`（A0 缩至 2560×1440），任务 id `{s["id"]}`，状态 {s["status"]}{"，" + str(s.get("error")) if s.get("error") else ""}')
L += ['', '提示词：' + st['V1_agnes2k']['req']['prompt'], '', SEL.get('V1_note', ''), '']
L += ['## clips 混剪原料', '', SEL.get('clips_note', ''), '']
for n in ('C1', 'C2', 'C3', 'C4', 'C5'):
    if n in st:
        s = st[n]; r = s['req']
        L.append(f'- `clips/{n}.mp4`：首帧 `{r.get("firstFrame")}`，`{r["model"]}` {r.get("resolution")} {r.get("aspectRatio")}，提示词「{r["prompt"]}」，任务 id `{s["id"]}`，状态 **{s["status"]}**{"：" + str(s.get("error")) if s.get("error") else ""}')
L += ['', '## 其他', '', '- `_overview.jpg`：所有选中素材的缩略图总览（ImageMagick montage 拼接）。', '- `mark.svg` / `CONTRACT.md` 非本线产出。', '']
open(os.path.join(A, 'README.md'), 'w').write('\n'.join(L))
print('\n'.join(L))
