import sys, os
import subprocess, numpy as np
W,H=160,90
raw=subprocess.run(['ffmpeg','-v','error','-i',(sys.argv[1] if len(sys.argv)>1 else os.path.join(os.path.dirname(__file__),'..','ref','reference.mp4')),'-vf',f'scale={W}:{H},format=gray','-f','rawvideo','-'],capture_output=True).stdout
f=np.frombuffer(raw,np.uint8).reshape(-1,H,W).astype(np.float32)
d=np.abs(np.diff(f,axis=0)).mean(axis=(1,2))
mean=f.mean(axis=(1,2))
for i in range(270,630):
    t=(i+1)/30
    flag='  <==' if d[i]>8 else ''
    if d[i]>2.5 or i%15==0: print(f'{t:6.3f} diff={d[i]:6.2f} luma={mean[i+1]:6.1f}{flag}')
