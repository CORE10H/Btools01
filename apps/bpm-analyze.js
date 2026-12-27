/* BPM・拍の位置の推定（2026-12-27）。単体の HTML「BPM・小節タイム計測」（2026-12-26 版）の analyze() をそのまま移したもの。
   x：モノラルの Float32Array、sr：サンプルレート。戻り値 {bpm,cand,offset,conf,steady}（拍が取れなければ null）。
   文字列にして Web Worker で動かすので、この関数の中から外の変数や関数を参照しないこと。
   LAG の .004 は実測で決めた値。FFT の大きさ・間隔・窓を変えたら測り直すこと */
function analyze(x,sr){
  const D=Math.max(1,Math.round(sr/22050)),n=Math.floor(x.length/D),y=new Float32Array(n);let pk=1e-6;
  for(let i=0;i<n;i++){let s=0;for(let j=0;j<D;j++)s+=x[i*D+j];y[i]=s/D;pk=Math.max(pk,Math.abs(y[i]))}
  const r=sr/D,N=1024,H=256,M=Math.floor((n-N)/H);if(M*H/r<3)return null;
  // FFT
  const cs=new Float32Array(N/2),sn=new Float32Array(N/2),rev=new Uint16Array(N),win=new Float32Array(N);
  for(let i=0;i<N/2;i++){cs[i]=Math.cos(2*Math.PI*i/N);sn[i]=-Math.sin(2*Math.PI*i/N)}
  for(let i=0;i<N;i++){let a=i,b=0;for(let k=0;k<10;k++){b=b<<1|a&1;a>>=1}rev[i]=b;win[i]=(.5-.5*Math.cos(2*Math.PI*i/N))/pk}
  const re=new Float32Array(N),im=new Float32Array(N),prev=new Float32Array(N/2),raw=new Float32Array(M),low=new Float32Array(M),lo=Math.ceil(110*N/r),pl=new Float32Array(lo+1);
  let first=-1;
  for(let f=0;f<M;f++){
    let e=0;for(let i=0;i<N;i++){const v=y[f*H+i]*win[i];e+=v*v;re[rev[i]]=v;im[i]=0}
    if(first<0&&e/N>1e-4)first=f;
    for(let s=2;s<=N;s*=2)for(let h=s/2,q=N/s,i=0;i<N;i+=s)for(let k=0;k<h;k++){const a=i+k,b=a+h,c=cs[k*q],d=sn[k*q],tr=re[b]*c-im[b]*d,ti=re[b]*d+im[b]*c;re[b]=re[a]-tr;im[b]=im[a]-ti;re[a]+=tr;im[a]+=ti}
    let a=0,b=0;for(let k=1;k<N/2;k++){const z=Math.hypot(re[k],im[k]),m=Math.log1p(z),d=m-prev[k];if(d>0)a+=d;prev[k]=m;if(k<=lo){b+=Math.max(0,z-pl[k]);pl[k]=z}}
    if(f){raw[f]=a;low[f]=b}
  }
  // 局所平均を引いてアタックだけ残す
  const F=r/H,W=Math.round(F/2),env=new Float32Array(M);let sum=0,sq=0;
  const c=new Float64Array(M+1);for(let i=0;i<M;i++)c[i+1]=c[i]+raw[i];
  for(let i=0;i<M;i++){const a=Math.max(0,i-W),b=Math.min(M,i+W);env[i]=Math.max(0,raw[i]-(c[b]-c[a])/(b-a));sum+=env[i]}
  for(let i=0;i<M;i++){env[i]-=sum/M;sq+=env[i]*env[i]}if(sq<1e-6)return null;
  // 自己相関
  const L=Math.min(M-2,Math.ceil(F*4.2)),ac=new Float32Array(L+2);
  for(let l=1;l<=L;l++){let s=0;for(let i=l;i<M;i++)s+=env[i]*env[i-l];ac[l]=s/sq*M/(M-l)}
  const at=l=>{let m=-1;const i=Math.floor(l);if(i+2>L)return 0;m=ac[i]+(ac[i+1]-ac[i])*(l-i);return Math.max(m,ac[Math.round(l)])};
  const sc=[];for(let b=60;b<=200;b+=.25){const l=60*F/b;let s=0;for(let m=1;m<=4;m++)s+=at(l*m);const o=Math.log2(b/120)/.8;sc.push({b,s:s/4,w:s/4*Math.exp(-.5*o*o)})}
  const pks=sc.filter((p,i)=>p.w>0&&p.w>=(sc[i-1]?.w??0)&&p.w>=(sc[i+1]?.w??0)).sort((a,b)=>b.w-a.w),top=[];
  for(const p of pks)if(top.length<3&&top.every(q=>Math.abs(q.b/p.b-1)>.04))top.push(p);
  if(!top.length)return null;
  // 曲全体を拍の周期で重ね合わせてBPMを精密化
  const B=96,fold=(b,s=0,e=M)=>{const h=new Float32Array(B),k=B*b/60/F;for(let i=s;i<e;i++){const p=i*k%B,j=p|0,t=p-j;h[j]+=env[i]*(1-t);h[(j+1)%B]+=env[i]*t}let m=-1e9,mi=0;for(let i=0;i<B;i++){const v=h[(i+B-1)%B]*.5+h[i]+h[(i+1)%B]*.5;if(v>m){m=v;mi=i}}return{s:m,h,mi}};
  const refine=b0=>{let q={s:-1e9};for(let b=b0*.985;b<=b0*1.015;b+=.01){const s=fold(b).s;if(s>q.s)q={s,b}}const z=Math.round(q.b);if(Math.abs(z-q.b)<.15&&fold(z).s>q.s*.97)q.b=z;return Math.round(q.b*100)/100};
  const cand=top.map(p=>refine(p.b)),bpm=cand[0],g=fold(bpm),sm=i=>g.h[(i+B-1)%B]*.5+g.h[i%B]+g.h[(i+1)%B]*.5;
  const u=sm(g.mi+B-1),v=sm(g.mi),w=sm(g.mi+1),fr=(u-w)/(2*(u-2*v+w)||1),beat=60/bpm;
  const LAG=N/2/r+.004; // 窓の中心とアタック検出位置の差
  let ph=((g.mi+Math.max(-.5,Math.min(.5,fr)))/B*beat+LAG)%beat;
  // 小節頭の推定（4拍想定・低音のアタックが強い拍）
  const t0=Math.max(0,first)*H/r+N/2/r,k0=Math.max(0,Math.ceil((t0-.08-ph)/beat)),acc=[0,0,0,0],cnt=[0,0,0,0];
  for(let k=k0;;k++){const f=Math.round((ph+k*beat-LAG)*F);if(f+3>=M)break;let m=0;for(let j=Math.max(0,f-3);j<=f+3;j++)m=Math.max(m,low[j]);acc[(k-k0)%4]+=m;cnt[(k-k0)%4]++}
  const av=acc.map((a,i)=>a/(cnt[i]||1));let d=0;for(let i=1;i<4;i++)if(av[i]>av[d]*1.12)d=i;
  // テンポの揺れ：全体を一定BPMで重ねたときの揃い方を、12秒ごとに最適化した場合と比べる（1に近いほど一定）
  const S=Math.round(F*12);let own=0,all=0;for(let s=0;s+S<=M;s+=S){let q=0;for(let z=.96;z<1.0401;z+=.0025)q=Math.max(q,fold(bpm*z,s,s+S).s);own+=q;const h=fold(bpm,s,s+S).h,i=g.mi;all+=h[(i+B-1)%B]*.5+h[i]+h[(i+1)%B]*.5}
  return{bpm,cand,offset:ph+(k0+d)*beat,conf:top[0].s,steady:own?all/own:1}
}
window.analyzeBPM=analyze;
