# 后期：屏幕空间景深（离焦点越远越虚，多级高斯混合）+ 叠角注 + 存 JPG q90
# 用法：post.py sharp.png note.png dof.json scale outdir still_no
import sys, json, numpy as np, cv2
sharp, note, dofp, k, outdir, s = sys.argv[1:7]
k = float(k); d = json.load(open(dofp))
img = cv2.imread(sharp, cv2.IMREAD_COLOR).astype(np.float32)
H, W = img.shape[:2]
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32) / k
# 景深按「深度方向」n 估计：沿 n 往远处（a>0）虚得快，往近处虚得慢；垂直方向再加一点
n = np.array(d['n'], np.float32); n /= np.linalg.norm(n)
dx, dy = xx - d['fx'], yy - d['fy']
a = dx * n[0] + dy * n[1]; p = np.abs(-dx * n[1] + dy * n[0])
sig = np.where(a > 0, np.maximum(a - d['r'], 0) * d['kf'], np.maximum(-a - d['r'], 0) * d['kn']) + np.maximum(p - d.get('rp', 400), 0) * d.get('kp', 0.004)
sig = np.clip(sig, 0, d['max'])                                     # 1920 坐标系下的 sigma
sig = cv2.GaussianBlur(sig, (0, 0), 30)
levels = [0, 1, 2, 3.5, 5.5, 8, 11, 15]
out = np.zeros_like(img)
idx = np.interp(sig, levels, np.arange(len(levels)))
for i, l in enumerate(levels):                                      # 逐级算，省内存（4K 也只占几百 MB）
    w = np.clip(1 - np.abs(idx - i), 0, 1)[..., None]
    if w.max() > 0: out += (cv2.GaussianBlur(img, (0, 0), l * k) if l else img) * w
n = cv2.imread(note, cv2.IMREAD_UNCHANGED).astype(np.float32)
a = n[..., 3:4] / 255.0
out = out * (1 - a) + n[..., :3] * a
out += (np.random.default_rng(1).random(out.shape[:2], dtype=np.float32)[..., None] - 0.5) * 1.2   # 抖动，防色带
tag = '3840x2160' if k >= 2 else '1920x1080'
names = {'1': 'still1_home', '2a': 'still2a_prompt', '2b': 'still2b_result', '3': 'still3_team'}
cv2.imwrite(f"{outdir}/{names[s]}_{tag}.jpg", np.clip(out, 0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 90])
