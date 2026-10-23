#!/usr/bin/env bash
# T5 竖版悬浮屏的视频帧序列（场景按 t 取帧，不用 <video> seek）。产物在 scenes/t5/frames/（.gitignore 忽略 frames/），
# 可随时由 v2/assets 的原片重建：bash tools/t5-frames.sh   （本机 2 核约 3–4 分钟，约 300MB）
#   v1/NNNN.jpg      V1.mp4 原生 24fps 全部 124 帧，2560×1440 原尺寸（大特写 2K 下 1:1）
#   v2m/NN/NNNN.jpg  V2 24 条成片 0–4s，30fps，720×1280（中景竖屏，2K 下屏宽 ≤ 540 逻辑像素时 1:1）
#   v2h/NN/NNNN.jpg  特写用的几条 0–4.5s，30fps，1080×1920 原尺寸
#   atlas/NNNN.jpg   24 条 0–4s 拼成 6×4 图集（每格 360×640，2160×2560），远处整墙小屏一次解一张
set -e
cd "$(dirname "$0")/.."
A=../v2/assets
O=scenes/t5/frames
HERO="${HERO:-14 09}"   # 特写：14 咖啡「一口醇香，唤醒整个清晨」、09 月饼「月圆人团圆，礼到心意到」（大标题字幕）
mkdir -p $O/v1 $O/atlas
ff() { nice ffmpeg -v error -y -threads 2 "$@"; }
[ -f $O/v1/0124.jpg ] || ff -i $A/V1.mp4 -q:v 2 $O/v1/%04d.jpg
for i in $(seq -w 1 24); do
  mkdir -p $O/v2m/$i
  [ -f $O/v2m/$i/0120.jpg ] || ff -i $A/V2/$i/V2_$i.mp4 -t 4 -vf scale=720:1280:flags=lanczos -q:v 3 $O/v2m/$i/%04d.jpg
done
for i in $HERO; do
  mkdir -p $O/v2h/$i
  [ -f $O/v2h/$i/0135.jpg ] || ff -i $A/V2/$i/V2_$i.mp4 -t 4.5 -q:v 2 $O/v2h/$i/%04d.jpg
done
# 图集从 v2m 帧拼（一次开 24 路 1080p 解码会爆 4GB 内存）
[ -f $O/atlas/0120.jpg ] || nice python3 - "$O" <<'PY'
import sys, os
from PIL import Image
O = sys.argv[1]
for k in range(1, 121):
    a = Image.new("RGB", (2160, 2560))
    for c in range(24):
        im = Image.open(f'{O}/v2m/{c+1:02d}/{k:04d}.jpg').resize((360, 640), Image.LANCZOS)
        a.paste(im, (c % 6 * 360, c // 6 * 640))
    a.save(f'{O}/atlas/{k:04d}.jpg', quality=90)
PY
du -sh $O
