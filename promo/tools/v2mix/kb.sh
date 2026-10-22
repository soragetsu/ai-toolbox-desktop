#!/bin/bash
# 海报运动镜头：竖版 _p 慢推（zoompan，先放大 2 倍减抖），横版 _l 9:16 窗口平移
A=/root/projects/ai-toolbox-promo/v2/assets
set -e
for i in 1 2 3 4 5 6 7 8; do
  # 竖版：3:4 → 先中心裁 9:16，放大到 2160x3840，zoompan 1.0→1.08，输出 1080x1920
  if [ $((i%2)) -eq 0 ]; then Z='1.08-0.08*on/89'; else Z='1+0.08*on/89'; fi
  ffmpeg -y -hide_banner -loglevel error -i $A/A${i}_p.jpg -vf "crop=ih*9/16:ih,scale=2160:3840,zoompan=z='$Z':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=90:s=1080x1920:fps=30,format=yuv420p" -frames:v 90 -c:v libx264 -preset veryfast -crf 18 src/A${i}_p_kb.mp4
  # 横版：缩到高 1920，9:16 窗口左右平移（奇偶方向相反），3 秒
  if [ $((i%2)) -eq 0 ]; then X='(iw-1080)*(0.70-0.40*t/3)'; else X='(iw-1080)*(0.30+0.40*t/3)'; fi
  ffmpeg -y -hide_banner -loglevel error -loop 1 -framerate 30 -t 3 -i $A/A${i}_l.jpg -vf "scale=-2:1920,crop=1080:1920:x='$X':y=0,format=yuv420p" -c:v libx264 -preset veryfast -crf 18 src/A${i}_l_pan.mp4
  echo done $i
done
