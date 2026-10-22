import sys, os
import subprocess, numpy as np, json
sr=22050
raw=subprocess.run(['ffmpeg','-v','error','-i',(sys.argv[1] if len(sys.argv)>1 else os.path.join(os.path.dirname(__file__),'..','ref','music.m4a')),'-ac','1','-ar',str(sr),'-f','f32le','-'],capture_output=True).stdout
x=np.frombuffer(raw,np.float32)
hop=256; n=2048
win=np.hanning(n)
frames=np.lib.stride_tricks.sliding_window_view(np.pad(x,(n//2,n//2)),n)[::hop]
S=np.abs(np.fft.rfft(frames*win,axis=1))
# log-mel-ish: log magnitude
L=np.log1p(100*S)
flux=np.maximum(0,np.diff(L,axis=0)).sum(axis=1)
flux=np.concatenate([[0],flux])
fr=sr/hop
t=np.arange(len(flux))/fr
# normalize w/ local mean
k=int(fr*0.5)
from numpy.lib.stride_tricks import sliding_window_view as swv
pad=np.pad(flux,(k,k),mode='edge')
loc=swv(pad,2*k+1).mean(axis=1)
o=flux-loc; o[o<0]=0
o/=o.max()
# peak pick
peaks=[]
w=int(fr*0.05)
for i in range(w,len(o)-w):
  if o[i]==o[i-w:i+w+1].max() and o[i]>0.08:
    peaks.append(i)
pk=np.array(peaks)
# tempo via autocorrelation of o
ac=np.correlate(o,o,'full')[len(o)-1:]
lags=np.arange(len(ac))/fr
bpms=60/lags[1:]
sel=(bpms>70)&(bpms<200)
best=np.argmax(ac[1:][sel]); lag=lags[1:][sel][best]
print('ac tempo',60/lag)
# refine period & phase by grid search maximizing onset strength at grid
best=None
for bpm in np.arange(140,165,0.01):
  P=60/bpm
  for ph in np.arange(0,P,0.002):
    g=np.arange(ph,t[-1],P)
    idx=np.round(g*fr).astype(int); idx=idx[idx<len(o)]
    sc=o[idx].sum()
    if best is None or sc>best[0]: best=(sc,bpm,ph)
  pass
print('grid',best)
json.dump({'fr':fr,'onsets':[[float(t[i]),float(o[i])] for i in pk],'bpm':best[1],'phase':best[2]},open('onsets.json','w'))
for i in pk:
  if 9<t[i]<21: print(f'{t[i]:.3f} {o[i]:.2f}')
