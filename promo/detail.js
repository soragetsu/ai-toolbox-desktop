const fs=require('fs');const SR=11025;const b=fs.readFileSync('audio/mono.f32');const x=new Float32Array(b.buffer,b.byteOffset,b.length/4);
const beat=60/107.75, ph=0.012;
function e(t0,t1){let s=0,n=0;for(let i=Math.floor(t0*SR);i<Math.min(x.length,t1*SR);i++){s+=x[i]*x[i];n++}return Math.sqrt(s/n)}
for(const [a,z] of process.argv.slice(2).map(r=>r.split('-').map(Number))){
  // 按拍打印
  let k=Math.ceil((a-ph)/beat);for(;ph+k*beat<z;k++){const t=ph+k*beat;console.log(`beat ${k} (bar ${Math.floor(k/4)}.${k%4}) ${t.toFixed(2)} ${'#'.repeat(Math.round(e(t,t+beat)*250))}`)}
  console.log('---')}
