/* REELWORKS の構想・素材（2026-12-27）。編集（reelworks.html）とは window.RWPlan だけでつながる。
   仕様は docs/apps/claude_アプリ_REELWORKS_仕様書.md「構想・素材」。
   - 企画：どんな作品にするかを書く
   - 曲を作る：歌詞とスタイルを決め、音楽 AI（Suno など）の入力欄ごとにコピーする
   - 曲：BPM と小節の頭を決め、区間（Verse・Chorus など）を付ける。小節の時刻はすべて grid() から取る（自動は計算、手動は叩いた時刻）
   - 基準画像：人物・場所・小物・画風の見本。文は P.refs、画像の実体は別の記録（H.img）に置き、P.refs には印（img）だけ持つ
   - コンテ／素材：カットは「何小節ぶんか（n）」の並びで持つ。位置は前から足して出すので、すき間も重なりも起きない
   - 歌詞テロップ：歌詞の1行ごとに、曲の中の始まり（s）と消える時刻（e。null＝次の行まで）を持つ（P.tel）。編集へはテキストとして入れる（H.putLyrics）
   - 並べる：カットごとに付けた動画（cut.file＝名前・大きさ・長さ・使い始め）を、小節の時刻で編集に並べる（H.arrange）
   - 公開：投稿の文・サムネイル・最後の確認（P.pub）。書き出したときの編集の印（exd）は「元に戻す」の外で持つ
   曲のファイルは保存しない（編集の素材と同じ）。波形の粗い形（pk）だけ保存し、開き直しても見えるようにする */
(()=>{
'use strict';
const TAGS=[['Intro','イントロ','#9db4c4'],['Verse','Verse','#5ab8ff'],['Pre-Chorus','Pre-Chorus','#ffb020'],['Chorus','Chorus','#ff5c8d'],['Bridge','Bridge','#b18cff'],['Interlude','間奏','#7fd48a'],['Outro','アウトロ','#9db4c4']];
const TC=Object.fromEntries(TAGS.map(t=>[t[0],t[2]])),TN=Object.fromEntries(TAGS.map(t=>[t[0],t[1]])),NOC='#1fbfae';
const ST=['未生成','生成済み','採用','撮り直し'],PR=100,CUT_MAX=15,BYTES_MAX=200*1048576,DUR_MAX=1200;
const $=i=>document.getElementById(i),esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const svg=d=>`<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`,PLAY=svg('<path d="M8 5.8v12.4a1 1 0 001.5.86l10-6.2a1 1 0 000-1.72l-10-6.2A1 1 0 008 5.8z"/>'),STOP=svg('<rect x="6.5" y="6.5" width="11" height="11" rx="2.5"/>');
const LOOK={y:85,size:7,color:'#ffffff',font:'sans',stroke:true,bg:false,fade:.2};
const blank=()=>({v:1,brief:{one:'',kind:'MV',look:'',feel:'',who:'',place:'',memo:'',lyrics:''},music:{svc:'suno',idea:'',voice:'',tempo:'',lang:'日本語',len:'',form:['Intro','Verse','Pre-Chorus','Chorus','Verse','Pre-Chorus','Chorus','Bridge','Chorus','Outro'],title:'',style:'',neg:''},src:null,srcOff:[],refs:[],song:null,cuts:[],via:'still',tel:{lines:[],...LOOK},pub:{svc:'youtube',title:'',desc:'',tags:'',cap:'',credit:null,th:{img:'',text:'',size:14,y:50,color:'#ffffff',font:'sans'},done:{},urls:{},at:''}});
/* 音楽 AI ごとの入力欄と字数の上限（2026-12-27 に調べた値。変わることがあるので、超えても止めずに知らせるだけ）。0＝公式の上限が分からない */
const SVC={
  suno:{n:'Suno',url:'https://suno.com/create',f:[['title','タイトル（Song Title）',80],['style','スタイル（Style of Music）',1000],['neg','入れたくない音（Exclude Styles）',1000],['lyrics','歌詞（Lyrics）',5000]],inst:'Suno の画面で Instrumental をオンにしてください'},
  udio:{n:'Udio',url:'https://www.udio.com/',f:[['title','タイトル',0],['style','プロンプト',0],['lyrics','歌詞（Custom Lyrics）',0]],inst:'Udio の画面で Instrumental を選んでください'},
  other:{n:'そのほか',url:'',f:[['title','タイトル',0],['style','スタイル',0],['neg','入れたくない音',0],['lyrics','歌詞',0]],inst:''}};
const VOICE=['女性','男性','男女のデュエット','合唱','なし（インスト）'],TEMPO=['ゆっくり（60〜80 BPM）','ふつう（90〜110 BPM）','速め（120〜140 BPM）','とても速い（150 BPM〜）'],LANG=['日本語','英語','日本語と英語'],LEN=['1分くらい','2分くらい','3分くらい','4分くらい'];
let H=null,P=blank(),phase='edit',sub='brief',mk='ref',selR='',selC=0,low='tbl',split=4,gen=0,busy='';
let pb='text',exd=null,thT=0,thOff=null,thSeq=0;
let hist=[],hp=-1;const files=new Map();
const fkey=s=>s?s.name+'|'+s.size:'';
const fmt=t=>{const c=Math.round(Math.max(0,t)*100);return Math.floor(c/6000)+':'+String(Math.floor(c%6000/100)).padStart(2,'0')+'.'+String(c%100).padStart(2,'0')};
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v)),toast=t=>H.toast(t);

/* ---------- 保存・元に戻す ---------- */
const json=()=>JSON.stringify(P,(k,v)=>k==='pk'||k==='src'?undefined:v); // 波形と小説の写しは大きいので、控えには中身ではなく参照で持つ
function mark(){const j=json();if(hp>=0&&hist[hp].j===j&&hist[hp].src===P.src)return;hist=hist.slice(0,hp+1);hist.push({j,pk:P.song&&P.song.pk,src:P.src});if(hist.length>60)hist.shift();hp=hist.length-1;H.save();updUndo()}
function go(n){if(n<0||n>=hist.length||rec)return;hp=n;const pos=curT();halt();P=JSON.parse(hist[n].j);P.src=hist[n].src;if(P.song)P.song.pk=hist[n].pk;cur=P.song?Math.min(pos,P.song.dur):0;buf=null;gkey='';H.save();render()}
function undo(){if(hp>0&&!rec){go(hp-1);toast('元に戻しました')}}
function redo(){if(hp<hist.length-1&&!rec){go(hp+1);toast('やり直しました')}}
function updUndo(){const u=$('pnUndo'),r=$('pnRedo');if(u)u.disabled=hp<=0;if(r)r.disabled=hp>=hist.length-1}
const has=()=>!!(P.song||P.src||P.refs.length||P.cuts.length||['idea','title','style','neg'].some(k=>P.music[k].trim())||['title','desc','cap'].some(k=>P.pub[k].trim())||P.pub.th.img||Object.entries(P.brief).some(([k,v])=>k!=='kind'&&String(v).trim()));
const isN=(x,a,b)=>typeof x==='number'&&isFinite(x)&&x>=a&&x<=b;
/* 読み込み：形の合わない項目は初期値に戻す */
function load(d){
  gen++;seen.clear();want=null;delete $('plan').dataset.v;nextIm=null;halt();buf=null;rec=null;busy='';cur=0;loop=null;gkey='';selC=0;selR='';view.w=12;P=blank();for(const u of urls.values())if(u)URL.revokeObjectURL(u);urls.clear();for(const u of vurl.values())URL.revokeObjectURL(u);vurl.clear();vth.clear();
  if(d&&typeof d==='object'){
    for(const k in P.brief)if(d.brief&&typeof d.brief[k]==='string')P.brief[k]=d.brief[k].slice(0,20000);
    const mu=d.music;if(mu&&typeof mu==='object'){for(const k in P.music)if(k!=='form'&&typeof mu[k]==='string')P.music[k]=mu[k].slice(0,20000);if(!SVC[P.music.svc])P.music.svc='suno';if(Array.isArray(mu.form))P.music.form=mu.form.filter(t=>TC[t]).slice(0,30)}
    const sr=d.src,str=(x,n)=>typeof x==='string'?x.slice(0,n):'';
    if(sr&&typeof sr==='object'&&typeof sr.title==='string')P.src={id:str(sr.id,80),title:str(sr.title,300),pen:str(sr.pen,200),at:+sr.at||0,syn:str(sr.syn,SRC_MAX),plot:str(sr.plot,SRC_MAX),kv:str(sr.kv,SRC_MAX),one:!!sr.one,ch:(Array.isArray(sr.ch)?sr.ch:[]).filter(c=>c).map(c=>({n:+c.n||0,t:str(c.t,300),sum:str(c.sum,SRC_MAX),text:str(c.text,SRC_MAX)})),lore:(Array.isArray(sr.lore)?sr.lore:[]).filter(l=>l&&LORE[l.kind]).map(l=>({id:str(l.id,80),kind:l.kind,name:str(l.name,100),body:str(l.body,SRC_MAX),img:str(l.img,SRC_MAX)}))};
    P.refs=(Array.isArray(d.refs)?d.refs:[]).filter(x=>x&&typeof x.id==='string'&&RK[x.kind]).slice(0,REF_MAX).map(x=>({id:x.id.slice(0,40),kind:x.kind,name:str(x.name,60),desc:str(x.desc,5000),prompt:str(x.prompt,20000),img:str(x.img,60)}));
    P.srcOff=(Array.isArray(d.srcOff)?d.srcOff:[]).filter(x=>typeof x==='string').slice(0,20);
    const s=d.song;
    if(s&&typeof s.name==='string'&&isN(s.dur,.5,DUR_MAX+1)&&isN(s.bpm,20,400)){
      const heads=(Array.isArray(s.heads)?s.heads:[]).filter(x=>isN(x,0,s.dur+.01)).sort((a,b)=>a-b),tags={};
      for(const k in s.tags||{})if(+k>0&&TC[s.tags[k]])tags[k]=s.tags[k];
      P.song={name:s.name,size:+s.size||0,kind:['file','sample','none'].includes(s.kind)?s.kind:'file',dur:s.dur,bpm:s.bpm,off:isN(s.off,0,s.dur)?s.off:0,beats:isN(s.beats,2,7)?Math.round(s.beats):4,mode:s.mode==='manual'&&heads.length>1?'manual':'auto',heads,tags,cand:(Array.isArray(s.cand)?s.cand:[]).filter(x=>isN(x,20,400)).slice(0,3),use:Array.isArray(s.use)&&isN(s.use[0],0,s.dur)&&isN(s.use[1],0,s.dur)&&s.use[1]>s.use[0]?s.use.slice(0,2):null,ok:!!s.ok,pk:s.pk instanceof Uint8Array?s.pk:null}}
    P.cuts=(Array.isArray(d.cuts)?d.cuts:[]).filter(c=>c&&isN(c.n,1,9999)).map(c=>({n:Math.round(c.n),text:String(c.text||''),prompt:String(c.prompt||''),view:str(c.view,120),dir:loadDir(c.dir),st:isN(c.st,0,3)?Math.round(c.st):0,refs:Array.isArray(c.refs)?c.refs.filter(x=>typeof x==='string').slice(0,REF_MAX):null,id:typeof c.id==='string'&&c.id?c.id.slice(0,40):uid(),file:c.file&&typeof c.file.name==='string'&&isN(c.file.dur,.05,36000)?{name:c.file.name.slice(0,300),size:+c.file.size||0,dur:c.file.dur,off:isN(c.file.off,0,c.file.dur)?c.file.off:0}:null}));
    if(d.via==='refs')P.via='refs';
    for(const k in d.vth||{})if(typeof d.vth[k]==='string'&&/^data:image\/jpeg;base64,[\w+/=]+$/.test(d.vth[k]))vth.set(k,d.vth[k]);
  }
  sub=d&&['brief','music','song','conte'].includes(d.sub)?d.sub:'brief';
  const te=d&&d.tel;if(te&&typeof te==='object'){const T=P.tel,z=x=>typeof x==='number'&&isFinite(x)&&x>=0?x:null;if(isN(te.y,0,100))T.y=te.y;if(isN(te.size,2,20))T.size=te.size;if(/^#[0-9a-f]{6}$/i.test(te.color))T.color=te.color;if(H.fonts[te.font])T.font=te.font;for(const k of['stroke','bg'])if(typeof te[k]==='boolean')T[k]=te[k];if(isN(te.fade,0,2))T.fade=te.fade;
    T.lines=(Array.isArray(te.lines)?te.lines:[]).filter(l=>l&&typeof l.x==='string').slice(0,LY_MAX).map(l=>({id:typeof l.id==='string'&&l.id?l.id.slice(0,40):uid(),x:l.x.slice(0,200),k:+l.k||0,tag:TC[l.tag]?l.tag:'',s:z(l.s),e:z(l.e),h:!!l.h}))}
  const pu=d&&d.pub,ss=(x,n)=>typeof x==='string'?x.slice(0,n):'';if(pu&&typeof pu==='object'){const U=P.pub,h=pu.th||{};if(PUB[pu.svc])U.svc=pu.svc;for(const k of['title','desc','tags','cap'])U[k]=ss(pu[k],20000);U.credit=typeof pu.credit==='string'?pu.credit.slice(0,2000):null;U.at=/^\d{4}-\d\d-\d\d$/.test(pu.at)?pu.at:'';for(const k in PUB)if(pu.urls&&typeof pu.urls[k]==='string')U.urls[k]=pu.urls[k].slice(0,500);for(const c of CHK)if(pu.done&&pu.done[c[0]]===true)U.done[c[0]]=true;
    U.th={...U.th,img:ss(h.img,60),text:ss(h.text,200),font:H.fonts[h.font]?h.font:'sans'};if(isN(h.size,4,30))U.th.size=h.size;if(isN(h.y,0,100))U.th.y=h.y;if(/^#[0-9a-f]{6}$/i.test(h.color))U.th.color=h.color}
  exd=d&&d.exd&&typeof d.exd.h==='string'?{h:d.exd.h.slice(0,40),at:+d.exd.at||0}:null;thT=0;thOff=null;pb=d&&['text','thumb','check'].includes(d.pb)?d.pb:'text';
  selL=0;mk=d&&['ref','gen','lyr'].includes(d.mk)?d.mk:'ref';
  hist=[{j:json(),pk:P.song&&P.song.pk,src:P.src}];hp=0;
  setPhase(d?(['plan','make','pub'].includes(d.ph)?d.ph:'edit'):'edit',true);
}
const data=()=>{const t={};for(const c of P.cuts)if(c.file&&vth.has(fkey(c.file)))t[fkey(c.file)]=vth.get(fkey(c.file));return{...P,ph:phase,sub,mk,pb,exd,vth:t}};

/* ---------- 小説（MANUSCRIPT）の取り込み ----------
   同じ SIDE-OPS の中の DB（sideops_manuscript）を読むだけ。書き込まない・版を上げない・なければ作らない（作りかけたら取り消す）。
   取り込むのは写し（P.src）。元の小説が後で変わっても、ここは「取り込み直す」まで変わらない */
const LORE={person:'人物',place:'場所・施設',item:'アイテム',term:'用語',other:'その他の設定'},SRC_MAX=60000,SRC_WARN=40000;
function msRead(names){return new Promise((res,rej)=>{let none=false;const q=indexedDB.open('sideops_manuscript');
  q.onupgradeneeded=()=>{none=true;q.transaction.abort()};q.onerror=e=>{e.preventDefault();none?res(null):rej(q.error)};q.onblocked=()=>rej(new Error('blocked'));
  q.onsuccess=()=>{const d=q.result;d.onversionchange=()=>d.close();if(names.some(n=>!d.objectStoreNames.contains(n))){d.close();res(null);return}
    const t=d.transaction(names,'readonly'),o={};names.forEach(n=>{t.objectStore(n).getAll().onsuccess=e=>o[n]=e.target.result||[]});t.oncomplete=()=>{d.close();res(o)};t.onerror=t.onabort=()=>{d.close();rej(t.error)}}})}
const tx=v=>typeof v==='string'?v.trim():'',len=v=>[...v].length,chText=c=>tx(c.final)||tx(c.body);
let msAll=null,msPick='';
async function openSrc(){let o;try{o=await msRead(['works','chapters','lore'])}catch(_){toast('MANUSCRIPT を読めませんでした。MANUSCRIPT を閉じてから試してください');return}
  if(!o||!o.works.length){toast('MANUSCRIPT に作品がありません');return}
  msAll=o;msPick='';$('pnSrc').classList.add('open');srcList('')}
const msCh=id=>msAll.chapters.filter(c=>c.workId===id).sort((a,b)=>(a.order||0)-(b.order||0)),msLore=id=>msAll.lore.filter(l=>l.workId===id&&(tx(l.name)||tx(l.body)));
const chName=(c,i)=>'第'+(i+1)+'章'+(tx(c.title)?'「'+tx(c.title)+'」':'');
function srcList(qs){
  const W=msAll.works.slice().sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0)),k=qs.trim().toLowerCase(),L=W.filter(w=>!k||[w.title,w.penName,w.series].some(x=>tx(x).toLowerCase().includes(k)));
  $('pnSrcT').textContent='小説から取り込む';
  if(!$('pnSrcQ'))$('pnSrcB').innerHTML='<input type="search" id="pnSrcQ" placeholder="タイトル・名義・シリーズで探す" aria-label="作品を探す"><div id="pnSrcL"></div>';
  $('pnSrcL').innerHTML=L.map(w=>{const c=msCh(w.id).length,l=msLore(w.id).length;return`<button class="swork" data-work="${esc(w.id)}"><b>${esc(tx(w.title)||'（タイトルなし）')}</b><small>${[tx(w.penName),tx(w.series),c+'章',l?'設定'+l:'',tx(w.plot)?'プロットあり':'',tx(w.synopsis)?'概要あり':''].filter(Boolean).map(esc).join('・')}</small></button>`}).join('')||'<p class="dim">見つかりません</p>';
  $('pnSrcGo').classList.add('hidden');$('pnSrcBack').textContent='やめる'}
function srcOne(id){
  const w=msAll.works.find(x=>x.id===id);if(!w)return;msPick=id;const C=msCh(id),L=msLore(id),n=Object.keys(LORE).map(k=>[LORE[k],L.filter(l=>l.kind===k).length]).filter(x=>x[1]);
  $('pnSrcT').textContent='『'+(tx(w.title)||'（タイトルなし）')+'』';
  $('pnSrcB').innerHTML=`<label class="pnf">動画にする所<select id="pnSrcC"><option value="">作品ぜんたい（章のタイトルと要約）</option>${C.map((c,i)=>`<option value="${i}">${esc(chName(c,i))}だけ（本文つき・${len(chText(c)).toLocaleString()}字）</option>`).join('')}</select></label>
  <p class="dim">取り込むもの：${[tx(w.synopsis)&&'概要',tx(w.plot)&&'設定とプロット '+len(tx(w.plot)).toLocaleString()+'字',tx(w.kvPrompt)&&'キービジュアルの指示文',...n.map(x=>x[0]+' '+x[1])].filter(Boolean).join('・')||'章だけ'}</p><p class="dim">取り込むのは写しです。元の小説は変わりません。使う項目は、取り込んだ後でも選べます。${P.src?'<br><span class="warn">今の『'+esc(P.src.title)+'』と置き換わります（元に戻せます）</span>':''}</p>`;
  $('pnSrcGo').classList.remove('hidden');$('pnSrcBack').textContent='一覧へ戻る'}
function srcTake(){
  const w=msAll.works.find(x=>x.id===msPick);if(!w)return;const v=$('pnSrcC').value,C=msCh(w.id).map((c,i)=>({c,i}));let cut=false;const T=x=>{const t=tx(x);if(t.length>SRC_MAX)cut=true;return t.slice(0,SRC_MAX)};
  P.src={id:w.id,title:tx(w.title)||'（タイトルなし）',pen:tx(w.penName),at:Date.now(),syn:T(w.synopsis),plot:T(w.plot),kv:T(w.kvPrompt),one:v!=='',
    ch:C.filter(x=>v===''||x.i===+v).map(({c,i})=>({n:i+1,t:tx(c.title),sum:T(c.summary)||T(c.outline),text:v===''?'':T(chText(c))})),
    lore:msLore(w.id).map(l=>({id:String(l.id||''),kind:LORE[l.kind]?l.kind:'other',name:tx(l.name).slice(0,100),body:T(l.body),img:T(l.imgPrompt)}))};
  P.srcOff=[];closeDlg();mark();render();toast(cut?'取り込みました。長すぎる所は'+SRC_MAX.toLocaleString()+'字までにしました':'『'+P.src.title+'』を取り込みました')}
/* 取り込んだものを項目に分ける。[印, 名前, 文]。頼む文に入れる・入れないを項目ごとに選べる */
function srcParts(){const s=P.src;if(!s)return[];const o=[],add=(k,n,t)=>{if(t)o.push([k,n,t])};
  add('syn','概要',s.syn);add('plot','設定とプロット',s.plot);
  add('ch',s.one?'この章':'章 '+s.ch.length,s.ch.filter(c=>c.t||c.sum||c.text).map(c=>'第'+c.n+'章'+(c.t?'「'+c.t+'」':'')+(c.sum?'\n要約：'+c.sum:'')+(c.text?'\n本文：\n'+c.text:'')).join('\n\n'));
  for(const k in LORE){const L=s.lore.filter(l=>l.kind===k);if(L.length)add(k,LORE[k]+' '+L.length,L.map(l=>'- '+(l.name||'（名前なし）')+(l.body?'：'+l.body.replace(/\n+/g,' '):'')).join('\n'))}
  add('img','見た目の指示文',[s.kv&&'キービジュアル：'+s.kv,...s.lore.filter(l=>l.img).map(l=>LORE[l.kind]+'「'+l.name+'」：'+l.img)].filter(Boolean).join('\n'));return o}
const srcOn=k=>!P.srcOff.includes(k);
function srcBlock(music){const L=srcParts().filter(x=>srcOn(x[0])&&!(music&&x[0]==='img'));return L.length?['','# 原作の小説『'+P.src.title+'』',...L.map(x=>'## '+x[1].replace(/ \d+$/,'')+'\n'+x[2])]:[]}
function vSrc(){const s=P.src;if(!s)return`<div class="w pncard pnrow"><button data-act="src">小説から取り込む</button><span class="dim">MANUSCRIPT のプロット・設定集・章を、AI に頼む文に入れます</span></div>`;
  const L=srcParts(),d=new Date(s.at),n=L.filter(x=>srcOn(x[0])).reduce((a,x)=>a+len(x[2]),0);
  return`<div class="w pncard"><h4>『${esc(s.title)}』<span class="dim" style="font-weight:400">${s.one&&s.ch[0]?'第'+s.ch[0].n+'章・':''}${d.getMonth()+1}/${d.getDate()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')} に取り込み</span></h4>
  <p class="dim" style="margin-bottom:6px">AI に頼む文に入れる項目（押して切り替え）</p><div class="pnrow">${L.map(x=>`<button class="sp1" data-part="${x[0]}" aria-pressed="${srcOn(x[0])}">${esc(x[1])}<small>${len(x[2]).toLocaleString()}字</small></button>`).join('')||'<span class="dim">文字の入った項目がありません</span>'}</div>
  <p class="${n>SRC_WARN?'warn':'dim'}" style="margin:8px 0">合計 ${n.toLocaleString()}字${n>SRC_WARN?'。長いので、AI によっては途中で切れます。'+(s.one?'項目を減らすか、本文の要る所だけをメモ欄に貼ってください':'項目を減らしてください'):''}</p>
  ${L.length?`<details class="srcv"><summary>中身を見る</summary>${L.map(x=>`<h5>${esc(x[1])}</h5><div>${esc(x[2])}</div>`).join('')}</details>`:''}<div class="pnrow" style="margin-top:8px"><button data-act="src">取り込み直す・別の作品</button><button data-act="srcx">外す</button></div></div>`}

/* 画像を1枚だけ読む（読むだけ）。なければ null */
function msImg(id){return new Promise(res=>{let none=false;const q=indexedDB.open('sideops_manuscript');q.onupgradeneeded=()=>{none=true;q.transaction.abort()};q.onerror=e=>{e.preventDefault();res(null)};q.onblocked=()=>res(null);
  q.onsuccess=()=>{const d=q.result;d.onversionchange=()=>d.close();if(!d.objectStoreNames.contains('images')){d.close();res(null);return}const g=d.transaction('images','readonly').objectStore('images').get(id);g.onsuccess=()=>{d.close();const b=g.result&&g.result.blob;res(b instanceof Blob?b:null)};g.onerror=()=>{d.close();res(null)}}})}

/* ---------- 基準画像 ---------- */
const RK={person:['人物','#ff5c8d'],place:['場所','#5ab8ff'],item:['小物','#ffb020'],look:['画風の見本','#b18cff']},REF_MAX=30,REF_MANY=7,IMG_SIDE=1600,urls=new Map();
const refBy=id=>P.refs.find(x=>x.id===id),refName=x=>x.name.trim()||'（名前なし）';
const uid=()=>Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8);
/* 画像を作る AI に頼む文。人物と小物は背景なし、場所は人なしにすると、動画の AI が取り違えにくい */
function refPromptOf(x){if(x.prompt)return x.prompt;const n=x.name.trim(),d=x.desc.trim().replace(/。$/,''),k=P.brief.look.trim(),J=a=>a.filter(Boolean).join('。');
  return x.kind==='person'?J([(n?'「'+n+'」の':'')+'人物設定画',d,'1人だけ。正面を向いた全身と、顔のアップ','無地の明るい背景。文字は入れない',k]):x.kind==='place'?J([(n?'「'+n+'」の':'')+'背景画',d,'場所の全体が分かる広い画角','人物は入れない。文字は入れない',k]):x.kind==='item'?J([(n?'「'+n+'」の':'')+'小物の設定画',d,'1つだけ。全体が見える角度','無地の明るい背景。文字は入れない',k]):J(['画風の見本になる1枚',d,k,'色・光・質感がよく分かる場面。文字は入れない'])}
/* カットで使う基準画像。c.refs が null なら自動（コンテに名前が出てくるもの＋画風の見本）、配列なら手で選んだもの */
const autoRefs=c=>P.refs.filter(x=>x.kind==='look'||x.name.trim()&&(c.text+c.prompt+(c.dir?c.dir.still:'')).includes(x.name.trim()));
const cutRefs=c=>(c.refs?c.refs.map(refBy).filter(Boolean):autoRefs(c)).sort((a,b)=>!a.img-!b.img); // 画像のあるものを先に＝番号が渡す順になる
function refLine(c){const L=cutRefs(c),im=L.filter(x=>x.img),no=L.filter(x=>!x.img&&x.desc.trim());
  return[im.length?'添付した基準画像：'+im.map((x,i)=>(i+1)+'枚目＝'+(x.kind==='look'?'画風の見本（色・光・質感だけをまねる）':refName(x))).join('、')+'。'+(im.some(x=>x.kind!=='look')?'顔・髪・服・形を画像と同じに保つ。':''):'',...no.map(x=>(x.kind==='look'?'画風：':refName(x)+'の見た目：')+x.desc.trim().replace(/\n+/g,' '))].filter(Boolean).join('\n')}
/* 動画の AI に渡す文。「最初の絵から」は、その視点で作った絵が最初のコマになる。基準画像をそのまま最初のコマにすると、向きまで基準画像と同じになる */
const fullPrompt=c=>P.via==='still'?'添付した画像を最初のコマにして、人物・場所・構図をそのまま引き継いで動かす。\n\n'+promptOf(c):[promptOf(c),refLine(c),c.view&&cutRefs(c).some(x=>x.img)?'基準画像は見た目の参考だけに使う。向き・姿勢・構図はまねず、「'+c.view+'」の視点で撮る。':''].filter(Boolean).join('\n\n');
/* 最初の絵（動画の1コマ目になる静止画）を、画像の AI に頼む文 */
const stillPrompt=c=>['動画の最初の1コマになる静止画を1枚作る。画面の比率は'+ratio()+'。',c.view&&'視点：'+c.view+(cutRefs(c).some(x=>x.img)?'。基準画像の向き・姿勢・構図は使わず、この視点から描き直す':''),c.dir&&c.dir.still||c.text,'動き出す直前の瞬間を描く。文字は入れない。',lookLine(),refLine(c)].filter(Boolean).join('\n');
const thumb=x=>x.img?`<img data-im="${esc(x.img)}" alt="" ${urls.get(x.img)?`src="${urls.get(x.img)}"`:''}>`:'';
async function getImg(k){try{const b=await H.img.get(k);return b instanceof Blob?b:null}catch(_){return null}}
function fillImgs(){document.querySelectorAll('#plan img[data-im]:not([src])').forEach(async e=>{const k=e.dataset.im;let u=urls.get(k);if(!u){const b=await getImg(k);if(!urls.get(k)&&b)urls.set(k,URL.createObjectURL(b));u=urls.get(k)}if(u)e.src=u;else{const o=e.closest('[data-ref],.rbig,.cref');if(o)o.classList.add('lost');e.remove()}})}
/* 長い辺を1600pxまでにして JPEG で持つ（位置情報などの付いた元のファイルは持たない） */
async function toJpeg(f){const bm=await createImageBitmap(f),k=Math.min(1,IMG_SIDE/Math.max(bm.width,bm.height)),c=document.createElement('canvas');c.width=Math.max(1,Math.round(bm.width*k));c.height=Math.max(1,Math.round(bm.height*k));const g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);g.drawImage(bm,0,0,c.width,c.height);bm.close();const b=await new Promise(z=>c.toBlob(z,'image/jpeg',.92));if(!b)throw 0;return b}
async function setImg(id,f,quiet){
  if(f.type&&!f.type.startsWith('image/')){toast('画像のファイルを選んでください');return}if(f.size>40*1048576){toast('画像が大きすぎます（40MBまで）');return}
  let b;try{b=await toJpeg(f)}catch(_){toast('この画像は読み込めませんでした');return}
  const k='ref:'+uid();try{await H.img.put(k,b)}catch(_){toast('画像を保存できませんでした（端末の空き容量を確かめてください）');return}
  const x=refBy(id);if(!x)return;x.img=k;urls.set(k,URL.createObjectURL(b));mark();if(phase==='make'&&!$('plan').contains(document.activeElement&&document.activeElement.matches('input,textarea')?document.activeElement:null))render();else if(phase==='make'){document.querySelectorAll('#plan [data-ref]').forEach(e=>{if(e.dataset.ref===id)e.querySelector(".rim").innerHTML=thumb(x)});const g=document.querySelector('#plan .rbig');if(g&&selR===id)g.innerHTML=thumb(x)}
  if(!quiet)toast(refName(x)+' に画像を入れました')}
function addRef(o){if(P.refs.length>=REF_MAX){toast('基準画像は'+REF_MAX+'個までです');return null}const x={id:uid(),kind:'person',name:'',desc:'',prompt:'',img:'',...o};P.refs.push(x);selR=x.id;return x}
/* 小説の設定集のうち、まだ足していないもの */
function loreLeft(){const s=P.src;if(!s)return[];const got=(k,n)=>P.refs.some(x=>x.kind===k&&x.name.trim()===n),o=s.lore.map((l,i)=>({l,i})).filter(({l})=>RK[l.kind]&&l.name&&!got(l.kind,l.name)).map(({l,i})=>[i,l.name,l.kind]);if(s.kv&&!P.refs.some(x=>x.kind==='look'&&x.prompt===s.kv))o.push(['kv','キービジュアル','look']);return o}
async function addLore(i){const s=P.src,l=i==='kv'?null:s.lore[+i],x=addRef(l?{kind:l.kind,name:l.name.slice(0,60),desc:l.body.slice(0,1000),prompt:l.img.slice(0,20000)}:{kind:'look',name:'キービジュアル',prompt:s.kv.slice(0,20000)});if(!x)return;mark();render();
  const b=await msImg(l?l.id+':img':s.id+':kv');if(b){await setImg(x.id,b,true);toast(refName(x)+' を、小説の画像ごと足しました')}else toast(refName(x)+' を足しました')}
/* 企画とコンテから、そろえたい人物・場所・小物を AI に挙げてもらう */
function refAsk(){const b=P.brief,L=[],add=(k,v)=>{if(String(v||'').trim())L.push('- '+k+'：'+String(v).trim())};
  L.push('あなたは映像の美術監督です。次の動画で、カットをまたいで見た目をそろえたい人物・場所・小物を挙げ、見た目を決めてください。','','# 企画');add('ひとことで言うと',b.one);add('種類',b.kind);add('質感・画風',b.look);add('見終わった後の気持ち',b.feel);if(L[L.length-1]==='# 企画')L.push('- （おまかせ）');
  L.push(...srcBlock(false));if(b.memo.trim())L.push('','# 設定・プロット・メモ',b.memo.trim());const C=P.cuts.filter(c=>c.text.trim());if(C.length)L.push('','# コンテ',...C.map((c,i)=>(i+1)+'. '+c.text.trim().replace(/\n+/g,' ')));
  if(P.refs.length)L.push('','# もう決まっているもの（挙げない）',...P.refs.map(x=>'- '+RK[x.kind][0]+'：'+refName(x)));
  L.push('','# 決まり','- 2つ以上のカットに出そうなものだけ。全部で8個まで','- 名前は、コンテに出てくる呼び方と同じにする','- 見た目は、絵に描ける特徴だけを書く（人物：年ごろ・髪・服・持ち物。場所：建物・時間・光・色）。性格や過去は書かない','- 実在の人物・作品に似せない','','# 答え方','1行に1つ。次の形の行だけを書き、前置きや表の飾りは付けない。','種類 | 名前 | 見た目','種類は「人物」「場所」「小物」「画風の見本」のどれか。','例）人物 | ミオ | 20代前半の女性。黒いショートボブ、紺のコート、赤い傘');return L.join('\n')}
function parseRefs(t){const L=[],er=[],wa=[],K={人物:'person',登場人物:'person',場所:'place',背景:'place',小物:'item',アイテム:'item',画風:'look',画風の見本:'look'};let dup=0;
  for(const raw of t.split(/\r?\n/)){const m=raw.replace(/\*\*/g,'').match(/^[\s|・*\-\d.]*(登場人物|人物|場所|背景|小物|アイテム|画風の見本|画風)\s*[|｜]\s*([^|｜]+?)\s*[|｜]\s*(.+?)[\s|]*$/);if(!m)continue;const o={kind:K[m[1]],name:m[2].slice(0,60),desc:m[3].slice(0,1000)};if([...P.refs,...L].some(x=>x.kind===o.kind&&x.name.trim()===o.name))dup++;else L.push(o)}
  if(!L.length)er.push(dup?'もうあるものばかりです':'「人物 | 名前 | 見た目」の形の行が見つかりません');if(L.length+P.refs.length>REF_MAX)er.push('全部で'+REF_MAX+'個までです（今 '+P.refs.length+'個、返事に '+L.length+'個）');if(dup&&L.length)wa.push('もうある '+dup+'個は、そのまま残します');return{L,er,wa}}
function vRefs(){const n=P.refs.filter(x=>x.img).length,x=refBy(selR)||P.refs[0],lo=loreLeft();selR=x?x.id:'';
  return`<div class="rwrap"><div class="pnrow"><span>画像 <b class="num" style="font-size:20px;color:var(--acc)">${n}</b> / ${P.refs.length}</span><button class="pri" data-act="rask">挙げてもらう文をコピー</button><button data-act="rpaste">返事を貼り付ける</button></div>
  <div class="pnrow"><span class="dim">自分で足す</span>${Object.keys(RK).map(k=>`<button class="tagb" style="--k:${RK[k][1]}" data-radd="${k}">＋${RK[k][0]}</button>`).join('')}</div>
  ${lo.length?`<div class="pnrow lor"><span class="dim">『${esc(P.src.title)}』から</span>${lo.map(o=>`<button class="tagb" style="--k:${RK[o[2]][1]}" data-rlore="${o[0]}">＋${esc(o[1])}</button>`).join('')}</div>`:''}
  ${P.refs.length?`<div class="rshelf">${P.refs.map(q=>`<button class="rtile" data-ref="${esc(q.id)}" aria-pressed="${q===x}" style="--k:${RK[q.kind][1]}"><span class="rim">${thumb(q)}</span><small>${RK[q.kind][0]}</small><b>${esc(refName(q))}</b></button>`).join('')}</div>${vRef(x)}`:'<div class="pnempty" style="height:auto;padding:34px 16px"><h3>主人公や場所の「お手本の絵」を決めます</h3><p class="dim" style="font-size:13px;max-width:440px">先に1枚ずつ作っておき、カットを生成するときに一緒に渡すと、顔や服が変わりにくくなります</p></div>'}</div>`}
function vRef(x){const used=P.cuts.map((c,i)=>cutRefs(c).includes(x)?i+1:0).filter(Boolean);
  return`<div class="pncard rdet" style="--k:${RK[x.kind][1]}"><button class="rbig" data-act="rpick" aria-label="画像を選ぶ">${thumb(x)}</button><div class="rform">
  <div class="rtop"><label class="pnf">種類<select data-rk>${opt(x.kind,Object.keys(RK).map(k=>[k,RK[k][0]]))}</select></label><label class="pnf">名前（コンテに出てくる呼び方）<input type="text" data-r="name" maxlength="60" value="${esc(x.name)}" placeholder="${x.kind==='person'?'ミオ':x.kind==='place'?'駅のホーム':x.kind==='item'?'赤い傘':'夜のフィルム調'}"></label></div>
  <label class="pnf">見た目（いつも同じにしたい特徴）<textarea data-r="desc" rows="3" maxlength="5000" placeholder="${x.kind==='person'?'20代前半。黒いショートボブ、紺のコート、赤い傘':x.kind==='place'?'雨の夜の無人駅。青緑の蛍光灯、濡れた床':'色・形・素材・光'}">${esc(x.desc)}</textarea></label>
  <label class="pnf">画像を作る文（上の内容から自動。書き換えられます）<textarea data-r="prompt" id="pnRP" rows="4" maxlength="20000">${esc(refPromptOf(x))}</textarea></label>
  <div class="pnrow"><button class="pri" data-act="rcp">文をコピー</button><button data-act="rpick">${x.img?'画像を替える':'画像を選ぶ'}</button>${x.img?'<button data-act="rci">画像をコピー</button><button data-act="rsv">画像を保存</button>':''}${x.prompt?'<button data-act="rauto">自動の文に戻す</button>':''}<button data-act="rdel">この項目を消す</button></div>
  <p class="dim">画像は、貼り付け（Ctrl+V）やドラッグでも入ります。${used.length?'使うカット：'+used.join('・'):P.cuts.length?'まだどのカットでも使っていません':''}</p></div></div>`}
/* カットの生成：このカットに渡す基準画像 */
/* ブラウザは一度に1枚しかコピーできない。続けて渡せるように、押すたびに次の画像をコピーする */
let cping=false,nextIm=null; // {c:カットの id, k:次に写す番号}
const imsOf=c=>cutRefs(c).filter(x=>x.img),nextK=c=>nextIm&&nextIm.c===c.id&&nextIm.k<imsOf(c).length?nextIm.k:0;
const nextTx=c=>{const L=imsOf(c),k=nextK(c),end=nextIm&&nextIm.c===c.id&&nextIm.k>=L.length;return end?'全部コピーしました（最初から）':`${k+1} / ${L.length}枚目をコピー：${refName(L[k])}`};
async function copyNext(x){const c=P.cuts[selC],L=imsOf(c),k=x?L.indexOf(x):nextK(c);if(k<0||!L[k]||cping)return;cping=true;let ok;try{ok=await copyImg(L[k])}finally{cping=false}if(!ok)return;nextIm={c:c.id,k:k+1};const b=$('pnCnx');if(b&&P.cuts[selC]===c)b.textContent=nextTx(c)}
async function saveAll(){const L=imsOf(P.cuts[selC]),n='カット'+(selC+1);for(let i=0;i<L.length;i++){await saveImg(L[i],n+'_'+(i+1));await new Promise(r=>setTimeout(r,300))}toast(L.length+'枚を保存しました。ダウンロードのフォルダでまとめて選べます')}
function vCutRefs(c){if(!P.refs.length)return'<div class="pnrow"><span class="dim">基準画像を作っておくと、人物や場所の見た目がそろいやすくなります</span><button data-mk="ref">基準画像へ</button></div>';
  const L=cutRefs(c),rest=P.refs.filter(x=>!L.includes(x)),im=L.filter(x=>x.img).length;let k=0;
  return`<div class="pncard"><div class="pnrow"><b>一緒に渡す基準画像</b><span class="dim">${c.refs?'手で選択中':'コンテに出てくる名前から自動'}</span>${c.refs?'<button data-act="cauto">自動に戻す</button>':''}</div>
  <div class="crefs">${L.map(x=>`<div class="cref" style="--k:${RK[x.kind][1]}"><button class="rim" data-cimg="${esc(x.id)}" aria-label="${esc(refName(x))}の画像をコピー">${thumb(x)}${x.img?`<i>${++k}</i>`:''}</button><span>${esc(refName(x))}</span><button class="x" data-coff="${esc(x.id)}" aria-label="${esc(refName(x))}を外す">×</button></div>`).join('')||'<span class="dim">なし</span>'}</div>
  ${rest.length?`<div class="pnrow"><span class="dim">足す</span>${rest.map(x=>`<button class="tagb" style="--k:${RK[x.kind][1]}" data-con="${esc(x.id)}">＋${esc(refName(x))}</button>`).join('')}</div>`:''}
  ${im>1?`<div class="pnrow" style="margin-top:8px"><button id="pnCnx" data-act="cnx">${esc(nextTx(c))}</button><button data-act="csv">${im}枚まとめて保存</button></div>`:''}${im?`<p class="dim" style="margin-top:8px">${im>1?'コピーは1枚ずつです。左のボタンを押すたびに次の画像に進むので、「押す → 貼る」をくり返します':'画像を押すとコピーできます'}</p>`:''}${L.length?`<details class="srcv"><summary>プロンプトの後ろに付く文</summary><div>${esc(refLine(c))||'なし'}</div></details>`:''}${im>REF_MANY?`<p class="warn">${im}枚あります。一度に渡せる枚数は、動画の AI やモデルで変わります（7枚までのものもあります）</p>`:''}</div>`}
async function copyImg(x){const b=x&&x.img&&await getImg(x.img);if(!b){toast('画像がありません');return}
  try{const bm=await createImageBitmap(b),c=document.createElement('canvas');c.width=bm.width;c.height=bm.height;c.getContext('2d').drawImage(bm,0,0);bm.close();const g=await new Promise(z=>c.toBlob(z,'image/png'));await navigator.clipboard.write([new ClipboardItem({'image/png':g})]);toast(refName(x)+' の画像をコピーしました');return true}catch(_){toast('画像をコピーできませんでした。「画像を保存」を使ってください')}}
async function saveImg(x,nm){const b=x&&x.img&&await getImg(x.img);if(!b){toast('画像がありません');return}const a=document.createElement('a'),u=URL.createObjectURL(b);a.href=u;a.download=(nm||'基準')+'_'+refName(x).replace(/[\\/:*?"<>|\s]+/g,'_')+'.jpg';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),30000)}

/* ---------- 小節の時刻 ---------- */
let gkey='',G=null;
function grid(){
  const s=P.song;if(!s)return{bars:[],beats:[]};
  const k=[s.mode,s.bpm,s.off,s.beats,s.dur,s.mode==='manual'?s.heads.join():''].join('|');if(k===gkey)return G;
  const bars=[],beats=[];
  if(s.mode==='manual')for(let i=0;i<s.heads.length-1;i++)bars.push([s.heads[i],s.heads[i+1]]);
  else{const L=60/s.bpm*s.beats,n=Math.max(1,Math.ceil((s.dur-s.off)/L-.02));for(let i=0;i<n;i++)bars.push([s.off+i*L,Math.min(s.dur,s.off+(i+1)*L)])}
  const L0=60/s.bpm;
  for(const[a,b]of bars){const st=s.mode==='manual'?(b-a)/s.beats:L0;for(let j=0;j<s.beats;j++){const t=a+j*st;if(t<s.dur)beats.push({t,h:j===0,j})}}
  gkey=k;return G={bars,beats}}
function barAt(t){const B=grid().bars;let a=0,b=B.length-1,r=-1;while(a<=b){const m=(a+b)>>1;if(B[m][0]<=t+1e-4){r=m;a=m+1}else b=m-1}return r>=0&&t<B[r][1]+1e-4?r:r>=0?B.length:-1}
/* 使う範囲に入る小節（番号は0から）。範囲がなければ全部 */
function span(){const B=grid().bars,u=P.song&&P.song.use;if(!B.length)return[0,-1];if(!u)return[0,B.length-1];let f=B.findIndex(b=>b[0]>=u[0]-.02),l=-1;for(let i=0;i<B.length;i++)if(B[i][1]<=u[1]+.02)l=i;return f<0||l<f?[0,-1]:[f,l]}
/* 区間：タグは「その小節から始まる」という印。次の印まで続く */
function secs(){const n=grid().bars.length,t=P.song?P.song.tags:{},ks=Object.keys(t).map(Number).filter(k=>k<=n).sort((a,b)=>a-b),r=[];if(!n)return r;if(!ks.length||ks[0]>1)r.push({tag:'',a:0,b:(ks[0]||n+1)-2});ks.forEach((k,i)=>r.push({tag:t[k],a:k-1,b:(ks[i+1]||n+1)-2}));return r}
const secAt=i=>secs().find(s=>i>=s.a&&i<=s.b)||null,colAt=i=>{const s=secAt(i);return s&&TC[s.tag]||NOC};
/* 時刻の決め方を大きく変えるとき：区間とコンテを、同じ時刻に近い小節へ付け直す */
function remap(change){
  const s=P.song,old=grid().bars.map(b=>b[0]),ot={...s.tags},pc=placed().map(c=>({c,t:old[c.a]}));change();gkey='';const nb=grid().bars.map(b=>b[0]);if(!nb.length)return;
  const near=t=>{let m=0;nb.forEach((x,i)=>{if(Math.abs(x-t)<Math.abs(nb[m]-t))m=i});return m};
  const nt={};for(const k in ot){const t=old[k-1];if(t==null||t<nb[0]-1||t>nb[nb.length-1]+2)continue;nt[near(t)+1]=ot[k]}s.tags=nt;
  if(pc.length&&pc.every(x=>x.t!=null)){const at=pc.map(x=>near(x.t));P.cuts=pc.map((x,i)=>({...x.c.c,n:Math.max(1,i<at.length-1?at[i+1]-at[i]:x.c.c.n)}))}}

/* ---------- 曲を読み込む ---------- */
function sample(sr=44100){ // 試すための音（120 BPM・頭の無音0.5秒・16小節）
  const T=32.5,x=new Float32Array(T*sr|0),add=(t,l,fn)=>{const s=t*sr|0;for(let i=0;i<l*sr&&s+i<x.length;i++)x[s+i]+=fn(i/sr)};let sd=7;const rnd=()=>(sd=sd*16807%2147483647)/1073741823-1;
  for(let b=0;b<64;b++){const t=.5+b*.5,q=b%4,lv=b<8?.45:b<32?.75:1;
    if(q!==3||b%8===7)add(t,.25,s=>lv*.7*(q?.7:1)*Math.exp(-s*14)*Math.sin(2*Math.PI*(48*s+6*(1-Math.exp(-s*30)))));
    if(q%2&&b>=8)add(t,.18,s=>lv*.3*Math.exp(-s*22)*rnd());
    for(const h of[0,.25])add(t+h,.05,s=>.1*lv*Math.exp(-s*70)*rnd());
    const f=[55,55,43.65,49][(b>>2)%4];add(t+.25,.22,s=>.22*lv*Math.exp(-s*5)*Math.sin(2*Math.PI*f*2*s))}
  return x}
let ctx=null,buf=null;const audio=()=>ctx||(ctx=new(window.AudioContext||window.webkitAudioContext)());
const toMono=b=>{const m=new Float32Array(b.length),C=b.numberOfChannels;for(let c=0;c<C;c++){const d=b.getChannelData(c);for(let i=0;i<m.length;i++)m[i]+=d[i]/C}return m};
const mkBuf=(m,sr)=>{const b=audio().createBuffer(1,m.length,sr);b.copyToChannel(m,0);return b};
function peaks(m,sr){const k=sr/PR,n=Math.ceil(m.length/k),f=new Float32Array(n);let mx=1e-6;for(let i=0;i<n;i++){let p=0;for(let j=i*k|0,e=Math.min(m.length,(i+1)*k|0);j<e;j++){const v=Math.abs(m[j]);if(v>p)p=v}f[i]=p;if(p>mx)mx=p}return Uint8Array.from(f,v=>Math.round(v/mx*255))}
function analyze(m,sr){return new Promise(res=>{const local=()=>setTimeout(()=>{try{res(window.analyzeBPM(m,sr))}catch(_){res(null)}},30);
  try{const u=URL.createObjectURL(new Blob(['onmessage=e=>postMessage(('+window.analyzeBPM+')(e.data.x,e.data.sr))'])),w=new Worker(u),end=()=>{w.terminate();URL.revokeObjectURL(u)};w.onmessage=e=>{res(e.data);end()};w.onerror=e=>{e.preventDefault();end();local()};w.postMessage({x:m,sr})}catch(_){local()}})}
async function openSong(f){
  if(rec||busy)return;const g=++gen,same=P.song&&P.song.kind==='file'&&P.song.name===f.name&&P.song.size===f.size&&P.song.pk;
  if(f.size>BYTES_MAX){toast('ファイルが大きすぎます（200MB まで）');return}
  halt();files.set(f.name+'|'+f.size,f);if(phase==='plan'&&sub==='music')sub='song';H.relink('bgm',f);if(same){buf=null;render();toast('曲をつなぎました');return}
  busy='曲を読み込んでいます…';render();
  try{const b=await audio().decodeAudioData(await f.arrayBuffer());if(g!==gen)return;
    if(b.duration>DUR_MAX)throw new Error('long');await newSong({name:f.name,size:f.size,kind:'file'},toMono(b),b.sampleRate,b,g)}
  catch(e){if(g!==gen)return;busy='';render();toast(e.message==='long'?'20分までの曲に対応しています':'読み込めませんでした。MP3 か WAV で試してください')}}
async function newSong(info,m,sr,b,g){
  busy='BPM と小節の頭を調べています…';render();const pk=peaks(m,sr),r=await analyze(m,sr);if(g!==gen)return;
  busy='';buf=b;cur=0;loop=null;gkey='';view.a=0;view.w=12;
  P.song={...info,dur:m.length/sr,bpm:r?r.bpm:120,off:r?Math.max(0,+r.offset.toFixed(3)):0,beats:4,mode:'auto',heads:[],tags:{},cand:r?r.cand.slice(1):[],use:null,ok:false,pk};
  sub='song';mark();render();
  toast(!r?'拍が分かりませんでした。「手動で頭拍を取る」で作れます':r.steady<.6?'テンポが揺れているようです。ずれるときは「手動で頭拍を取る」へ':r.bpm+' BPM と推定しました。クリック音で確かめてください')}
async function getBuf(){
  if(buf)return buf;const s=P.song;if(!s||s.kind==='none')return null;
  if(s.kind==='sample')return buf=mkBuf(sample(),44100);
  const f=files.get(fkey(s));if(!f){toast('同じ曲のファイルを選ぶと再生できます：'+s.name);$('pnFile').click();return null}
  const g=gen;try{const b=await audio().decodeAudioData(await f.arrayBuffer());return g===gen&&P.song===s?buf=b:null}catch(_){toast('曲を読み込めませんでした');return null}}

/* ---------- 再生とクリック（曲と同じ時計で予約する。引き継ぎ書 7・8章の直しを守る） ---------- */
let playing=null,cur=0,loop=null,timer=0,raf=0,click=true,rec=null;
const loopT=t=>loop&&playing&&playing.lp&&t>=loop.b?loop.a+(t-loop.a)%(loop.b-loop.a):t;
const curT=()=>playing&&playing.s?clamp(loopT(playing.from+ctx.currentTime-playing.t0),0,P.song.dur):cur;
const heardT=()=>playing&&playing.s?clamp(loopT(Math.max(playing.from,playing.from+ctx.currentTime-playing.t0-(ctx.outputLatency||0))),0,P.song.dur):cur;
async function play(from=cur){
  if(!P.song)return;halt();const b=await getBuf();if(!b||phase==='edit')return;halt();
  const c=audio(),p=playing={ck:new Set(),next:0};if(c.state!=='running')try{await c.resume()}catch(_){}
  if(playing!==p)return;const d=P.song.dur;if(from>=d-.05)from=0;if(loop&&(from<loop.a-.001||from>=loop.b))from=loop.a;from=Math.max(0,from);
  const s=c.createBufferSource();s.buffer=b;s.connect(c.destination);if(loop){s.loop=true;s.loopStart=loop.a;s.loopEnd=loop.b}
  p.t0=c.currentTime+.06;p.from=from;p.lp=!!loop;p.s=s;s.start(p.t0,from);sched();timer=setInterval(sched,40);playUI();frame()}
function halt(){clearInterval(timer);cancelAnimationFrame(raf);if(playing){const p=playing;if(p.s){cur=curT();try{p.s.stop()}catch(_){}p.s.disconnect()}p.ck.forEach(o=>{try{o.stop()}catch(_){}});playing=null}playUI()}
function stop(){halt();paint()}
function resched(){const p=playing;if(!p||!p.s)return;p.ck.forEach(o=>{try{o.stop()}catch(_){}});p.ck=new Set();p.next=Math.max(0,ctx.currentTime-p.t0);sched()}
function sched(){
  const p=playing;if(!p||!p.s)return;const el=ctx.currentTime-p.t0,lim=el+.15;if(p.next<el-.1)p.next=el; // 裏に回っていた間の分は飛ばす
  const B=grid().beats;
  while(p.next<lim){const t=loopT(p.from+p.next),end=p.lp?loop.b-t:1e9,seg=Math.min(lim-p.next,end),a=t-2e-6,z=t+seg-2e-6;
    if(click&&!rec&&!(phase==='make'&&mk==='lyr')){let i=0,j=B.length;while(i<j){const m=(i+j)>>1;if(B[m].t<a)i=m+1;else j=m}for(;i<B.length&&B[i].t<z;i++)tick(p.t0+p.next+B[i].t-t,B[i].h)}
    p.next+=seg===end?Math.max(seg,0)+1e-6:seg} // ループの終わりは必ず越えて進める（丸め誤差で終わらなくなるのを防ぐ）
  if(!p.lp&&p.from+el>=P.song.dur){halt();cur=0;if(rec)recEnd();else paint()}}
function tick(t,h){const o=ctx.createOscillator(),g=ctx.createGain(),s=playing.ck;t=Math.max(t,ctx.currentTime);o.frequency.value=h?1760:1100;g.gain.setValueAtTime(h?.6:.36,t);g.gain.exponentialRampToValueAtTime(.0005,t+.05);o.connect(g).connect(ctx.destination);o.start(t);o.stop(t+.06);s.add(o);o.onended=()=>s.delete(o)}
function seek(t){if(!P.song)return;t=clamp(t,0,P.song.dur-.01);if(playing)play(t);else{cur=t;if(t<view.a||t>view.a+view.w)view.a=t-view.w*.32;paint()}}
function setLoop(on){const was=playing,t=curT();loop=null;if(on){const i=clamp(barAt(t),0,grid().bars.length-1),s=secAt(i),B=grid().bars;if(s&&B[s.a]&&B[s.b][1]-B[s.a][0]>.2)loop={a:B[s.a][0],b:B[s.b][1],l:s}}if(was)play(t);const b=$('pnLoop');if(b)b.setAttribute('aria-pressed',!!loop);if(loop)toast((loop.l.a+1)+'〜'+(loop.l.b+1)+'小節をくり返します');paint()}
function playUI(){const b=$('pnPlay');if(b){b.innerHTML=playing?STOP:PLAY;b.classList.toggle('run',!!playing);b.setAttribute('aria-label',playing?'止める':'再生')}}
function frame(){cancelAnimationFrame(raf);if(!playing)return;paint();raf=requestAnimationFrame(frame)}

/* ---------- 波形と、再生に合わせて動く表示 ---------- */
const view={a:0,w:12};let drag=null,lastBar=-9,lastSec=null,userAt=0;
const cvs=c=>{const d=window.devicePixelRatio||1,w=c.clientWidth,h=c.clientHeight;if(c.width!==Math.round(w*d)||c.height!==Math.round(h*d)){c.width=Math.round(w*d);c.height=Math.round(h*d)}const g=c.getContext('2d');g.setTransform(d,0,0,d,0,0);g.clearRect(0,0,w,h);return[g,w,h]};
function pkMax(a,b){const p=P.song.pk;let m=0;for(let i=Math.max(0,a*PR|0),e=Math.max(i+1,b*PR|0);i<e&&i<p.length;i++)if(p[i]>m)m=p[i];return m/255}
function paint(){if(phase==='edit'||!P.song)return;const t=heardT();if($('pnWave'))paintSong(t);else if($('pnLyr'))paintLyr(t);else if($('pnHead'))paintSpine(t)}
function beatNow(t){const B=grid().beats;let i=0,j=B.length;while(i<j){const m=(i+j)>>1;if(B[m].t<=t+1e-4)i=m+1;else j=m}return i?{b:B[i-1],k:Math.exp(-(t-B[i-1].t)*9)}:null}
function paintSong(t){
  const s=P.song,B=grid().bars,bi=barAt(t),inB=bi>=0&&bi<B.length,bt=inB?beatNow(t):null,pulse=playing&&bt?bt.k:0,S=secs(),[uf,ul]=span();
  if(playing&&!drag)view.a=t-view.w*.32;view.w=clamp(view.w,1,s.dur);view.a=clamp(view.a,0,Math.max(0,s.dur-view.w));
  let[g,w,h]=cvs($('pnWave'));const X=x=>(x-view.a)/view.w*w,top=22,mid=(h+top)/2,amp=(h-top)/2-5;
  const col=x=>{const c=S.find(q=>x>=B[q.a][0]&&x<B[q.b][1]);return c&&TC[c.tag]||NOC};
  for(const q of S){const a=X(B[q.a][0]),b=X(B[q.b][1]);if(b<0||a>w)continue;const c=TC[q.tag]||NOC;g.globalAlpha=.1;g.fillStyle=c;g.fillRect(a,top,b-a,h);if(q.tag){g.globalAlpha=1;g.fillRect(a,0,b-a-1,3)}}
  g.globalAlpha=1;if(inB){g.fillStyle='rgba(255,255,255,'+(.05+.1*pulse)+')';g.fillRect(X(B[bi][0]),top,X(B[bi][1])-X(B[bi][0]),h)}
  if(s.pk)for(let x=0;x<w;x+=4){const a=view.a+x/w*view.w,b=view.a+(x+4)/w*view.w,v=pkMax(a,b),near=playing?Math.exp(-Math.abs(x-X(t))/60)*pulse:0,hh=Math.max(1,v*amp*(.86+.3*near));g.globalAlpha=a<=t?1:.42+.5*near;g.fillStyle=col(a);g.fillRect(x,mid-hh,3,hh*2)}
  g.globalAlpha=1;const px=B.length?(B[0][1]-B[0][0])/view.w*w:99,step=[1,2,4,8,16,32,64].find(q=>q*px>=34)||128;g.font='700 12px Rajdhani,sans-serif';g.textBaseline='middle';
  if(px/s.beats>9){g.fillStyle='rgba(255,255,255,.13)';for(const b of grid().beats)if(!b.h){const x=X(b.t);if(x>0&&x<w)g.fillRect(x,top,1,h)}}
  B.forEach((b,i)=>{if(i%step)return;const x=X(b[0]);if(x<-30||x>w)return;g.fillStyle=i?'rgba(255,255,255,.55)':'#ff5c8d';g.fillRect(x,i?6:3,i?1:2,h);g.fillStyle=i===bi?'#fff':'#a9b8c1';g.fillText(i+1,x+5,13)});
  if(s.use){g.fillStyle='rgba(3,6,9,.72)';const a=X(s.use[0]),b=X(s.use[1]);if(a>0)g.fillRect(0,top,a,h);if(b<w)g.fillRect(b,top,w-b,h)}
  if(rec){g.fillStyle='#ff2f6e';for(const x of rec.taps)g.fillRect(X(x)-1,top,3,h)}
  const p=X(t);g.shadowColor='#ff2f6e';g.shadowBlur=10+24*pulse;g.fillStyle='#ff5c8d';g.fillRect(p-1.5,4,3,h);g.beginPath();g.arc(p,8,5+3*pulse,0,7);g.fill();g.shadowBlur=0;
  [g,w,h]=cvs($('pnOver'));if(s.pk)for(let x=0;x<w;x+=2){const a=x/w*s.dur,v=pkMax(a,(x+2)/w*s.dur)*(h/2-2);g.globalAlpha=a<=t?1:.4;g.fillStyle=col(a);g.fillRect(x,h/2-v,1.5,v*2)}
  g.globalAlpha=1;g.fillStyle='rgba(255,255,255,.14)';g.fillRect(view.a/s.dur*w,0,Math.max(3,view.w/s.dur*w),h);g.fillStyle='#ff5c8d';g.fillRect(t/s.dur*w-1,0,2,h);
  $('pnDeck').style.setProperty('--pulse',pulse.toFixed(2));$('pnPos').innerHTML=(inB?(bi+1)+'小節 '+(bt.b.j+1)+'拍':bi<0?'1小節目の前':'おわり')+'<small>'+fmt(t)+' / '+fmt(s.dur)+'</small>';
  const nx=$('pnNext');if(nx){const q=nextTag();if(nx.dataset.q!==q){nx.dataset.q=q;nx.textContent=q?'次は '+TN[q]:'区間は全部付きました';nx.disabled=!q;nx.style.setProperty('--k',TC[q]||NOC)}}
  const L=$('pnLamps').children;for(let i=0;i<L.length;i++)L[i].classList.toggle('on',!!(playing&&inB&&bt.b.j===i&&bt.k>.12));
  const sc=inB?secAt(bi):null,sn=sc?sc.tag:'',id=sc?sc.a+sn:'';if(id!==lastSec){lastSec=id;const e=$('pnSec');e.textContent=TN[sn]||'';$('pnDeck').style.setProperty('--sc',TC[sn]||NOC);e.classList.remove('pop');if(playing&&sn){void e.offsetWidth;e.classList.add('pop')}}
  const row=$('pnRows')&&$('pnRows').children[bi],box=$('pnTbl');
  if(bi!==lastBar||row&&!row.classList.contains('on')){const o=$('pnRows')&&$('pnRows').querySelector('.on');if(o)o.classList.remove('on');lastBar=bi;if(row&&inB){row.classList.add('on');if(playing&&Date.now()-userAt>3000){const y=row.offsetTop-box.clientHeight*.38;if(Math.abs(box.scrollTop-y)>4)box.scrollTo({top:y,behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'auto':'smooth'})}}}
  if(row&&inB)row.style.setProperty('--pg',((t-B[bi][0])/(B[bi][1]-B[bi][0])*100).toFixed(1)+'%')}

/* ---------- カット ---------- */
const newCut=(n,text,o)=>({n,text:text||'',prompt:'',view:'',dir:null,st:0,refs:null,file:null,...o,id:uid()});
/* カットに付けた動画。ファイルそのものは保存しない（編集の素材と同じ）。開き直したら、同じファイルを選ぶとつながる */
const vfiles=new Map(),vurl=new Map(),vth=new Map();
const vUrl=f=>{const k=fkey(f);if(!vurl.has(k)&&vfiles.has(k))vurl.set(k,URL.createObjectURL(vfiles.get(k)));return vurl.get(k)||''};
let taking=false;
/* 編集で素材をつなぎ直したとき：構想の側も同じファイルにつなぐ（名前が変わっていたら、控えの中身まで書き換える） */
function relinked(type,ok,f,dur){const nk=fkey(f),nf={name:f.name,size:f.size},each=fn=>{fn(P);for(const h of hist){const q=JSON.parse(h.j);fn(q);h.j=JSON.stringify(q)}};
  if(type==='video'){if(!P.cuts.some(c=>c.file&&fkey(c.file)===ok))return;vfiles.set(nk,f);if(nk!==ok){if(vth.has(ok))vth.set(nk,vth.get(ok));each(q=>{for(const c of q.cuts)if(c.file&&fkey(c.file)===ok)c.file={...c.file,...nf,dur,off:Math.min(c.file.off,Math.max(0,dur-.2))}})}}
  else if(type==='bgm'&&P.song&&P.song.kind==='file'&&fkey(P.song)===ok){if(nk!==ok){if(Math.abs(dur-P.song.dur)>.15)return;each(q=>{if(q.song&&fkey(q.song)===ok)Object.assign(q.song,nf)})}files.set(nk,f)}}
async function readVid(f){if(f.type&&!f.type.startsWith('video/'))return null;const m=await H.probe(f);if(!m)return null;const k=fkey(f);vfiles.set(k,f);if(m.th)vth.set(k,m.th);await H.relink('video',f);return{name:f.name,size:f.size,dur:m.dur,off:0}}
function putVid(id,v){const c=P.cuts.find(x=>x.id===id);if(!c)return false;if(!c.file||fkey(c.file)!==fkey(v))c.file=v;if(c.st===0||c.st===3)c.st=1;return true}
async function takeVids(list,one){
  const L=[...list].filter(f=>!f.type||f.type.startsWith('video/'));if(!L.length){toast('動画のファイルを選んでください');return}if(taking){toast('読み込みの途中です');return}
  if(!P.cuts.length){toast('先にコンテを作ってください');return}
  taking=true;let ok=0,re=0,bad=0,extra=0;const ids=P.cuts.map(c=>c.id);
  try{
    if(L.length===1&&one){toast('動画を読み込んでいます…');const v=await readVid(L[0]);if(v&&putVid(one,v))ok++;else bad++}
    else{L.sort((a,b)=>a.lastModified-b.lastModified||a.name.localeCompare(b.name,'ja',{numeric:true}));
      const cutBy=id=>P.cuts.find(c=>c.id===id),filled=new Set(ids.filter(id=>cutBy(id)&&cutBy(id).file)),wait=[];let n=0;
      for(const f of L){toast('動画を読み込んでいます… '+(++n)+' / '+L.length);const v=await readVid(f);if(!v){bad++;continue}
        if(ids.some(id=>{const c=cutBy(id);return c&&c.file&&fkey(c.file)===fkey(v)})){re++;continue} // もう付いている動画＝つなぎ直し
        const m=f.name.match(/(?:カット|cut)[\s_-]*0*(\d{1,3})(?!\d)/i)||f.name.match(/^0*(\d{1,3})(?=[\s_.\-])/),id=m&&ids[+m[1]-1];
        if(id&&!filled.has(id)){if(putVid(id,v)){filled.add(id);ok++}}else wait.push(v)}
      for(const v of wait){const id=ids.find(x=>!filled.has(x));if(!id||!putVid(id,v)){extra++;continue}filled.add(id);ok++}}
  }finally{taking=false}
  if(ok)mark();if(phase==='make')render();
  toast([ok&&ok+'本をカットに付けました',re&&re+'本をつなぎ直しました',extra&&extra+'本は空いているカットがなく、付けていません',bad&&bad+'本は読み込めませんでした'].filter(Boolean).join('。')||'動画は変わっていません')}
/* 並べる中身：カットの長さは小節の時刻そのもの。最初の小節の前（2秒まで）は、範囲を決めていなければ最初のカットに足す */
function layout(){const B=grid().bars,[f,l]=span(),s=P.song,all=placed(),C=all.filter(o=>!o.over&&B[o.a]);if(!C.length)return null;
  const lead=!s.use&&f===0&&B[0][0]>.02&&B[0][0]<=2?B[0][0]:0,t0=B[C[0].a][0]-lead,last=C[C.length-1].b,t1=B[last][1];
  const items=C.map((o,i)=>({cid:o.c.id,label:'カット '+(o.i+1),text:o.c.text,len:B[o.b][1]-B[o.a][0]+(i?0:lead),file:o.c.file&&{...o.c.file,off:Math.max(0,o.c.file.off-(i?0:lead))},f:o.c.file&&vfiles.get(fkey(o.c.file))||null,no:o.i+1}));
  return{items,over:all.length-C.length,rest:l-last,t0,t1,song:s.kind==='file'?{name:s.name,size:s.size,dur:s.dur,off:t0,out:Math.min(t1,s.dur),fade:t1<s.dur-.05,f:files.get(fkey(s))||null}:null}}
function openLay(){if(taking){toast('動画の読み込みが終わってから並べてください');return}const y=layout();if(!y){toast('先にコンテを作ってください');return}
  const I=y.items,no=I.filter(x=>!x.file),sh=I.filter(x=>x.file&&x.file.dur<x.len-.03),un=I.filter(x=>x.file&&!x.f&&!H.linked(x.file)),e=H.clipInfo(),nm=L=>L.slice(0,12).map(x=>x.no).join('・')+(L.length>12?' ほか':'');
  $('pnLayB').innerHTML=`<p style="font-size:16px"><b class="num">${I.length}</b>カット・<b class="num">${fmt(I.reduce((a,x)=>a+x.len,0))}</b>${P.song.ok?'':'<br><span class="warn">小節がまだ確定していません。後で小節を直すと、並べ直しが要ります</span>'}</p>
  <ul>${[no.length?`動画がまだのカット ${nm(no)}：「カット${no[0].no}」と書いた仮の絵で場所を取ります`:'全部のカットに動画があります',sh.length&&`長さが足りないカット ${nm(sh)}：最後のコマで止めて、次のカットの頭をずらしません`,un.length&&`つながっていない動画 ${nm(un)}：並べた後に「素材をつなぎ直す」で選びます`,y.over&&`使う範囲からはみ出したカット ${y.over}個は並べません`,y.rest>0&&`後ろの${y.rest}小節にはカットがないので、そこで終わります`,y.song?(y.song.f||H.linkedBgm(y.song)?'曲も BGM に、頭をそろえて入れます':'曲も BGM に入れます（ファイルは、並べた後に選び直します）'):P.song.kind==='sample'?'試しの音は入れません':''].filter(Boolean).map(x=>'<li>'+x+'</li>').join('')}</ul>
  <label class="pnf">動画に付いている音<select id="pnMute"><option value="1" ${y.song?'selected':''}>消す（曲だけにする）</option><option value="" ${y.song?'':'selected'}>残す</option></select></label>
  ${e.n?`<p class="warn">「全部並べる」は、今の動画トラックの ${e.n}本と置き換わります（編集の「元に戻す」で戻せます）。テキストと声はそのままです</p>`:''}`;
  $('pnLaySwap').classList.toggle('hidden',!I.some(x=>x.file&&e.cids.has(x.cid)));$('pnLay').classList.add('open')}
async function doLay(mode){const y=layout();if(!y||taking)return;const mute=!!$('pnMute').value;closeDlg();halt();taking=true;let m='';try{m=await H.arrange({...y,mute,mode})}catch(_){m=''}finally{taking=false}
  if(m===''){toast('並べられませんでした');return}if(m.none){toast('変わったカットはありません');return}if(setPhase('edit'))toast(m.msg)}
function vVid(o,c,sec){const f=c.file,k=fkey(f),u=f?vUrl(f):'',av=f?f.dur-f.off:0;
  return`<div class="pncard"><div class="pnrow"><b>できた動画</b>${f?`<span class="dim">${esc(f.name)}・${f.dur.toFixed(1)}秒</span>`:'<span class="dim">ここに動画を落としても入ります</span>'}</div>
  ${u?`<video id="pnVid" src="${u}#t=${f.off}" controls playsinline preload="metadata"></video>`:f&&vth.has(k)?`<img class="vimg" src="${vth.get(k)}" alt="">`:''}
  ${f&&!u?'<p class="warn">開き直したので、再生するには同じファイルを選び直します</p>':''}
  ${f&&f.dur>sec+.1?`<label class="pnf">使い始め <span class="num" id="pnOffV">${f.off.toFixed(1)}秒から ${sec.toFixed(1)}秒間</span><input type="range" data-off min="0" max="${(f.dur-sec).toFixed(2)}" step="0.05" value="${Math.min(f.off,f.dur-sec)}"></label>`:''}
  ${f&&av<sec-.03?`<p class="warn">${(sec-av).toFixed(1)}秒足りません。並べるときは、最後のコマで止めて埋めます</p>`:''}
  <div class="pnrow" style="margin-top:8px"><button data-act="vpick">${f?'動画を替える':'動画を選ぶ'}</button>${f?'<button data-act="vx">外す</button>':''}</div></div>`}
function placed(){let at=span()[0];const l=span()[1];return P.cuts.map((c,i)=>{const o={c,i,a:at,b:at+c.n-1};at+=c.n;o.over=o.b>l;return o})}
const secOf=o=>{const B=grid().bars,a=B[o.a],b=B[Math.min(o.b,B.length-1)];return a&&b?Math.max(0,b[1]-a[0]):0};
function autoCuts(){
  const[f,l]=span(),B=grid().bars,out=[];if(l<f)return;
  for(const s of secs()){const a=Math.max(f,s.a),b=Math.min(l,s.b);let i=a;while(i<=b){let n=Math.min(split,b-i+1);while(n>1&&B[i+n-1][1]-B[i][0]>CUT_MAX)n--;out.push(newCut(n));i+=n}}
  P.cuts=out;selC=0;mark();render()}
const lookLine=()=>[P.brief.look,P.brief.feel&&'雰囲気：'+P.brief.feel].filter(Boolean).join('。');
const promptOf=c=>c.prompt||autoPrompt(c);
/* ---------- 演出：秒ごとの動き・視点・カメラ（c.dir）。秒はアプリが計算して渡す ---------- */
const VIEWS=['正面','斜め前','真横','斜め後ろ','真後ろ','見上げる（低い位置から）','見下ろす（高い位置から）','真上','肩ごし','本人の目線','手元のアップ','足元のアップ','顔のアップ','遠景（人物は小さく）'];
const DIR_STEP=6,s1=x=>+x.toFixed(1),maxBeats=t=>clamp(Math.floor(t/1.3),1,5);
const cutSec=c=>{const o=P.song&&placed().find(o=>o.c===c);return o?secOf(o):0};
const stale=(c,sec)=>!!c.dir&&(c.dir.t!==c.text||Math.abs(c.dir.sec-sec)>.15);
/* 手で書いたプロンプトと、採用した動画のカットは、まとめて頼む対象にしない */
const canDir=()=>placed().filter(o=>!o.over&&o.c.text.trim()&&o.c.st!==2&&!(o.c.prompt&&!o.c.dir));
const needDir=()=>canDir().filter(o=>!o.c.dir||stale(o.c,secOf(o)));
function loadDir(d){const t=(x,n)=>typeof x==='string'?x.slice(0,n):'';if(!d||typeof d!=='object'||!Array.isArray(d.beats))return null;
  const beats=d.beats.filter(b=>b&&isN(b.a,0,999)&&isN(b.b,0,999)&&b.b>b.a&&typeof b.x==='string').slice(0,20).map(b=>({a:b.a,b:b.b,x:b.x.slice(0,2000)}));
  return beats.length&&isN(d.sec,0,9999)?{cam:t(d.cam,1000),mouth:t(d.mouth,500),still:t(d.still,3000),beats,t:t(d.t,20000),sec:d.sec}:null}
function autoPrompt(c){const sec=cutSec(c),d=c.dir;if(!d&&!c.text.trim())return lookLine();const L=[(sec?s1(sec)+'秒の、':'')+'途中で切り替わらない1つづきの映像。'];
  if(c.view)L.push('視点：'+c.view);
  if(d){if(d.cam)L.push('カメラ：'+d.cam);L.push(...d.beats.map(b=>b.a+'〜'+b.b+'秒：'+b.x),d.beats[d.beats.length-1].b+'秒より後：そのままの状態で静かに続く。新しい動作を始めない');if(d.mouth)L.push('口：'+d.mouth);
    L.push('実際の速さで動く。早回しにしない。書いた動作だけを、書いた時間をかけて行い、ほかの動作を足さない。')}
  else L.push(c.text,'実際の速さで動く。早回しにしない。動作は1つだけを時間をかけて行い、動き出す前と終わった後に間を置く。');
  if(lookLine())L.push(lookLine());return L.join('\n')}
function dirPrompt(T){const b=P.brief,C=placed(),L=['あなたは映像監督です。決まったコンテをもとに、動画生成 AI に渡すための細かい演出を、カットごとに書いてください。','','# 企画'],add=(k,v)=>{if(String(v||'').trim())L.push('- '+k+'：'+String(v).trim())};
  add('ひとことで言うと',b.one);add('質感・画風',b.look);add('見終わった後の気持ち',b.feel);add('画面の比率',ratio());
  const N=P.refs.filter(x=>x.kind!=='look'&&x.name.trim());if(N.length)L.push('','# 人物・場所・小物（出てくるカットの「最初の絵」には、この名前をそのまま書く）',...N.map(x=>'- '+refName(x)+(x.desc.trim()?'：'+x.desc.trim().replace(/\n+/g,' '):'')));
  L.push('','# 全体の流れ（前後のつながりを見るため）',...C.filter(o=>!o.over).map(o=>`カット${o.i+1}（${s1(secOf(o))}秒）${o.c.view?o.c.view+'｜':''}${o.c.text||'（まだ空）'}`),
  '','# 今回書くカット',...T.map(o=>{const t=secOf(o);return`- カット${o.i+1}：0〜${s1(t)}秒。時間の区切りは${maxBeats(t)}個まで`}),
  '','# 決まり',
  '- コンテにない出来事を足さない。大きな動作は1カットに1つだけ。時間が余ったら、動作を増やさずに、間と細かい動きに使う',
  '- 1つの動作を「動き出す前の間 → 動き → 動きの余韻」に分け、秒数を付けて書く（短いカットは2つに減らしてよい）。感情を見せるカットは、間を長く取る',
  '- 1つの区切りは1秒以上。手を上げる・振り向くなどの動作には、実際に人がかける時間（1.5〜3秒）を取る',
  '- 区切りごとに、体のどこが、どちらへ、どのくらい、どんな速さで動くかを書く。視線・まぶた・指先・肩・重心・呼吸・髪や服の揺れまで書く。止まっている所は「動かない」と書く',
  '- 「悲しそうに」「印象的に」のような気持ちの言葉だけで済ませず、目に見える動きに直して書く',
  '- 視点（撮る向き・高さ・距離）を必ず書く。コンテの視点を守り、空いていれば決める。前のカットと同じ視点を続けない',
  '- カメラの動きは1カットに1つだけ。方向と速さも書く。動かさないなら「固定」と書く',
  '- 「最初の絵」は、0秒の瞬間の静止画の説明。その視点から何がどう見えるか（体の向き、見える側、手の位置、背景に入るもの、光の向き）を書く。動きは書かない',
  '- 歌う・話すカットでなければ、口は「閉じたまま」と書く',
  '','# 答え方','今回書くカットだけを、次の形で書く。前置きや説明は付けない。',
  '【カット番号】','視点：向き・高さ・距離','カメラ：動き方と速さ（または固定）','最初の絵：0秒の静止画の説明','0-○秒：動き','○-○秒：動き','口：閉じたまま','',
  '例）6秒のカット','【カット99】','視点：真横・目の高さ・胸から上','カメラ：固定','最初の絵：窓ぎわの席に座る女性を左の真横から見る。顔は画面の右向き。両手は机の上の封筒に重ねている。奥の窓から弱い朝の光','0-2秒：体は動かない。目は封筒に落としたまま、まばたきを1回。息に合わせて肩がわずかに上下する','2-4.5秒：右手の人差し指だけが、封筒のふちを左から右へゆっくりなぞる。ほかは動かない','4.5-6秒：指が角で止まる。目だけを窓の方へ上げ、そのまま止まる','口：閉じたまま');
  return L.join('\n')}
function parseDir(txt){const L=[],er=[],wa=[],C=placed(),K={視点:'view',カメラ:'cam',最初の絵:'still',口:'mouth'};let q=null,put=null;
  for(const raw of txt.split(/\r?\n/)){const t=raw.replace(/[０-９．]/g,c=>String.fromCharCode(c.charCodeAt(0)-65248)).replace(/\*\*|```\w*/g,'').trim();let m;if(!t){put=null;continue}
    if(m=t.match(/^[#\s]*[【\[]?\s*カット\s*(\d+)\s*(?:[】\]（(:：]|$)/)){q={no:+m[1],view:'',cam:'',still:'',mouth:'',beats:[]};L.push(q);put=null}
    else if(!q)continue;
    else if(m=t.match(/^[・*\-\s]*(視点|カメラ|最初の絵|口)\s*[:：]\s*(.+)$/)){const k=K[m[1]];q[k]=m[2];const z=q;put=x=>z[k]+=x}
    else if(m=t.match(/^[・*\-\s]*(\d+(?:\.\d+)?)\s*秒?\s*[-–—〜~ー－→]\s*(\d+(?:\.\d+)?)\s*秒?\s*[:：|｜]\s*(.+)$/)){const e={a:+m[1],b:+m[2],x:m[3]};q.beats.push(e);put=x=>e.x+=x}
    else if(put)put(t)}
  if(!L.length)return{L,er:['演出が見つかりません。「【カット1】」と「0-2秒：動き」の形の行が必要です'],wa};
  const seen=new Set();for(const q of L){const n='カット'+q.no,o=C[q.no-1],B=q.beats;if(!o){er.push(n+'：このコンテにありません');continue}if(seen.has(q.no)){er.push(n+'：2回出てきます');continue}seen.add(q.no);
    if(!B.length){er.push(n+'：「0-2秒：動き」の形の行がありません');continue}
    if(B.some((b,i)=>b.b<=b.a||i&&b.a<B[i-1].b-.05)){er.push(n+'：秒の順番が逆か、重なっています');continue}
    const t=secOf(o),e=B[B.length-1].b;if(e>t+.3)wa.push(`${n}：${s1(t)}秒なのに、${e}秒まで動きがあります`);else if(e<t-.6)wa.push(`${n}：${s1(t)}秒あるのに、${e}秒で終わっています`);
    if(B[0].a>.1||B.some((b,i)=>i&&b.a>B[i-1].b+.1))wa.push(n+'：秒が抜けている所があります');
    if(B.length>maxBeats(t))wa.push(`${n}：${s1(t)}秒に${B.length}個は詰め込みすぎです（${maxBeats(t)}個まで）`);else if(B.some(b=>b.b-b.a<.8)&&t>=2)wa.push(n+'：1秒より短い動きがあります');
    const no=[!q.view&&!o.c.view&&'視点',!q.cam&&'カメラ',!q.still&&'最初の絵'].filter(Boolean);if(no.length)wa.push(n+'：'+no.join('・')+'がありません')}
  return{L,er,wa}}
/* 頼むか貼るかの帯（カットの生成の先頭） */
function vDirBar(){const C=canDir(),n=needDir(),d=C.length-n.length;return`<div class="pncard"><div class="pnrow"><b>演出</b><span class="dim">秒ごとの動き・視点・カメラ　<b class="num">${d}</b> / ${C.length}カット</span></div>
  <div class="pnrow" style="margin-top:8px"><button data-act="dask" ${n.length?'':'disabled'}>${n.length?'頼む文をコピー（カット '+n.slice(0,DIR_STEP).map(o=>o.i+1).join('・')+'）':'全部のカットに付きました'}</button><button data-act="dpaste">返事を貼り付ける</button></div>
  <label class="pnf" style="margin-top:8px">動画の始め方<select data-via>${opt(P.via,[['still','視点に合わせた「最初の絵」を作って、そこから動かす'],['refs','基準画像をそのまま付ける（絵を作らない）']])}</select></label></div>`}
function vShot(c,sec){const d=c.dir,still=P.via==='still',old=stale(c,sec);return`${old?'<p class="warn">演出を付けた後に、カットの文か長さが変わりました。演出を頼み直してください</p>':!d&&!c.prompt?'<p class="warn">まだ演出がありません。このままだと、動きと視点は動画の AI 任せになります</p>':''}
  ${still?`<div class="pncard"><div class="pnrow"><b>① 最初の絵</b><span class="dim">${cutRefs(c).some(x=>x.img)?'下の基準画像と一緒に、画像の AI へ':'画像の AI へ'}</span></div><details class="srcv"><summary>文を見る</summary><div>${esc(stillPrompt(c))}</div></details><div class="pnrow" style="margin-top:8px"><button data-act="cps">最初の絵を作る文をコピー</button></div></div>`:''}`}
const ratio=()=>{const r=$('ratio');return r.options[r.selectedIndex].text};
function contePrompt(){
  const b=P.brief,s=P.song,B=grid().bars,[f,l]=span(),L=[];const add=(k,v)=>{if(String(v||'').trim())L.push('- '+k+'：'+String(v).trim())};
  L.push('あなたは映像監督です。次の企画と曲の構成をもとに、動画のコンテ（字コンテ）を作ってください。','','# 企画');const tot=B[l]?B[l][1]-B[f][0]:0,bar=tot/Math.max(1,l-f+1),sc=clamp(Math.round(tot/20),1,10);
  add('ひとことで言うと',b.one);add('種類',b.kind);add('画面の比率',ratio());add('質感・画風',b.look);add('見終わった後の気持ち',b.feel);add('見せる相手・目的',b.who);add('出す場所',b.place);add('曲の雰囲気',P.music.style);
  L.push(...srcBlock(false));if(b.memo.trim())L.push('','# 設定・プロット・メモ',b.memo.trim());if(b.lyrics.trim())L.push('','# 歌詞',b.lyrics.trim());
  L.push('','# '+(s.kind==='none'?'時間の区切り':'曲の構成'),s.mode==='manual'?'- テンポは一定ではありません（小節ごとに長さが違います）':'- '+(s.kind==='none'?'1小節＝2秒として扱います':s.bpm+' BPM・'+s.beats+'拍子'));
  for(const x of secs()){const a=Math.max(f,x.a),z=Math.min(l,x.b);if(a<=z)L.push(`- ${a+1}-${z+1}小節：${x.tag||'（区間名なし）'}（${(B[z][1]-B[a][0]).toFixed(1)}秒）`)}
  L.push('','# いちばん大切なこと',...(b.lyrics.trim()?['- 歌詞を順番に絵にしない。歌詞は気持ちの手がかりとして読むだけにする。歌われている言葉と、画面の出来事は合っていなくてよい']:[]),`- 物語を全部入れようとしない。見せる場面を${sc}個までにしぼり、残りは捨てる。1つの場面に、続けて何カット使ってもよい`,'- 1カットに入れる動作は1つだけ。「立ち上がって、歩いて、振り向く」は3カット分。入りきらないときは、動作を縮めずに、カットを分けるか捨てる','- 動作の前の「ため」と後の「余韻」も、カットの長さに入れて考える。感情を見せる場面ほど、動作を減らして長く見せる','- 全体の3分の1くらいは、大きな出来事のないカットにする（表情、手元、景色、人のいない場所など）','- カットごとに視点を変える。視点は、向き（'+VIEWS.slice(0,5).join('・')+'）、高さ（見上げる・目の高さ・見下ろす・真上）、距離（アップ・腰から上・全身・遠景）で書く。同じ視点を続けない。正面は、ここぞという所だけに使う','','# 決まり',`- 1小節は約${bar.toFixed(1)}秒`,`- ${f+1}〜${l+1}小節を、すき間も重なりもなく全部カットに分ける`,`- 1カットは${CUT_MAX}秒以内。目安は${split}小節`,'- 区間の変わり目では、なるべくカットも変える','- 長さは秒ではなく小節番号で書く（秒はこちらで計算します）','- 人物・場所・小物は、カットをまたいで同じ見た目になるように書く',...(P.refs.some(x=>x.kind!=='look'&&x.name.trim())?['- 次の人物・場所・小物が出るカットには、この名前をそのまま書く：'+P.refs.filter(x=>x.kind!=='look'&&x.name.trim()).map(refName).join('、')]:[]),'','# 答え方',`はじめに、見せる場面を1行ずつ「場面：」で始めて書く（${sc}行まで）。次に「捨てる場面：」を1行で書く。`,'その後に、コンテを1行に1カットで書く。表の飾りは付けない。','開始小節-終了小節 | 視点（向き・高さ・距離） | 何が映るか（人物・場所・動作は1つ）',`例）${f+1}-${Math.min(l,f+split-1)+1} | 斜め後ろ・低い位置・全身 | 誰もいない駅のホームに立つ人物。線路の先を見たまま動かない`,'細かい秒数やカメラの動きは、この後で別に頼むので、まだ書かなくてよい。');
  return L.join('\n')}
function parseConte(txt){
  const[f,l]=span(),B=grid().bars,cuts=[],er=[],wa=[];
  for(const raw of txt.split(/\r?\n/)){const line=raw.replace(/[０-９]/g,c=>String.fromCharCode(c.charCodeAt(0)-65248)).replace(/\*\*/g,'');const m=line.match(/^[\s|・*\-]*(?:カット\s*\d+\s*[:：|｜]\s*)?(\d+)\s*(?:小節)?\s*(?:[-–—〜~ー－]\s*(\d+)\s*)?(?:小節)?\s*[|｜:：]\s*(.+?)[\s|]*$/);if(m){const v=m[3].match(/^([^|｜]{1,120}?)\s*[|｜]\s*(.+)$/);cuts.push({a:+m[1]-1,b:+(m[2]||m[1])-1,view:v?v[1].trim():'',text:(v?v[2]:m[3]).trim()})}}
  if(!cuts.length)return{cuts,er:['コンテの行が見つかりません。「1-4 | 何が映るか」の形の行が必要です。'],wa};
  let at=f;for(const c of cuts){const nm=(c.a+1)+'-'+(c.b+1)+'小節';if(c.b<c.a)er.push(nm+'：始まりと終わりが逆です');else if(c.a>at)er.push(nmOf(at+1,c.a)+'が抜けています');else if(c.a<at)er.push(nm+'：前のカットと重なっています');at=Math.max(at,c.b+1);const x=B[c.a],y=B[Math.min(c.b,B.length-1)];if(x&&y&&y[1]-x[0]>CUT_MAX+.05)wa.push(`${nm}：${(y[1]-x[0]).toFixed(1)}秒あり、1回では生成できません（${CUT_MAX}秒まで）`)}
  if(at<=l)er.push(nmOf(at+1,l+1)+'が抜けています');if(at>l+1)er.push(`${l+1}小節より後ろまであります`);
  /* 詰め込みと視点の点検。日本語の文から大まかに数えるだけなので、止めずに知らせる */
  const nm=c=>(c.a+1)+'-'+(c.b+1)+'小節',nv=cuts.filter(c=>!c.view).length,fr=cuts.filter(c=>/正面/.test(c.view)).length;
  for(const c of cuts){const x=B[c.a],y=B[Math.min(c.b,B.length-1)],n=c.text.split(/て、|し、|→|てから|その後|そして|次に|さらに|続いて/).filter(t=>t.trim()).length;if(x&&y&&n>1+Math.floor((y[1]-x[0])/5))wa.push(`${nm(c)}：${(y[1]-x[0]).toFixed(1)}秒に動作が${n}つあるようです。詰め込みすぎかもしれません`)}
  if(nv)wa.push(`視点が書かれていないカットが${nv}個あります`);const sv=cuts.filter((c,i)=>i&&c.view&&c.view===cuts[i-1].view);if(sv.length)wa.push('前のカットと同じ視点です：'+sv.slice(0,6).map(nm).join('、'));if(cuts.length>3&&fr>cuts.length/3)wa.push(`正面のカットが多めです（${cuts.length}カット中${fr}）`);
  return{cuts,er,wa}}
async function copy(t,ok){let r=true;try{await navigator.clipboard.writeText(t)}catch(_){const a=document.createElement('textarea');a.value=t;document.body.append(a);a.select();r=document.execCommand('copy');a.remove()}toast(r?ok:'コピーできませんでした')}

/* ---------- 画面 ---------- */
const opt=(v,o)=>o.map(x=>{const[k,n]=Array.isArray(x)?x:[x,x];return`<option value="${esc(k)}" ${String(k)===String(v)?'selected':''}>${esc(n)}</option>`}).join('');
/* 描き直しても、見ていた位置と開いた「見る」を保つ。画面（工程とタブ）ごとに覚え、戻ってきたときも同じ位置から */
const SCR=['.pnc','.pndet','.pnlow>div','.lyl','.lyt','.lor','.thm','.pnhd','.pnbar','#pnSpine','.rshelf','.srcv div','textarea'],seen=new Map();let want=null;
function keepPos(){const R=$('plan'),v=R.dataset.v;if(!v)return;const o={p:[],d:[...R.querySelectorAll('details')].map(e=>e.open)};
  SCR.forEach((q,i)=>R.querySelectorAll(q).forEach((e,j)=>{const w=want&&want.find(x=>x[0]===e),y=w?w[1]:e.scrollTop,x=e.scrollLeft;if(y||x)o.p.push([i,j,y,x])}));seen.set(v,o)}
function backPos(){const R=$('plan'),o=seen.get(R.dataset.v);want=null;if(!o)return;R.querySelectorAll('details').forEach((e,i)=>{if(o.d[i])e.open=true});
  const w=[];for(const[i,j,y,x]of o.p){const e=R.querySelectorAll(SCR[i])[j];if(!e)continue;e.scrollTop=y;e.scrollLeft=x;if(e.scrollTop<y-1)w.push([e,y])}if(w.length)want=w}
/* 動画や絵は後から高さが決まるので、読めてからもう一度合わせる。その前に自分で動かしたら、やめる */
function rePos(){if(want)for(const[e,y]of want)e.scrollTop=y}
function render(){
  const R=$('plan');if(!R||phase==='edit')return;lastBar=-9;lastSec=null;lastL=null;keepPos();R.dataset.v=phase+(phase==='plan'?sub:phase==='make'?mk:pb);
  R.innerHTML=`<div class="pnsub">${phase==='plan'?[['brief','企画'],['music','曲を作る'],['song','曲と小節'],['conte','コンテ']].map(x=>`<button data-sub="${x[0]}" aria-current="${sub===x[0]}">${x[1]}</button>`).join(''):phase==='pub'?[['text','投稿の文'],['thumb','サムネイル'],['check','最後の確認']].map(x=>`<button data-pb="${x[0]}" aria-current="${pb===x[0]}">${x[1]}</button>`).join(''):[['ref','基準画像'],['gen','カットの生成'],['lyr','歌詞テロップ']].map(x=>`<button data-mk="${x[0]}" aria-current="${mk===x[0]}">${x[1]}</button>`).join('')}<i class="sp"></i><button id="pnUndo" class="ub" aria-label="元に戻す" title="元に戻す（Ctrl+Z）">${svg('<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 010 11H11"/>')}</button><button id="pnRedo" class="ub" aria-label="やり直す" title="やり直す（Ctrl+Y）">${svg('<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 000 11H13"/>')}</button></div>
  <div class="pnc">${phase==='pub'?vPub():phase==='plan'&&sub==='brief'?vBrief():phase==='plan'&&sub==='music'?vMusic():phase==='plan'&&sub==='song'?vSong():phase==='make'&&mk==='ref'?vRefs():phase==='make'&&mk==='lyr'?vLyr():vCut()}</div>`;
  updUndo();playUI();backPos();if($('pnWave'))ro.observe($('pnWave'));fillImgs();paint();if($('pnTh'))thPaint();R.querySelectorAll('input[type=range]').forEach(H.setP);
  const sh=R.querySelector('.rshelf'),st=sh&&sh.querySelector('[aria-pressed=true]');if(st){const a=st.offsetLeft-sh.offsetLeft-12,b=a+st.offsetWidth+24-sh.clientWidth;sh.scrollLeft=Math.max(b,Math.min(a,sh.scrollLeft))}}
const fld=(l,h,w)=>`<label class="${w?'w':''}">${l}${h}</label>`;
function vBrief(){const b=P.brief,i=(k,ph)=>`<input type="text" data-b="${k}" maxlength="400" value="${esc(b[k])}" placeholder="${ph}">`,rs=$('ratio');
  return`<div class="pnform">${fld('ひとことで言うと、どんな作品？',i('one','終電を逃した夜が、いちばん好きな朝になる'),1)}${fld('種類',`<select data-b="kind">${opt(b.kind,['MV','ショート','紹介・宣伝','物語','その他'])}</select>`)}${fld('画面の比率（編集と同じ設定）',`<select id="pnRatio">${opt(rs.value,[...rs.options].map(o=>[o.value,o.text]))}</select>`)}${fld('質感・画風',i('look','1980年代のフィルム映画の質感'))}${fld('見終わった後の気持ち',i('feel','少しだけ前を向ける'))}${fld('見せる相手・目的',i('who','夜に一人で聴く人へ'))}${fld('出す場所',i('place','YouTube'))}${vSrc()}${fld('設定・プロット・メモ（AI に頼む文に入ります）',`<textarea data-b="memo" rows="5" maxlength="20000" placeholder="登場人物、場所、話の流れ、入れたい場面">${esc(b.memo)}</textarea>`,1)}</div>`}
/* ---------- 曲を作る ---------- */
const isInst=()=>P.music.voice===VOICE[4];
/* 歌詞の中の [Verse] などの印を、アプリの区間名にそろえる（Verse 1・Prechorus・サビ なども読む） */
function normTag(t){t=t.toLowerCase().replace(/[\s_\-]+/g,'');return/^pre|bメロ|びーめろ/.test(t)?'Pre-Chorus':/chorus|サビ|hook/.test(t)?'Chorus':/verse|aメロ/.test(t)?'Verse':/bridge|cメロ/.test(t)?'Bridge':/intro|イントロ/.test(t)?'Intro':/outro|アウトロ|ending/.test(t)?'Outro':/interlude|間奏|solo|instrumental|break/.test(t)?'Interlude':''}
function lyricSecs(){const o=[];for(const l of P.brief.lyrics.split('\n')){const m=l.trim().match(/^\[([^\]]{1,60})\]$/);if(m){const t=normTag(m[1].split(/[:：,|]/)[0]);if(t)o.push({t,n:0})}else if(l.trim()&&o.length)o[o.length-1].n++}return o}
const seqTags=()=>{const l=lyricSecs().map(x=>x.t);return l.length?l:isInst()||P.music.style.trim()?P.music.form:[]};
const fval=k=>k==='lyrics'?P.brief.lyrics:P.music[k];
const cnt=(v,m)=>`${[...v].length.toLocaleString()}${m?' / '+m.toLocaleString():''}字`;
const strip=()=>{const L=lyricSecs();return L.length?L.map(x=>`<span class="sg" style="--k:${TC[x.t]};flex:${Math.max(2,x.n)} 1 auto">${TN[x.t]}</span>`).join(''):'<span class="dim">[Verse] のような印を付けると、ここに構成が出ます</span>'};
function vMusic(){const m=P.music,S=SVC[m.svc],any=o=>[['','おまかせ'],...o],inst=isInst(),sel=(k,o,l)=>fld(l,`<select data-m="${k}">${opt(m[k],o)}</select>`);
  return`<div class="pnform mus"><div class="w pnrow"><b>使う音楽 AI</b>${Object.keys(SVC).map(k=>`<button data-svc="${k}" class="sv" aria-pressed="${m.svc===k}">${SVC[k].n}</button>`).join('')}<span class="dim">曲がもうあるなら<button data-sub="song" style="margin-left:6px">曲と小節へ</button></span></div>
  <section class="w pncard"><h4><i>1</i>どんな曲にする？</h4><div class="png">${fld('ひとことで（ジャンル・楽器・情景など）',`<input type="text" data-m="idea" maxlength="400" value="${esc(m.idea)}" placeholder="雨の夜に合う、切ないシティポップ。サックスが印象的">`,1)}${sel('voice',any(VOICE),'歌声')}${sel('tempo',any(TEMPO),'速さ')}${inst?'':sel('lang',LANG,'歌詞の言葉')}${sel('len',any(LEN),'長さの目安')}
  <div class="w pnf"><span>構成（押すと外れます）</span><div class="pnrow form">${m.form.map((t,i)=>`<button class="sgb" style="--k:${TC[t]}" data-fdel="${i}" aria-label="${i+1}番目の${TN[t]}を外す">${TN[t]}</button>`).join('')||'<span class="dim">おまかせ</span>'}</div><div class="pnrow" style="margin-top:4px"><span class="dim">足す</span>${TAGS.map(t=>`<button class="tagb" style="--k:${t[2]}" data-fadd="${t[0]}">＋${t[1]}</button>`).join('')}</div></div></div></section>
  <section class="w pncard"><h4><i>2</i>${inst?'スタイル':'歌詞とスタイル'}を AI に頼む</h4><div class="pnrow"><button class="pri" data-act="mask">頼む文をコピー</button><button data-act="mpaste">返事を貼り付ける</button><span class="dim">自分で書くなら 3 へ</span></div></section>
  <section class="w pncard"><h4><i>3</i>${S.n==='そのほか'?'音楽 AI':S.n} の入力欄へコピー${S.url?`<a class="opn" href="${S.url}" target="_blank" rel="noopener noreferrer">${S.n} を開く ↗</a>`:''}</h4>
  ${S.f.filter(f=>!(inst&&f[0]==='lyrics')).map(([k,l,mx])=>{const v=fval(k),a=k==='lyrics'?'data-b="lyrics"':`data-m="${k}"`;return`<div class="mf"><div class="pnrow"><span class="ml">${l}</span><span class="num ct2 ${mx&&[...v].length>mx?'over':''}" data-cnt="${k}" data-max="${mx}">${cnt(v,mx)}</span><button data-cp="${k}">コピー</button></div>${k==='lyrics'?`<div class="lstrip" id="pnStrip">${strip()}</div><div class="pnrow" style="margin:6px 0"><span class="dim">印を入れる</span>${TAGS.map(t=>`<button class="tagb" style="--k:${t[2]}" data-ins="${t[0]}">[${t[0]}]</button>`).join('')}</div>`:''}${k==='title'?`<input type="text" ${a} aria-label="${l}" maxlength="400" value="${esc(v)}">`:`<textarea ${a} aria-label="${l}" id="${k==='lyrics'?'pnLy':'pnF_'+k}" rows="${k==='lyrics'?14:3}" maxlength="20000" placeholder="${k==='style'?'city pop, female vocal, saxophone, 100 BPM':k==='neg'?'heavy metal, screaming':'[Verse]&#10;…'}">${esc(v)}</textarea>`}</div>`}).join('')}
  ${inst&&S.inst?`<p class="warn">${S.inst}</p>`:''}${m.svc==='other'?'<button data-act="mall">全部まとめてコピー</button>':''}</section>
  <section class="w pncard pnrow"><span>曲ができたら、音源を保存して読み込みます</span><button class="pri" data-act="open">曲を開く</button></section></div>`}
function musicPrompt(){const b=P.brief,m=P.music,S=SVC[m.svc],inst=isInst(),L=[],add=(k,v)=>{if(String(v||'').trim())L.push('- '+k+'：'+String(v).trim())},mx=k=>(S.f.find(f=>f[0]===k)||[])[2];
  L.push(`あなたは作詞家・音楽プロデューサーです。次の企画の動画に使う曲の${inst?'スタイル':'歌詞とスタイル'}を、音楽生成 AI${m.svc==='other'?'':'「'+S.n+'」'}に入れる形で作ってください。`,'','# 動画の企画');
  add('ひとことで言うと',b.one);add('種類',b.kind);add('質感・画風',b.look);add('見終わった後の気持ち',b.feel);add('見せる相手・目的',b.who);if(L[L.length-1]==='# 動画の企画')L.push('- （おまかせ）');
  L.push(...srcBlock(true));if(b.memo.trim())L.push('','# 設定・プロット・メモ',b.memo.trim());
  L.push('','# 曲の希望');add('イメージ',m.idea||'（おまかせ）');add('歌声',m.voice||'おまかせ');add('速さ',m.tempo||'おまかせ');if(!inst)add('歌詞の言葉',m.lang);add('長さ',m.len||'おまかせ');add('構成',m.form.length?m.form.map(t=>'['+t+']').join(' → '):'おまかせ');
  if(!inst&&b.lyrics.trim())L.push('','# 今の歌詞（これをもとに整える）',b.lyrics.trim());
  L.push('','# 決まり',`- スタイルは英語で、ジャンル・雰囲気・楽器・歌声・BPM をカンマ区切り${mx('style')?'。'+mx('style').toLocaleString()+'字以内':''}`,'- 実在のアーティスト名・曲名は使わない','- テンポは曲の途中で変えない（動画のカットを小節に合わせるため）');
  if(!inst)L.push('- 歌詞の区間の頭に、[Intro] [Verse] [Pre-Chorus] [Chorus] [Bridge] [Interlude] [Outro] の印だけの行を入れる','- 既存の歌詞をまねない'+(mx('lyrics')?'。歌詞は印も含めて'+mx('lyrics').toLocaleString()+'字以内':''),'- 歌いやすい音の数にそろえ、サビは覚えやすくする');
  L.push('','# 答え方','次の見出しをこのまま使い、前置きや説明は書かない。','【タイトル】','（曲名）','【スタイル】','（英語のスタイル）','【除外】','（入れたくない音を英語で。なければ「なし」）');if(!inst)L.push('【歌詞】','[Intro]','（歌詞）');
  return L.join('\n')}
function parseMusic(txt){const o={},K={'タイトル':'title','曲名':'title','スタイル':'style','除外':'neg','歌詞':'lyrics'};let k='';
  for(const raw of txt.replace(/\r/g,'').split('\n')){if(/^\s*```/.test(raw))continue;const m=raw.match(/^[\s#*]*【\s*(タイトル|曲名|スタイル|除外|歌詞)[^】]*】[\s*：:]*(.*)$/)||(k!=='lyrics'&&raw.match(/^[\s#*]*(タイトル|曲名|スタイル|除外|歌詞)[\s*]*(?:[：:][\s*]*(.*))?$/));if(m){k=K[m[1]];o[k]=(m[2]||'').trim()}else if(k)o[k]+=(o[k]?'\n':'')+raw.trimEnd()}
  for(const q in o)o[q]=o[q].trim();if(/^(なし|none|n\/a)[。.]?$/i.test(o.neg||''))o.neg='';
  const er=[],wa=[],inst=isInst();if(!o.style)er.push('【スタイル】が見つかりません');if(!inst&&!o.lyrics)er.push('【歌詞】が見つかりません');
  if(inst&&o.lyrics){delete o.lyrics;wa.push('インストなので、歌詞は使いません')}
  for(const[q,l,mx]of SVC[P.music.svc].f)if(mx&&o[q]&&[...o[q]].length>mx)wa.push(`${l}が${mx.toLocaleString()}字を超えています（${[...o[q]].length.toLocaleString()}字）。短くしてください`);
  if(o.lyrics&&!/^\s*\[[^\]]+\]\s*$/m.test(o.lyrics))wa.push('歌詞に [Verse] などの印がありません');return{o,er,wa}}
function cntUpd(k){const e=document.querySelector(`#plan [data-cnt="${k}"]`);if(e){const v=fval(k),mx=+e.dataset.max;e.textContent=cnt(v,mx);e.classList.toggle('over',!!mx&&[...v].length>mx)}if(k==='lyrics'&&$('pnStrip'))$('pnStrip').innerHTML=strip()}
function insTag(t){const e=$('pnLy'),v=e.value,a=e.selectionStart,pre=v.slice(0,a),x=(pre&&!pre.endsWith('\n')?'\n\n':'')+'['+t+']\n';e.value=pre+x+v.slice(e.selectionEnd);P.brief.lyrics=e.value;e.focus();e.selectionStart=e.selectionEnd=a+x.length;cntUpd('lyrics');mark()}
/* 小節に区間を付けるときの「次」：歌詞の印の順（なければ構成の順）で、今の位置までに付けた数の次 */
function nextTag(){if(!P.song||!grid().bars.length)return'';const i=barAt(curT()),n=Object.keys(P.song.tags).filter(k=>+k<=i+1).length;return seqTags()[n]||''}
const EMPTY=()=>`<div class="pnempty"><h3>${busy||'曲を開くと、ここに波形と小節が出ます'}</h3>${busy?'':`<p class="dim">BPM と小節の頭を自動で調べます。曲は外へ送りません</p><div class="pnrow" style="justify-content:center"><button class="pri" data-act="open">曲を開く</button><button data-act="sample">試しの音で触ってみる</button><button data-act="none">曲なしで作る</button></div>`}</div>`;
function vSong(){
  const s=P.song;if(busy||!s)return EMPTY();if(s.kind==='none')return`<div class="pnempty"><h3>曲なしで作っています（1小節＝2秒）</h3><label class="pnf">動画の長さ（秒）<input id="pnLen" type="number" inputmode="numeric" min="4" max="1200" value="${Math.round(s.dur)}"></label><div class="pnrow"><button class="pri" data-sub="conte">コンテへ</button><button data-act="open">曲を開く</button></div></div>`;
  return`<div class="pnsong"><div class="pndeck" id="pnDeck"><div class="pnread"><span class="bpm">${s.mode==='manual'?avgBpm():s.bpm}<small>BPM${s.mode==='manual'?'（平均）':''}</small></span><span class="lamps" id="pnLamps">${'<i></i>'.repeat(s.beats)}</span><span class="pos" id="pnPos"></span><span class="sec" id="pnSec"></span></div><canvas id="pnWave"></canvas><canvas id="pnOver"></canvas>
  <div class="pnbar"><button id="pnPlay" class="pnplay" data-act="play"></button>${NEXTB()}<button data-act="top" aria-label="頭へ" title="頭へ">${svg('<path d="M18 6v12l-9-6zM6 5v14"/>')}</button>${rec?'<span class="warn">頭拍を記録中</span>':`<button id="pnLoop" data-act="loop" aria-pressed="${!!loop}" title="今の区間をくり返す">くり返し</button><button data-act="click" aria-pressed="${click}">クリック音</button><button data-act="zo" aria-label="波形を縮小">−</button><button data-act="zi" aria-label="波形を拡大">＋</button><span class="dim">ここから</span>${TAGS.map((t,i)=>`<button class="tagb" style="--k:${t[2]}" data-tagnow="${t[0]}" title="今の小節から ${t[1]}（${i+1} キー）">${t[1]}</button>`).join('')}`}</div></div>
  <div class="pnseg pnsw"><button data-low="tbl" aria-pressed="${low==='tbl'}">小節の表</button><button data-low="tool" aria-pressed="${low==='tool'}">合わせる</button></div>
  <div class="pnlow" data-v="${rec?'tool':low}"><div class="pnt" id="pnTbl">${vTable()}</div><div class="pntool">${rec?vRec():vTool()}</div></div></div>`}
const NEXTB=()=>rec?'':`${seqTags().length?'<button id="pnNext" data-act="nxt" title="歌詞の順で次の区間を付ける（N キー）"></button>':''}`;
const avgBpm=()=>{const h=P.song.heads;return(60*P.song.beats*(h.length-1)/(h[h.length-1]-h[0])).toFixed(1)};
/* 間隔のおかしい小節（叩き忘れ・二度押し）。前後の中央値と比べる */
function odd(h){const d=h.slice(1).map((x,i)=>x-h[i]);return d.map((x,i)=>{const n=d.slice(Math.max(0,i-4),i+5).sort((a,b)=>a-b),m=n[n.length>>1];return d.length<3?'':x>m*1.6?'叩き忘れ？':x<m*.6?'二度押し？':''})}
function vTable(){const s=P.song,B=grid().bars,man=s.mode==='manual',w=man?odd(s.heads):[],[f,l]=span();
  return`<table class="pntb"><thead><tr><th>小節</th><th>開始</th><th class="e">終了</th>${man?'<th>BPM</th>':''}<th>ここから始まる区間</th></tr></thead><tbody id="pnRows">${B.map((b,i)=>{const t=s.tags[i+1]||'';return`<tr data-bar="${i}" class="${i<f||i>l?'out':''}" style="--k:${colAt(i)}"><td>${i+1}${w[i]?`<span class="w">${w[i]}</span>`:''}</td><td>${fmt(b[0])}</td><td class="e">${fmt(b[1])}</td>${man?`<td>${(60*s.beats/(b[1]-b[0])).toFixed(0)}</td>`:''}<td><select class="${t?'set':''}" data-tag="${i+1}" aria-label="${i+1}小節目から始まる区間">${opt(t,[['','—'],...TAGS.map(x=>[x[0],x[1]])])}</select></td></tr>`}).join('')}</tbody></table>`}
function vTool(){const s=P.song,man=s.mode==='manual',bad=man?odd(s.heads).filter(Boolean).length:0;
  return`<button class="${s.ok?'':'pri'}" data-act="ok">${s.ok?'✓ 確定済み（コンテへ）':'この小節で確定する'}</button>${bad?`<p class="warn">間隔のおかしい小節が${bad}か所あります。表の印を確かめてください</p>`:''}
  <div class="pnseg"><button data-act="auto" aria-pressed="${!man}">自動</button><button data-act="rec" aria-pressed="${man}">${man?'頭拍を取り直す':'手動で頭拍を取る'}</button></div>
  ${man?`<div><h4>今の小節の頭（止めて直す）</h4><div class="pn3"><button data-hd="-0.01">−10ms</button><button data-hd="0.01">＋10ms</button><button data-hd="here">再生位置に</button><button data-hd="add">ここに足す</button><button data-hd="del">この頭を消す</button></div></div><div><h4>全部まとめてずらす</h4><div class="pn3"><button data-all="-0.01">−10ms</button><button data-all="0.01">＋10ms</button></div></div>`
  :`<div><h4>BPM</h4><div class="pnrow"><input id="pnBpm" type="number" inputmode="decimal" min="20" max="400" step="0.01" value="${s.bpm}" aria-label="BPM" style="width:110px"><button data-bpm="h">÷2</button><button data-bpm="d">×2</button></div><div class="pnrow" style="margin-top:6px"><button data-bpm="-">−0.01</button><button data-bpm="+">＋0.01</button>${s.cand.map(c=>`<button data-bpm="${c}">候補 ${c}</button>`).join('')}</div></div>
  <div><h4>1小節目の頭　<span class="num" style="color:var(--acc)">${s.off.toFixed(3)}秒</span></h4><div class="pn3">${[[-1,'−1拍'],[-.5,'−½拍'],[-.25,'−¼拍'],[1,'＋1拍'],[.5,'＋½拍'],[.25,'＋¼拍']].map(x=>`<button data-beat="${x[0]}">${x[1]}</button>`).join('')}<button data-ms="-0.01">−10ms</button><button data-ms="0.01">＋10ms</button><button data-ms="here">再生位置に</button></div></div>`}
  <label class="pnf">拍子<select id="pnBeats">${opt(s.beats,[[2,'2拍（2/4・6/8）'],[3,'3拍（3/4）'],[4,'4拍（4/4）'],[5,'5拍'],[6,'6拍'],[7,'7拍']])}</select></label>
  <div><h4>動画に使う範囲</h4><p class="dim" style="margin-bottom:6px">${s.use?fmt(s.use[0])+' 〜 '+fmt(s.use[1]):'曲の全部'}</p><div class="pn3"><button data-use="a">ここから</button><button data-use="b">ここまで</button><button data-use="x" ${s.use?'':'disabled'}>全部に戻す</button></div></div>
  <div class="pnrow"><button data-act="bgm">編集の BGM に入れる</button><button data-act="open">別の曲を開く</button></div>`}
function vRec(){const n=rec.taps.length,b=Math.max(0,n-1),bad=n>1?odd(rec.taps).filter(Boolean).length:0;
  return`<h4>小節の頭（1拍目）だけ叩く</h4><button id="pnTap">${playing?'叩く':'始める'}<span class="num" style="font-size:26px;margin-left:10px">${n}</span></button><p class="dim">スペースキー・T キーでも叩けます。最後の小節のあと、次の頭も1回叩いてください。${P.song.use?'使う範囲の2秒前から流れます。':''}</p>${bad?`<p class="warn">間隔のおかしい所が${bad}か所（あとで直せます）</p>`:''}<div class="pn3"><button data-act="untap" ${n?'':'disabled'}>1つ取り消す</button><button data-act="retap">最初から</button><button data-act="recx">やめる</button></div><button class="pri" data-act="recok" ${n>2?'':'disabled'}>この${b}小節を使う</button>`}
/* 小節の帯：1小節の幅（BW）は、画面に収まるなら広げ、収まらなければ 38px で横に送る */
let BW=38;
function vCut(){
  const s=P.song,make=phase==='make';if(!s)return`<div class="pnempty"><h3>先に曲と小節を決めます</h3><div class="pnrow"><button class="pri" data-sub="song">曲と小節へ</button></div></div>`;
  const[f,l]=span(),B=grid().bars,C=placed(),n=l-f+1;if(n<1)return`<div class="pnempty"><h3>使う範囲に、まるごと入る小節がありません</h3><button class="pri" data-sub="song">範囲を直す</button></div>`;
  const endC=C.length?C[C.length-1].b:f-1,cols=Math.max(n,endC-f+1);selC=clamp(selC,0,Math.max(0,C.length-1));BW=clamp(Math.floor(($('plan').clientWidth-58-42)/cols),38,96);
  return`<div class="pncut"><div class="pnhd pnrow"><button id="pnPlay" class="pnplay" data-act="play" ${s.kind==='none'?'disabled':''}></button>${make?`<span>動画 <b class="num" style="font-size:20px;color:var(--acc)">${C.filter(x=>x.c.file).length}</b> / ${C.length}カット</span><span class="dim adp">採用 ${C.filter(x=>x.c.st===2).length}</span>${C.length?'<button data-act="vmany">まとめて入れる</button><button class="pri" data-act="lay">編集に並べる</button>':''}`:`<button class="pri" data-act="ask">コンテを頼む文をコピー</button><button data-act="paste">返事を貼り付ける</button><span class="dim">1カットの目安</span><select id="pnSplit" style="width:96px" aria-label="1カットの目安">${opt(split,[[1,'1小節'],[2,'2小節'],[4,'4小節'],[8,'8小節']])}</select><button data-act="autocut">区間から自動で割る</button>`}</div>${s.ok?'':'<p class="warn pnhd">小節がまだ確定していません。「曲と小節」でクリック音を確かめて確定すると、コンテを頼めます</p>'}
  <div class="spine" id="pnSpine"><div class="spg" style="grid-template-columns:58px repeat(${cols},${BW}px)"><div id="pnHead"></div><span class="lb">小節</span>${Array.from({length:cols},(_,i)=>`<span class="bn" data-seek="${f+i}">${f+i+1}</span>`).join('')}
  <span class="lb">区間</span>${secs().map(x=>{const a=Math.max(f,x.a),b=Math.min(l,x.b);return a>b?'':`<span class="sg" style="grid-column:${a-f+2}/span ${b-a+1};--k:${TC[x.tag]||NOC}">${TN[x.tag]||'—'}</span>`}).join('')}
  <span class="lb" style="grid-column:1">コンテ</span>${C.map(o=>`<button class="ct ${o.over||secOf(o)>CUT_MAX+.05?'bad':''} ${o.c.file?'has':''}" data-cut="${o.i}" aria-pressed="${selC===o.i}" style="grid-column:${o.a-f+2}/span ${o.c.n};--k:${colAt(o.a)}${o.c.file&&vth.has(fkey(o.c.file))?`;--th:url(${vth.get(fkey(o.c.file))})`:''}"><b>${o.i+1}　${secOf(o).toFixed(1)}秒</b><span>${tileTx(o.c)}</span></button>`).join('')}${endC<l?`<button class="ct" data-act="addcut" style="grid-column:${endC-f+3}/span ${l-endC}">＋ ここにカットを足す</button>`:''}
  <span class="lb" style="grid-column:1">素材</span>${C.map(o=>`<span class="stc" style="grid-column:${o.a-f+2}/span ${o.c.n}"><span class="pnst s${o.c.st}">${ST[o.c.st]}</span></span>`).join('')}</div></div>
  <div class="pndet">${C.length?vDet(C[selC],C,l,make):`<p class="dim" style="text-align:center;padding:14px">AI にコンテを頼むか、「区間から自動で割る」で枠を作ってから書き込みます</p>`}</div></div>`}
const tileTx=c=>(c.view?'<em>'+esc(c.view)+'</em>　':'')+(esc(c.text)||'<i style="color:var(--dim)">まだ空です</i>');
function vDet(o,C,l,make){const c=o.c,sec=secOf(o),w=o.over?`<p class="warn">使う範囲（${l+1}小節）を超えています。小節を減らしてください</p>`:sec>CUT_MAX+.05?`<p class="warn">${sec.toFixed(1)}秒あります。1回で生成できるのは${CUT_MAX}秒までなので、分けてください</p>`:'';
  const head=`<div class="pnrow"><span class="hh">カット ${o.i+1}</span><span class="num">${o.a+1}〜${o.b+1}小節・${sec.toFixed(1)}秒</span>${make?`<select data-cst style="width:120px" aria-label="素材の状態">${opt(c.st,ST.map((x,i)=>[i,x]))}</select>`:''}</div>${w}`;
  if(make)return vDirBar()+head+vShot(c,sec)+`${P.via==='still'?vCutRefs(c):''}<label class="pnf">${P.via==='still'?'② ':''}動画のプロンプト${c.prompt?'':'（演出・コンテ・企画から自動。書き換えられます）'}<textarea data-c="prompt" rows="9">${esc(promptOf(c))}</textarea></label>${P.via==='still'?'<p class="dim">①でできた絵を1枚だけ付けて渡します。生成する長さは '+Math.max(1,Math.ceil(sec-.05))+'秒以上を選びます</p>':vCutRefs(c)}<div class="pnrow"><button class="pri" data-act="cpc">プロンプトをコピー</button><button data-act="done1">このカットだけ演出を頼む</button>${c.prompt?'<button data-act="autop">自動の文に戻す</button>':''}<button data-act="next">次の未生成へ</button></div>${vVid(o,c,sec)}`;
  return head+`<label class="pnf">視点（向き・高さ・距離）<input type="text" data-c="view" list="pnViews" maxlength="120" value="${esc(c.view)}" placeholder="斜め後ろ・低い位置・全身"><datalist id="pnViews">${VIEWS.map(v=>`<option value="${v}">`).join('')}</datalist></label><label class="pnf">何が映るか（動作は1つ）<textarea data-c="text" rows="3" placeholder="人物・場所・動作">${esc(c.text)}</textarea></label><div class="pnrow"><button data-act="cm" ${c.n>1?'':'disabled'}>1小節 短く</button><button data-act="cp" ${o.i<C.length-1?C[o.i+1].c.n>1?'':'disabled':o.b<l?'':'disabled'}>1小節 長く</button><button data-act="cs" ${c.n>1?'':'disabled'}>半分に分ける</button><button data-act="cj" ${o.i<C.length-1?'':'disabled'}>次とつなげる</button></div>`}
function paintSpine(t){const h=$('pnHead'),i=barAt(t),B=grid().bars,[f,l]=span(),on=(playing||t>0)&&i>=f&&i<=l;h.style.display=on?'block':'none';if(on){const x=58+(i-f+(t-B[i][0])/(B[i][1]-B[i][0]))*BW;h.style.left=x+'px';if(playing&&Date.now()-userAt>2500){const s=$('pnSpine');s.scrollLeft=Math.max(0,x-58-(s.clientWidth-58)*.32)}}
  if(i!==lastBar){lastBar=i;const p=placed();document.querySelectorAll('#pnSpine [data-cut]').forEach(e=>{const o=p[+e.dataset.cut];e.classList.toggle('now',!!playing&&o&&i>=o.a&&i<=o.b)})}}
const ro=new ResizeObserver(()=>{if(!playing)paint()});
let rw=0;new ResizeObserver(()=>{const w=$('plan').clientWidth;if(w&&w!==rw){rw=w;if($('pnSpine')&&!$('plan').contains(document.activeElement))render()}}).observe($('plan'));

/* ---------- 操作 ---------- */
function timing(fn){fn();gkey='';P.song.ok=false;if(loop)loop=null;mark();const t=curT();render();if(playing)playing.lp?play(t):resched()}
function setBpm(v){if(!isN(v,20,400)){toast('BPM は 20〜400 で入れてください');render();return}timing(()=>P.song.bpm=Math.round(v*100)/100)}
function setOff(v){const s=P.song,b=60/s.bpm;const v0=v;while(v<-.0005)v+=b;if(v0<-.0005&&Math.abs(v-s.off)<.0015){toast('曲の始まりより前にはできません');return}timing(()=>s.off=clamp(+v.toFixed(3),0,Math.max(0,s.dur-.1)))}
function setTag(n,t){const s=P.song;if(t)s.tags[n]=t;else delete s.tags[n];mark();refTable()}
function refTable(){const e=$('pnTbl');if(!e)return;const y=e.scrollTop;e.innerHTML=vTable();e.scrollTop=y;lastBar=-9;lastSec=null;paint()}
function tagNow(t,safe){const B=grid().bars,x=curT(),i=clamp(barAt(x),0,B.length-1),len=B[i][1]-B[i][0],n=playing&&x-B[i][0]>len*.8&&i<B.length-1?i+1:i;if(safe&&P.song.tags[n+1]){toast((n+1)+'小節目にはもう '+TN[P.song.tags[n+1]]+' が付いています');return}setTag(n+1,t);toast((n+1)+'小節目から '+TN[t])}
/* 手動の頭拍 */
function recStart(){halt();loop=null;rec={taps:[]};low='tool';const s=P.song;cur=s.use?Math.max(0,s.use[0]-2):0;render()}
function recTap(e){if(!rec)return;if(!playing){play(cur).then(()=>{if(rec)recUI()});return}if(!playing.s)return;
  const lag=e&&e.timeStamp?clamp((performance.now()-e.timeStamp)/1000,0,.2):0,t=+Math.max(0,heardT()-lag).toFixed(3),L=rec.taps;if(rec.ly){lyTap(t);return}if(L.length&&t-L[L.length-1]<.12)return;L.push(t);recUI();const b=$('pnTap');if(b){b.classList.add('hit');setTimeout(()=>b.classList.remove('hit'),110)}}
function recUI(){if(rec&&rec.ly){lyUI();return}const e=document.querySelector('#plan .pntool');if(e&&rec)e.innerHTML=vRec();paint()}
function recEnd(){recUI();if(rec.ly){toast('曲の終わりです。「ここまでを使う」で決まります');return}toast('曲の終わりです。「この小節を使う」で表にします')}
function recOk(){const h=rec.taps.slice();rec=null;halt();remap(()=>{const s=P.song;s.mode='manual';s.heads=h;s.ok=false});cur=h[0];view.a=cur-view.w*.1;low='tbl';mark();render();toast('クリック音で確かめてください。ずれた小節は「合わせる」で直せます')}
function headEdit(k){const s=P.song,t=curT(),i=clamp(barAt(t),0,s.heads.length-1),h=s.heads.slice();
  if(k==='add'){if(h.some(x=>Math.abs(x-t)<.12)){toast('近くに小節の頭があります');return}h.push(+t.toFixed(3));h.sort((a,b)=>a-b)}
  else if(k==='del'){if(h.length<4){toast('これ以上は消せません');return}h.splice(i,1)}
  else{const j=k==='here'?h.reduce((m,x,q)=>Math.abs(x-t)<Math.abs(h[m]-t)?q:m,0):i,v=k==='here'?t:h[j]+ +k;if(v<0||v>s.dur||j&&v<h[j-1]+.1||h[j+1]!=null&&v>h[j+1]-.1){toast('となりの小節に近すぎます');return}h[j]=+v.toFixed(3);if(k!=='here'&&!playing)cur=h[j]}
  if(k==='add'||k==='del')timing(()=>remap(()=>{s.heads=h}));else timing(()=>{s.heads=h})}
function useSet(k){const s=P.song,t=curT();let u=s.use||[0,s.dur];if(k==='x')u=null;else{u=k==='a'?[t,u[1]]:[u[0],t];if(u[1]-u[0]<1){toast('範囲が短すぎます（始まりより後ろに）');return}u=u.map(x=>+x.toFixed(3));if(u[0]<.01&&u[1]>s.dur-.01)u=null}s.use=u;mark();render()}
/* ---------- 歌詞テロップ ---------- */
const LY_MAX=400;let selL=0,lastL=null;
function lyParse(){const o=[];let k=0,tag='',any=false;for(const raw of P.brief.lyrics.split('\n')){const t=raw.trim(),m=t.match(/^\[([^\]]{1,60})\]$/);if(m){k++;any=true;tag=normTag(m[1].split(/[:：,|]/)[0]);continue}const x=t.replace(/\[[^\]]*\]/g,'').replace(/\\n/g,' ').trim();if(x&&o.length<LY_MAX)o.push({x:x.slice(0,200),k,tag})}return o}
const lySame=()=>{const a=lyParse(),b=P.tel.lines;return a.length===b.length&&a.every((l,i)=>l.x===b[i].x&&l.tag===b[i].tag)};
/* 歌詞を読み直す：同じ文の行は、決めた時刻を引き継ぐ */
function lyRead(){const old=P.tel.lines;let j=0;P.tel.lines=lyParse().map(l=>{const i=old.findIndex((q,n)=>n>=j&&q.x===l.x);if(i<0)return{id:uid(),s:null,e:null,h:false,...l};j=i+1;return{...old[i],k:l.k,tag:l.tag}});selL=0;return P.tel.lines.filter(l=>l.s==null).length}
/* 小節から自動で割る：[Verse] などの印と、曲の区間を順に組にして、その中で行を等分する。区間が付いていない曲は、使う範囲の全体に広げる */
function lyAuto(){const B=grid().bars,[f,l]=span(),S=secs().filter(x=>x.b>=f&&x.a<=l),L=P.tel.lines;if(l<f)return 0;const G=[];for(const q of L){const g=G[G.length-1];if(g&&g[0].k===q.k)g.push(q);else G.push([q])}
  const put=(g,a,b)=>{a=Math.max(a,f);b=Math.min(b,l);const m=b-a+1,n=g.length,T0=B[a][0],T1=B[b][1],bt=grid().beats;g.forEach((q,i)=>{let t=m>=n?B[a+Math.floor(i*m/n)][0]:T0+(T1-T0)*i/n;if(m<n)t=bt.reduce((x,y)=>Math.abs(y.t-t)<Math.abs(x-t)?y.t:x,T0);q.s=+t.toFixed(3);q.e=null});for(let i=1;i<n;i++)if(g[i].s<=g[i-1].s)g[i].s=+(T0+(T1-T0)*i/n).toFixed(3);g[n-1].e=+T1.toFixed(3)};
  for(const q of L)q.s=q.e=null;if(!S.some(x=>x.tag)){if(L.length)put(L,f,l);return 0}
  let p=0;for(const g of G){const q=S.findIndex((x,i)=>i>=p&&x.tag===g[0].tag);if(q<0||!g[0].tag)continue;put(g,S[q].a,S[q].b);p=q+1}return L.filter(q=>q.s==null).length}
const lyShown=()=>P.tel.lines.filter(l=>l.s!=null&&!l.h).sort((a,b)=>a.s-b.s);
function lyItems(){const L=lyShown(),D=P.song.dur;return L.map((l,i)=>{const n=L[i+1];return{id:l.id,x:l.x,s:l.s,e:Math.min(l.e!=null&&l.e>l.s?l.e:l.s+10,n?n.s:D,D),l}}).filter(x=>x.e-x.s>=.1)}
const lyBg=t=>{const B=grid().bars,o=placed().find(o=>B[o.a]&&t>=B[o.a][0]&&t<B[Math.min(o.b,B.length-1)][1]);return o&&o.c.file&&vth.get(fkey(o.c.file))||''};
function vLyr(){const s=P.song,T=P.tel,n=lyParse().length;if(!s)return`<div class="pnempty"><h3>先に曲と小節を決めます</h3><button class="pri" data-sub="song">曲と小節へ</button></div>`;
  if(!n&&!T.lines.length)return`<div class="pnempty"><h3>歌詞がまだありません</h3><p class="dim">「曲を作る」の歌詞の欄に入れると、1行ずつテロップになります</p><button class="pri" data-sub="music">曲を作るへ</button></div>`;
  if(!T.lines.length)return`<div class="pnempty"><h3>歌詞 ${n}行を、曲に合わせます</h3><p class="dim" style="max-width:430px">まず区間と小節から大まかに割り、そのあと歌を聴きながら叩いて合わせます</p><button class="pri" data-act="lynew">歌詞を並べる</button></div>`;
  const [w,h]=$('ratio').value.split('x').map(Number),done=T.lines.filter(l=>l.s!=null).length;selL=clamp(selL,0,T.lines.length-1);
  if(rec)return`<div class="lyrec" id="pnLyr"><div id="pnLyU">${vLyRec()}</div></div>`;
  return`<div class="lywrap" id="pnLyr"><div class="pnhd pnrow"><button id="pnPlay" class="pnplay" data-act="play" ${s.kind==='none'?'disabled':''}></button><span class="num" id="pnLyT" style="min-width:64px"></span><button class="pri" data-act="lyrec" ${s.kind==='none'?'disabled':''}>歌に合わせて叩く</button><button data-act="lyauto">小節から割り直す</button><button data-act="lyput">編集に入れる</button><span class="${done<T.lines.length?'warn':'dim'}">${done} / ${T.lines.length}行</span></div>
  ${lySame()?'':'<div class="pnhd pnrow warn">「曲を作る」の歌詞が変わっています<button data-act="lyread">読み直す（同じ行の時刻は残す）</button></div>'}
  <div class="lybody"><div class="lyl"><div class="lystage" id="pnStage" style="aspect-ratio:${w}/${h};--w:${w/h}"><p id="pnLyX"></p></div>
  <div class="pncard lytool"><div id="pnLySel">${vLySel()}</div>
  <div class="pnrow"><span class="dim">全部の行を</span><button data-lya="-0.1">0.1秒 早く</button><button data-lya="0.1">0.1秒 遅く</button></div>
  <details class="srcv"><summary>見た目</summary><div class="lylook" style="max-height:none"><div class="pnseg">${[[15,'上'],[50,'中央'],[85,'下']].map(x=>`<button data-lyy="${x[0]}" aria-pressed="${T.y===x[0]}">${x[1]}</button>`).join('')}</div>
  <label class="pnf">大きさ<select data-t="size">${opt(T.size,[[5,'小'],[7,'中'],[9,'大'],[12,'特大']])}</select></label><label class="pnf">書体<select data-t="font">${opt(T.font,Object.entries(H.fonts).map(([k,f])=>[k,f[0]]))}</select></label><label class="pnf">出方<select data-t="fade">${opt(T.fade,[[0,'すぐ出す'],[.2,'ふわっと'],[.5,'ゆっくり']])}</select></label><label class="pnf">色<input type="color" data-t="color" value="${T.color}"></label><label class="ck"><input type="checkbox" data-t="stroke" ${T.stroke?'checked':''}>縁取り</label><label class="ck"><input type="checkbox" data-t="bg" ${T.bg?'checked':''}>後ろの帯</label></div></details></div></div>
  <div class="lyt" id="pnLyL">${T.lines.map((l,i)=>`<button class="lyr" data-ly="${i}" aria-pressed="${i===selL}" style="--k:${TC[l.tag]||NOC}">${lyRow(l,i)}</button>`).join('')}</div></div></div>`}
const lyRow=(l,i)=>`${!i||P.tel.lines[i-1].k!==l.k?`<i>${TN[l.tag]||'—'}</i>`:'<i></i>'}<span class="num">${l.s==null?'--:--':fmt(l.s)}</span><b class="${l.h?'off':''}">${esc(l.x)}</b>`;
function vLySel(){const l=P.tel.lines[selL];if(!l)return'';return`<p class="lyx">${esc(l.x)}</p><div class="pnrow" style="margin:8px 0"><button data-lyn="-0.1" ${l.s==null?'disabled':''}>−0.1</button><button data-lyn="0.1" ${l.s==null?'disabled':''}>＋0.1</button><button data-act="lyhere">今の位置から出す</button><button data-act="lyend" ${l.s==null?'disabled':''}>今の位置で消す</button>${l.e!=null?'<button data-act="lyopen">次の行まで出す</button>':''}<button data-act="lyhide">${l.h?'出す':'この行は出さない'}</button></div>`}
function lySel(){document.querySelectorAll('#pnLyL [data-ly]').forEach((e,i)=>{e.setAttribute('aria-pressed',i===selL)});const e=$('pnLySel');if(e)e.innerHTML=vLySel()}
function lyRef(){const L=$('pnLyL');if(L)[...L.children].forEach((e,i)=>e.innerHTML=lyRow(P.tel.lines[i],i));lySel();lastL=null;paint()}
/* 前後の行を追い越すような直しは受けない（順番が入れ替わると、叩いた記録と合わなくなるため） */
function lySet(t){const L=P.tel.lines,l=L[selL],a=L.slice(0,selL).reverse().find(x=>x.s!=null),b=L.slice(selL+1).find(x=>x.s!=null);t=+clamp(t,0,P.song.dur-.1).toFixed(3);if(a&&t<a.s+.1||b&&t>b.s-.1){toast('前後の行を追い越します。先に前後の行を直してください');return false}const d=l.s==null?0:t-l.s;l.s=t;if(l.e!=null){l.e=+(l.e+d).toFixed(3);if(l.e<=l.s+.1)l.e=null}mark();lyRef();return true}
const lyNudge=d=>{const l=P.tel.lines[selL];if(lySet(l.s+d)&&!playing)seek(l.s)};
function lyShift(d){const L=P.tel.lines.filter(l=>l.s!=null);if(!L.length)return;if(L.some(l=>l.s+d<0||l.s+d>P.song.dur-.1)){toast('これ以上ずらせません');return}for(const l of L){l.s=+(l.s+d).toFixed(3);if(l.e!=null)l.e=+Math.min(P.song.dur,l.e+d).toFixed(3)}mark();lyRef();toast('全部の行を '+Math.abs(d)+'秒 '+(d<0?'早く':'遅く')+'しました')}
/* 叩いて合わせる：叩くと次の行が出る。X で今の行を消す（間奏の前など） */
function lyTap(t){const L=P.tel.lines,p=rec.log[rec.log.length-1];if(p&&t-p.t<.12||rec.i>=L.length)return;rec.log.push({i:rec.i,t});rec.i++;lyUI();const b=$('pnTap');if(b){b.classList.add('hit');setTimeout(()=>b.classList.remove('hit'),110)}}
function lyOff(){if(!rec||!playing||!playing.s)return;const t=+heardT().toFixed(3),p=rec.log[rec.log.length-1];if(!p||p.off||t-p.t<.12)return;rec.log.push({i:p.i,t,off:true});lyUI()}
function vLyRec(){const L=P.tel.lines,i=rec.i,p=rec.log[rec.log.length-1],n=rec.log.filter(x=>!x.off).length;
  return`<div class="kara"><p class="kp">${p&&!p.off?esc(L[p.i].x):'　'}</p><p class="kn">${i<L.length?esc(L[i].x):'全部の行が終わりました'}</p><p class="kf">${L.slice(i+1,i+3).map(l=>esc(l.x)).join('<br>')||'　'}</p><span class="num" id="pnLyT"></span></div>
  <button id="pnTap">${!playing?'始める':i<L.length?'この行が始まったら叩く':'終わり'}<span class="num" style="font-size:24px;margin-left:10px">${i} / ${L.length}</span></button><p class="dim">スペースキー・T キーでも叩けます。間奏の前などで文字を消すときは X キー</p>
  <div class="pnrow"><button data-act="lyoff" ${p&&!p.off?'':'disabled'}>今の行を消す</button><button data-act="lyundo" ${rec.log.length?'':'disabled'}>1つ取り消す</button><button data-act="recx">やめる</button><button class="pri" data-act="lyok" ${n?'':'disabled'}>ここまでを使う</button></div>`}
function lyUI(){const e=$('pnLyU');if(e&&rec)e.innerHTML=vLyRec();paint()}
function lyOk(){const L=P.tel.lines,G=rec.log,a=rec.from,on=G.filter(x=>!x.off);rec=null;halt();const last=G[G.length-1].t;for(const g of on)Object.assign(L[g.i],{s:g.t,e:null});for(const g of G)if(g.off)L[g.i].e=g.t;
  let lost=0;L.forEach((l,i)=>{if(i<a&&l.s!=null){if(l.s>on[0].t-.1){l.s=l.e=null;lost++}else if(l.e!=null&&l.e>on[0].t)l.e=null}if(i>on[on.length-1].i&&l.s!=null&&l.s<last+.1){l.s=l.e=null;lost++}});
  selL=a;cur=Math.max(0,on[0].t-1);mark();render();toast(on.length+'行を合わせました'+(lost?'。順番が合わなくなった '+lost+'行は、時刻を空にしました':''))}
function paintLyr(t){const T=$('pnLyT');if(T)T.textContent=fmt(t);if(rec||!$('pnStage'))return;const I=lyItems(),c=I.find(x=>t>=x.s&&t<x.e),id=c?c.id:'',bg=lyBg(t),S=$('pnStage'),K=P.tel;
  if(S.dataset.bg!==bg.slice(-40)){S.dataset.bg=bg.slice(-40);S.style.backgroundImage=bg?`url(${bg})`:''}
  if(lastL===id)return;lastL=id;const X=$('pnLyX');X.innerHTML=c?H.wrap(c.x,K).map(esc).join('<br>'):'';X.className=(K.stroke?'st ':'')+(K.bg&&c?'bg ':'')+(c&&playing?'pop':'');X.style.cssText=`top:${K.y}%;color:${K.color};font-size:${K.size}cqmin;font-family:${H.fonts[K.font][1].replace(/"/g,"'")}`;
  const L=$('pnLyL'),i=c?P.tel.lines.indexOf(c.l):-1;[...L.children].forEach((e,n)=>e.classList.toggle('on',n===i));
  if(i>=0&&playing&&Date.now()-userAt>3000){const e=L.children[i];L.scrollTo({top:e.offsetTop-L.clientHeight*.38,behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'auto':'smooth'})}}
/* ---------- 公開 ----------
   字数は、各サービスの上限のうち低いほうに合わせる（TikTok は 2,200 と 4,000 の両方の情報があるため 2,200）。X は全角を2と数え、URL は23 */
const PUB={youtube:{n:'YouTube',url:'https://studio.youtube.com/',yt:1},tiktok:{n:'TikTok',url:'https://www.tiktok.com/upload',mx:2200},insta:{n:'Instagram',url:'https://www.instagram.com/',mx:2200},x:{n:'X',url:'https://x.com/compose/post',mx:280,w:1}};
const CHK=[['watch','書き出した動画を、最初から最後まで見た','音のずれ・歌詞の間違い・急な切れ目・不自然な手や文字がないか'],['like','実在の人・ロゴ・ほかの作品に似たものが写っていない','AI の動画は、頼んでいなくても混ざることがあります'],['music','この曲を公開してよいことを確かめた','使った音楽 AI の料金プランと、収益化してよいか。市販の曲は権利者の許可がいります'],['ai','投稿の画面で、AI を使ったことを申告する','ai'],['vis','公開範囲を確かめた','まず限定公開で上げて、自分で見直すと安心です']];
const AINOTE={youtube:'AI で作った曲が主役の動画や、実写に見える AI の映像は申告が必要です。アニメ調の映像だけなら不要とされています',tiktok:'実写に見える AI の映像・音は、ラベルを付ける決まりです',insta:'実写に見える AI の映像は、「AI ラベルを追加」を選びます',x:'決まりが変わることがあるので、投稿の画面で確かめてください'};
const wlen=t=>{let n=0;for(const c of t.replace(/https?:\/\/\S+/g,()=>'x'.repeat(23))){const u=c.codePointAt(0);n+=u<=0x10ff||u>=0x2000&&u<=0x200d||u>=0x2010&&u<=0x201f||u>=0x2032&&u<=0x2037?1:2}return n};
const tagList=()=>[...new Set(P.pub.tags.split(/[,、，\n#＃]+/).map(x=>x.trim()).filter(Boolean))],hashes=n=>tagList().slice(0,n).map(t=>'#'+t.replace(/[\s・\-!！?？.。&＆'’"”/／()（）]+/g,'')).filter(t=>t.length>1).join(' ');
function creditOf(){if(P.pub.credit!=null)return P.pub.credit;const L=[];if(P.src)L.push('原作：『'+P.src.title+'』'+(P.src.pen?P.src.pen:''));if(P.music.style.trim())L.push('音楽：'+(P.music.svc==='other'?'':SVC[P.music.svc].n+' ')+'（AI で生成）');if(P.cuts.some(c=>c.file))L.push('映像：AI で生成');return L.join('\n')}
function pubOut(k){const U=P.pub,S=PUB[U.svc],J=a=>a.map(x=>x.trim()).filter(Boolean).join('\n\n');return k==='title'?U.title.trim():k==='tags'?tagList().join(','):k==='desc'?J([U.desc,creditOf(),hashes(3)]):J([U.cap,S.w?'':creditOf(),hashes(S.w?2:5)])}
const pubF=()=>PUB[P.pub.svc].yt?[['title','タイトル',100],['desc','説明文',5000],['tags','タグ',500]]:[['cap','投稿文',PUB[P.pub.svc].mx]];
const pubLen=k=>PUB[P.pub.svc].w&&k==='cap'?wlen(pubOut(k)):[...pubOut(k)].length;
function pubBad(){const o=[];for(const[k,l,mx]of pubF()){const n=pubLen(k);if(!n&&k!=='tags')o.push(l+'がまだ空です');else if(n>mx)o.push(l+'が長すぎます（'+n.toLocaleString()+' / '+mx.toLocaleString()+'）');if(PUB[P.pub.svc].yt&&k!=='tags'&&/[<>]/.test(pubOut(k)))o.push(l+'に < > は使えません')}return o}
function pubCnt(){for(const[k,,mx]of pubF()){const e=document.querySelector(`#plan [data-pcnt="${k}"]`),n=pubLen(k);if(e){e.textContent=n.toLocaleString()+' / '+mx.toLocaleString();e.classList.toggle('over',n>mx)}}const w=$('pnPubO');if(w)w.textContent=pubOut(PUB[P.pub.svc].yt?'desc':'cap')||'（まだ空です）'}
function pubCopy(k,b){const v=pubOut(k),f=pubF().find(x=>x[0]===k);if(!v){toast('まだ空です');return}copy(v,pubLen(k)>f[2]?f[2].toLocaleString()+'字を超えています。コピーはしました':f[1]+'をコピーしました');b.classList.add('done');b.textContent='✓ コピー済み'}
const svcRow=()=>`<div class="w pnrow"><b>出す場所</b>${Object.keys(PUB).map(k=>`<button data-psvc="${k}" class="sv" aria-pressed="${P.pub.svc===k}">${PUB[k].n}</button>`).join('')}</div>`;
function vPub(){return pb==='thumb'?vThumb():pb==='check'?vCheck():vPubText()}
function vPubText(){const U=P.pub,S=PUB[U.svc],F=(k,l,rows,ph,cp)=>{const m=pubF().find(x=>x[0]===k);return`<div class="mf"><div class="pnrow"><span class="ml">${l}</span>${m?`<span class="num ct2" data-pcnt="${k}"></span><button data-pcp="${k}">コピー</button>`:''}</div>${rows===1?`<input type="text" data-p="${k}" aria-label="${l}" maxlength="1000" value="${esc(U[k])}" placeholder="${ph}">`:`<textarea data-p="${k}" aria-label="${l}" rows="${rows}" maxlength="20000" placeholder="${ph}">${esc(U[k])}</textarea>`}</div>`};setTimeout(pubCnt);
  return`<div class="pnform mus">${svcRow()}
  <section class="w pncard"><h4><i>1</i>文を AI に頼む</h4><div class="pnrow"><button class="pri" data-act="pubask">頼む文をコピー</button><button data-act="pubpaste">返事を貼り付ける</button><span class="dim">企画・歌詞・コンテをまとめて渡します。4つの出す場所の分が一度にそろいます</span></div></section>
  <section class="w pncard"><h4><i>2</i>${S.n} へコピー<a class="opn" href="${S.url}" target="_blank" rel="noopener noreferrer">${S.n} を開く ↗</a></h4>
  ${S.yt?F('title','タイトル',1,'終電のあとで')+F('desc','説明文',6,'この動画について、2〜3文で'):F('cap','投稿文',4,'見たくなる一言を')}
  ${F('tags','タグ（「,」で区切る）',1,'オリジナル曲, シティポップ, 夜')}
  <div class="mf"><div class="pnrow"><span class="ml">制作の表記</span>${U.credit!=null?'<button data-act="pubcr">自動に戻す</button>':'<span class="dim">自動で作りました。書き換えられます</span>'}</div><textarea data-p="credit" aria-label="制作の表記" rows="3" maxlength="2000">${esc(creditOf())}</textarea></div>
  <details class="srcv"><summary>コピーされる${S.yt?'説明文':'投稿文'}を見る</summary><pre id="pnPubO"></pre>${S.w?'<p class="dim">X では字数が短いので、制作の表記は入れません。全角は2字に数えます</p>':''}</details></section></div>`}
function pubPrompt(){const b=P.brief,L=['あなたは動画の宣伝が得意な編集者です。次の動画を投稿するときの文を作ってください。','','# 動画'],add=(k,v)=>{if(String(v||'').trim())L.push('- '+k+'：'+String(v).trim())};
  add('ひとことで言うと',b.one);add('種類',b.kind);add('質感・画風',b.look);add('見終わった後の気持ち',b.feel);add('見せる相手・目的',b.who);add('曲名',P.music.title);add('曲の雰囲気',P.music.style);if(L[L.length-1]==='# 動画')L.push('- （下の内容から読み取る）');
  if(P.src&&P.src.syn)L.push('','# 原作『'+P.src.title+'』のあらすじ',P.src.syn.slice(0,1500));if(b.lyrics.trim())L.push('','# 歌詞',b.lyrics.trim().slice(0,4000));const C=P.cuts.map(c=>c.text.trim()).filter(Boolean).slice(0,40);if(C.length)L.push('','# 場面',...C.map((x,i)=>(i+1)+'. '+x));
  L.push('','# 決まり','- 上に書いてあることだけをもとにし、実績・再生数・受賞などを作らない','- 大げさな言葉や、内容と違う煽りは使わない。結末は明かさない','- タイトルは100字まで。大事な言葉は前半の30字に入れる','- 説明文は2〜4文。最初の1文で、どんな動画かが分かるようにする','- タグは5〜10個。「,」で区切り、# は付けない。関係のない人気の言葉は入れない','- 短い投稿文は、改行も含めて80字まで（X・TikTok・Instagram 用）。URL とタグは入れない','- サムネイルの文字は12字まで。タイトルと同じ言葉をくり返さない','- < と > は使わない','','# 答え方','次の見出しをこのまま使い、前置きや説明は書かない。','【タイトル】','【説明文】','【タグ】','【短い投稿文】','【サムネイルの文字】');return L.join('\n')}
function parsePub(txt){const K={'タイトル':'title','説明文':'desc','タグ':'tags','短い投稿文':'cap','サムネイルの文字':'th'},o={},er=[],wa=[];let k='';for(const raw of txt.replace(/\r/g,'').split('\n')){if(/^\s*```/.test(raw))continue;const m=raw.match(/^[\s#*]*【\s*(タイトル|説明文|タグ|短い投稿文|サムネイルの文字)[^】]*】[\s*：:]*(.*)$/);if(m){k=K[m[1]];o[k]=m[2].trim()}else if(k)o[k]+=(o[k]?'\n':'')+raw.trimEnd()}
  for(const q in o){o[q]=o[q].trim();if(!o[q])delete o[q]}if(o.title)o.title=o.title.split('\n')[0].replace(/^「(.*)」$/,'$1').slice(0,1000);if(o.tags)o.tags=o.tags.replace(/\s*\n\s*/g,', ').replace(/[#＃]/g,'');if(o.th)o.th=o.th.slice(0,200);
  if(!Object.keys(o).length)er.push('【タイトル】などの見出しが見つかりません');else for(const[q,l]of[['title','タイトル'],['desc','説明文'],['cap','短い投稿文']])if(!o[q])wa.push('【'+l+'】がありません。今のまま残します');if(o.title&&[...o.title].length>100)wa.push('タイトルが100字を超えています。短くしてください');return{o,er,wa}}
/* サムネイル：場面の絵（P.pub.th.img。基準画像と同じ所に置く）に文字を重ねる。大きさは画面の比率と同じ */
let thBg=null,thKey='';
const thDim=()=>$('ratio').value.split('x').map(Number);
function thDraw(c,bg){const T=P.pub.th,[W,h]=thDim(),g=c.getContext('2d');if(c.width!==W||c.height!==h){c.width=W;c.height=h}g.fillStyle='#10161d';g.fillRect(0,0,W,h);
  if(bg){const k=Math.max(W/bg.width,h/bg.height),w=bg.width*k,q=bg.height*k;g.drawImage(bg,(W-w)/2,(h-q)/2,w,q)}const t=T.text.trim();if(!t)return;
  const fs=Math.min(W,h)*T.size/100,st={size:T.size,font:T.font,bold:true},L=t.split('\n').flatMap(x=>H.wrap(x,st)),lh=fs*1.22,bh=lh*L.length,y=clamp(h*T.y/100-bh/2,h*.05,Math.max(h*.05,h*.95-bh));
  g.font=`bold ${fs}px ${H.fonts[T.font][1]}`;g.textAlign='center';g.textBaseline='middle';g.lineJoin='round';L.forEach((x,i)=>{const Y=y+lh*(i+.5);g.shadowColor='rgba(0,0,0,.55)';g.shadowBlur=fs*.3;g.lineWidth=fs*.2;g.strokeStyle='rgba(0,0,0,.9)';g.strokeText(x,W/2,Y);g.shadowBlur=0;g.fillStyle=T.color;g.fillText(x,W/2,Y)})}
async function thPaint(){const c=$('pnTh'),k=P.pub.th.img;if(!c)return;if(thOff){thDraw(c,thOff);return}if(k!==thKey){thDraw(c,null);const b=k&&await getImg(k),bm=b?await createImageBitmap(b).catch(()=>null):null;if(P.pub.th.img!==k)return;if(thBg)thBg.close();thBg=bm;thKey=k;const w=$('pnThW');if(w)w.textContent=k&&!bm?'この端末に絵がありません。選び直してください':''}if($('pnTh'))thDraw($('pnTh'),thBg)}
async function thSet(blob){const k='ref:'+uid();try{await H.img.put(k,blob)}catch(_){toast('画像を保存できませんでした（端末の空き容量を確かめてください）');return}P.pub.th.img=k;thOff=null;mark();if(phase==='pub'&&pb==='thumb')thPaint()}
async function thFile(f){if(!f||f.type&&!f.type.startsWith('image/')){toast('画像のファイルを選んでください');return}if(f.size>40*1048576){toast('画像が大きすぎます（40MBまで）');return}const p=P;let b;try{b=await toJpeg(f)}catch(_){toast('この画像は読み込めませんでした');return}if(P===p)await thSet(b)}
/* つまみを動かしている間は見本だけ替え、止まったら1枚だけ保存する */
let thTm=0;
function thMove(t){thT=t;const q=++thSeq,p=P,v=$('pnThV');if(v)v.textContent=fmt(t);clearTimeout(thTm);H.frame(t).then(async r=>{if(q!==thSeq||P!==p||!$('pnTh'))return;if(!r){toast('この場面は、仮の絵か、つながっていない素材です。ほかの場面を選んでください');return}thOff=r;thDraw($('pnTh'),r);thTm=setTimeout(()=>{if(q!==thSeq||P!==p)return;r.toBlob(b=>{if(b&&q===thSeq&&P===p)thSet(b)},'image/jpeg',.93)},500)})}
function thGo(t){const e=$('pnThT');if(e){e.value=t;H.setP(e)}thMove(t)}
function vThumb(){const T=P.pub.th,m=H.marks(),[w,h]=thDim(),V=P.pub.svc==='youtube'&&h>w;return`<div class="lybody thb"><div class="lyl"><canvas id="pnTh" class="lystage" style="aspect-ratio:${w}/${h};--w:${w/h}" aria-label="サムネイルの見本"></canvas><p class="warn" id="pnThW"></p>
  ${m.total?`<div class="pncard"><div class="pnrow"><b>場面を選ぶ</b><span class="num" id="pnThV" style="margin-left:auto">${fmt(Math.min(thT,m.total))}</span></div><input type="range" id="pnThT" min="0" max="${Math.max(0,m.total-.05).toFixed(2)}" step="0.05" value="${thT}" aria-label="場面の時刻"><div class="pnrow thm">${m.at.slice(0,80).map((t,i)=>`<button class="num" data-tht="${t}" aria-label="${i+1}番目の動画の場面">${i+1}</button>`).join('')}</div></div>`:'<div class="pncard dim">編集に動画を並べると、その場面から選べます</div>'}</div>
  <div class="lyl"><div class="pncard" style="display:grid;gap:12px"><label class="pnf">文字（なくてもよい。改行もできる）<textarea data-h="text" rows="2" maxlength="200" placeholder="${esc(P.music.title||'終電のあとで')}">${esc(T.text)}</textarea></label><div class="pnseg">${[[15,'上'],[50,'中央'],[85,'下']].map(x=>`<button data-thy="${x[0]}" aria-pressed="${T.y===x[0]}">${x[1]}</button>`).join('')}</div>
  <div class="lylook"><label class="pnf">大きさ<select data-h="size">${opt(T.size,[[10,'小'],[14,'中'],[18,'大'],[24,'特大']])}</select></label><label class="pnf">書体<select data-h="font">${opt(T.font,Object.entries(H.fonts).map(([k,f])=>[k,f[0]]))}</select></label><label class="pnf">色<input type="color" data-h="color" value="${T.color}"></label></div>
  <div class="pnrow"><button class="pri" data-act="thsave">画像を保存</button><button data-act="thpick">別の画像を使う</button></div><p class="dim">${w}×${h}・2MB までの JPEG。${V?'縦の動画（ショート）では、投稿の画面で場面を選ぶ形になることがあります':'スマホでは小さく出るので、文字は少なく大きくが見やすいです'}</p></div></div></div>`}
/* 最後の確認：アプリが調べられるものは自動、調べられないものは自分で印を付ける */
function pubAuto(){const s=H.pubState(),t=pubBad(),T=P.tel.lines.some(l=>l.s!=null&&!l.h),same=exd&&exd.h===H.editSig(),o=[];
  o.push(['edit',s.n>0&&!s.hold,s.n?(s.hold?'仮の絵のカットが '+s.hold+'個残っています':'カットがすべて動画になっている'):'編集に動画がまだありません','編集へ']);
  if(T)o.push(['lyr',s.lyr>0,s.lyr?'歌詞テロップが入っている':'歌詞テロップが、まだ編集に入っていません','歌詞テロップへ']);
  o.push(['out',!!same,!exd?'動画をまだ書き出していません':same?'今の編集の内容で書き出してある':'書き出した後に、編集が変わっています','書き出す']);
  o.push(['text',!t.length,t.length?t.join('。'):PUB[P.pub.svc].n+' の文がそろっている','投稿の文へ']);
  if(P.pub.svc==='youtube')o.push(['thumb',!!P.pub.th.img,P.pub.th.img?'サムネイルがある':'サムネイルがまだありません','サムネイルへ']);return o}
function pubGo(k){if(k==='edit')setPhase('edit');else if(k==='lyr'){mk='lyr';setPhase('make')}else if(k==='out'){if(setPhase('edit'))H.export()}else{pb=k;render();H.save()}}
function vCheck(){const A=pubAuto(),U=P.pub,n=A.length+CHK.length,ok=A.filter(x=>x[1]).length+CHK.filter(c=>U.done[c[0]]).length,all=ok===n,S=PUB[U.svc],url=U.urls[U.svc]||'',good=/^https?:\/\/\S+$/.test(url);
  return`<div class="pnform mus">${svcRow()}<section class="w pubhero ${all?'all':''}"><div class="ring" style="--v:${ok/n}"><b class="num">${ok}<small>/${n}</small></b></div><div><h3>${U.at?'公開しました！':all?'準備ができました。いってらっしゃい！':'公開まで、あと '+(n-ok)+'つ'}</h3><p class="dim">${U.at?U.at.replace(/-/g,'/')+' に公開':all?'動画のファイルと文を持って、'+S.n+' へ':'緑はアプリが調べた結果、チェックは自分の目で確かめるものです'}</p>${all||U.at?`<a class="gob" href="${S.url}" target="_blank" rel="noopener noreferrer">${S.n} を開く ↗</a>`:''}</div></section>
  <section class="w pncard chk">${A.map(x=>`<div class="ci ${x[1]?'ok':'ng'}"><i>${x[1]?'✓':'!'}</i><span>${esc(x[2])}</span>${x[1]?'':`<button data-pgo="${x[0]}">${x[3]}</button>`}</div>`).join('')}${CHK.map(c=>`<label class="ci ck ${U.done[c[0]]?'ok':''}"><input type="checkbox" data-k2="${c[0]}" ${U.done[c[0]]?'checked':''}><span>${c[1]}<small>${c[2]==='ai'?AINOTE[U.svc]:c[2]}</small></span></label>`).join('')}
  <p class="dim">申告の決まりは変わることがあります。<a class="opn" href="https://support.google.com/youtube/answer/14328491" target="_blank" rel="noopener noreferrer">YouTube の説明 ↗</a></p></section>
  <section class="w pncard"><h4>公開したら、記録しておく</h4><div class="pnrow"><input type="text" inputmode="url" data-pu="${U.svc}" aria-label="${S.n} の URL" maxlength="500" value="${esc(url)}" placeholder="${S.n} の URL" style="flex:1;min-width:180px">${good?`<a class="opn" href="${esc(url)}" target="_blank" rel="noopener noreferrer">開く ↗</a>`:''}<button data-act="pubat">${U.at?'公開の記録を消す':'今日公開した'}</button></div>${url&&!good?'<p class="warn">https:// から始まる URL を入れてください</p>':''}</section></div>`}
const ACT={
  pubask(){copy(pubPrompt(),'頼む文をコピーしました。AI に貼り付けてください')},pubpaste(){openDlg('pub')},pubcr(){P.pub.credit=null;mark();render()},
  pubat(){const d=new Date();P.pub.at=P.pub.at?'':[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');mark();render();if(P.pub.at)toast('公開おめでとうございます！')},
  thpick(){$('pnImg').click()},
  async thsave(){await thPaint();const c=$('pnTh');if(!P.pub.th.img&&!thOff){toast('先に場面か画像を選んでください');return}let b=null;for(const q of[.93,.85,.75,.6]){b=await new Promise(z=>c.toBlob(z,'image/jpeg',q));if(b&&b.size<2e6)break}if(!b){toast('画像にできませんでした');return}const a=document.createElement('a'),u=URL.createObjectURL(b);a.href=u;a.download='thumbnail.jpg';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),30000);toast('サムネイルを保存しました')},
  lynew(){lyRead();const n=lyAuto();mark();render();toast(n?n+'行は合う区間がなく、時刻が空です。叩いて合わせられます':'大まかに割りました。「歌に合わせて叩く」で仕上げてください')},
  lyread(){const n=lyRead();mark();render();toast(n?'読み直しました。時刻が空の行が '+n+'行あります':'読み直しました')},
  lyauto(b){if(!twice(b,'もう一度押すと割り直す'))return;const n=lyAuto();mark();render();toast(n?n+'行は合う区間がありません':'小節から割り直しました（元に戻せます）')},
  lyrec(){halt();loop=null;const L=P.tel.lines,i=clamp(selL,0,L.length-1),s=L[i].s,pv=L.slice(0,i).reverse().find(l=>l.s!=null);cur=Math.max(0,s!=null?s-3:pv?pv.s:P.song.use?P.song.use[0]-1:0);if(i===0)cur=P.song.use?Math.max(0,P.song.use[0]-1):0;rec={ly:true,taps:[],log:[],i,from:i};render()},
  lyoff:lyOff,lyundo(){const p=rec.log.pop();if(p&&!p.off)rec.i=p.i;lyUI()},lyok:lyOk,
  lyhere(){const l=P.tel.lines[selL];lySet(curT())},lyend(){const l=P.tel.lines[selL],t=+curT().toFixed(3);if(t<l.s+.1){toast('出る時刻より後ろで押してください');return}l.e=t;mark();lyRef()},lyopen(){P.tel.lines[selL].e=null;mark();lyRef()},lyhide(){const l=P.tel.lines[selL];l.h=!l.h;mark();lyRef()},
  lyput(){halt();const I=lyItems();if(!I.length){toast('時刻の入った行がありません');return}const n=H.clipInfo().n,k=H.lyrCount();if(!n){toast('先に「カットの生成」の「編集に並べる」で動画を並べてください');return}if(k){$('pnTelB').innerHTML=`<p>編集に入っている歌詞 ${k}個を、今の ${I.length}行に入れ替えます。ほかのテキストはそのままです。</p><label class="ck"><input type="checkbox" id="pnTelK" checked>編集で直した見た目と文字は残す</label>`;$('pnTel').classList.add('open')}else lyGo(false)},
  src:openSrc,srcx(){P.src=null;P.srcOff=[];mark();render();toast('外しました（元に戻せます）')},
  mask(){copy(musicPrompt(),'頼む文をコピーしました。AI に貼り付けてください')},mpaste(){openDlg('music')},nxt(){const t=nextTag();if(t)tagNow(t,true)},
  mall(){copy(SVC[P.music.svc].f.filter(f=>fval(f[0]).trim()&&!(isInst()&&f[0]==='lyrics')).map(f=>'【'+f[1]+'】\n'+fval(f[0]).trim()).join('\n\n'),'全部まとめてコピーしました')},
  open(){$('pnFile').click()},
  async sample(){const g=++gen,m=sample();await newSong({name:'試しの音',size:0,kind:'sample'},m,44100,mkBuf(m,44100),g)},
  none(){P.song={name:'曲なし',size:0,kind:'none',dur:30,bpm:120,off:0,beats:4,mode:'auto',heads:[],tags:{},cand:[],use:null,ok:true,pk:null};gkey='';mark();render()},
  play(){if(rec&&!playing){recTap();return}playing?stop():play()},top(){view.a=0;if(rec&&rec.taps.length)return;seek(0)},loop(){setLoop(!loop)},
  click(b){click=!click;b.setAttribute('aria-pressed',click);resched()},zi(){zoom(.6)},zo(){zoom(1/.6)},
  ok(){const s=P.song;if(!s.ok){s.ok=true;mark()}halt();sub='conte';render();H.save()},
  auto(){const s=P.song;if(s.mode==='auto')return;remap(()=>{s.mode='auto';s.ok=false});mark();render()},rec:recStart,
  untap(){rec.taps.pop();recUI()},retap(){recStart()},recx(){rec=null;halt();render()},recok:recOk,
  bgm(){const f=files.get(fkey(P.song));if(P.song.kind!=='file'){toast('試しの音は入れられません');return}if(!f){toast('先に曲のファイルを選んでください');$('pnFile').click();return}halt();H.addBgm(f)},
  ask(){if(!P.song.ok){toast('先に「曲と小節」で小節を確定してください');return}copy(contePrompt(),'コンテを頼む文をコピーしました。AI に貼り付けてください')},
  paste(){if(!P.song.ok){toast('先に「曲と小節」で小節を確定してください');return}openDlg('conte')},
  autocut(b){if(P.cuts.some(c=>c.text||c.view||c.prompt||c.file)&&!twice(b,'もう一度押すと割り直す'))return;autoCuts()},
  addcut(){const p=placed(),l=span()[1],a=p.length?p[p.length-1].b+1:span()[0];P.cuts.push(newCut(Math.min(split,l-a+1)));selC=P.cuts.length-1;mark();render()},
  cm(){const c=P.cuts[selC],n=P.cuts[selC+1];c.n--;if(n)n.n++;mark();render()},cp(){const c=P.cuts[selC],n=P.cuts[selC+1];c.n++;if(n)n.n--;mark();render()},
  cs(){const o=placed()[selC],c=o.c,k=c.n>>1,B=grid().bars,t=(B[Math.min(o.b-k,B.length-1)]||[0,0])[1]-(B[o.a]||[0])[0],f=c.file&&t>0&&c.file.off+t<c.file.dur-.2?{...c.file,off:+(c.file.off+t).toFixed(3)}:null;c.dir=null;P.cuts.splice(selC+1,0,{...c,id:uid(),n:k,st:f?c.st:0,file:f});c.n-=k;mark();render()},
  cj(){const c=P.cuts[selC],ids0=cutRefs(c).map(x=>x.id),[n]=P.cuts.splice(selC+1,1);c.n+=n.n;c.dir=null;c.view=c.view||n.view;c.text=[c.text,n.text===c.text?'':n.text].filter(Boolean).join('。');c.prompt=[c.prompt,n.prompt===c.prompt?'':n.prompt].filter(Boolean).join('。');if(c.refs||n.refs)c.refs=[...new Set([...ids0,...cutRefs(n).map(x=>x.id)])];if(!c.file){c.file=n.file;c.st=n.file?n.st:0}mark();render()},
  dask(){if(!P.song.ok){toast('先に「曲と小節」で小節を確定してください');return}const T=needDir().slice(0,DIR_STEP);if(T.length)copy(dirPrompt(T),'カット '+T.map(o=>o.i+1).join('・')+' の演出を頼む文をコピーしました')},
  done1(){const o=placed()[selC];if(!P.song.ok){toast('先に「曲と小節」で小節を確定してください');return}if(o.over||!o.c.text.trim()){toast('先にコンテで、使う範囲の中に、何が映るかを書いてください');return}copy(dirPrompt([o]),'カット '+(selC+1)+' の演出を頼む文をコピーしました')},
  dpaste(){openDlg('dir')},cnx(){copyNext()},csv:saveAll,cps(){const c=P.cuts[selC],n=cutRefs(c).filter(x=>x.img).length;copy(stillPrompt(c),'最初の絵を作る文をコピーしました'+(n?'。基準画像 '+n+'枚も付けてください':''))},
  cpc(){const st=P.via==='still',n=st?0:cutRefs(P.cuts[selC]).filter(x=>x.img).length;copy(fullPrompt(P.cuts[selC]),'カット '+(selC+1)+' のプロンプトをコピーしました'+(st?'。①で作った絵を1枚付けてください':n?'。基準画像 '+n+'枚も付けてください':''))},cauto(){P.cuts[selC].refs=null;mark();render()},
  rask(){copy(refAsk(),'挙げてもらう文をコピーしました。AI に貼り付けてください')},rpaste(){openDlg('ref')},rcp(){copy(refPromptOf(refBy(selR)),'画像を作る文をコピーしました')},rpick(){$('pnImg').click()},rci(){copyImg(refBy(selR))},rsv(){saveImg(refBy(selR))},rauto(){refBy(selR).prompt='';mark();render()},
  rdel(){const i=P.refs.findIndex(x=>x.id===selR);if(i<0)return;P.refs.splice(i,1);selR=(P.refs[i]||P.refs[i-1]||{id:''}).id;mark();render();toast('消しました（元に戻せます）')},autop(){P.cuts[selC].prompt='';mark();render()},
  vmany(){const e=$('pnVids');e.multiple=true;e.dataset.one='';e.click()},vpick(){const e=$('pnVids');e.multiple=false;e.dataset.one=P.cuts[selC].id;e.click()},vx(){const c=P.cuts[selC];c.file=null;if(c.st===1||c.st===2)c.st=0;mark();render()},lay:openLay,
  next(){const n=P.cuts.length;for(let k=1;k<=n;k++){const i=(selC+k)%n;if(P.cuts[i].st===0||P.cuts[i].st===3){selC=i;render();showCut();return}}toast('未生成のカットはありません')}};
const nmOf=(a,b)=>a===b?a+'小節':a+'〜'+b+'小節';
let arm=null;function twice(b,t){if(arm===b){arm=null;return true}arm=b;const o=b.textContent;b.textContent=t;setTimeout(()=>{if(arm===b)arm=null;b.textContent=o},3000);return false}
function showCut(){const e=document.querySelector('#pnSpine [aria-pressed=true]');if(e)e.scrollIntoView({inline:'center',block:'nearest'})}
let dlg='conte';
function openDlg(k){dlg=k;$('pnFix').classList.add('hidden');if(k==='dir'){$('pnDlgT').textContent='演出の返事を貼り付ける';$('pnUse').textContent='この演出にする';$('pnTxt').placeholder='【カット1】\n視点：…\nカメラ：…\n最初の絵：…\n0-2秒：…';$('pnTxt').value='';check();$('pnDlg').classList.add('open');$('pnTxt').focus();return}if(k==='pub'){$('pnDlgT').textContent='投稿の文の返事を貼り付ける';$('pnUse').textContent='この内容を入れる';$('pnTxt').placeholder='【タイトル】\n…\n【説明文】\n…\n【タグ】\n…\n【短い投稿文】\n…';$('pnTxt').value='';check();$('pnDlg').classList.add('open');$('pnTxt').focus();return}const mu=k==='music';if(k==='ref'){$('pnDlgT').textContent='人物・場所・小物の返事を貼り付ける';$('pnUse').textContent='この内容を足す';$('pnTxt').placeholder='人物 | ミオ | 黒いショートボブ、紺のコート\n場所 | 駅のホーム | …'}else{$('pnDlgT').textContent=mu?'歌詞とスタイルの返事を貼り付ける':'コンテの返事を貼り付ける';$('pnUse').textContent=mu?'この内容を入れる':'このコンテにする';$('pnTxt').placeholder=mu?'【タイトル】\n…\n【スタイル】\n…\n【歌詞】\n[Verse]\n…':'1-4 | 斜め後ろ・全身 | 誰もいない駅のホーム\n5-8 | …'}$('pnTxt').value='';check();$('pnDlg').classList.add('open');$('pnTxt').focus()}
function check(){const r=check0(),f=!!r&&(dlg==='conte'||dlg==='dir')&&!!(r.er.length||r.wa.length);$('pnFix').classList.toggle('hidden',!f);return r}
function fixAsk(){const r=check();if(!r)return;copy(['さっきの返事を、次の所だけ直して、同じ形でもう一度全部書いてください。動作を縮めたり早くしたりせず、減らすか分けるかで直してください。','',...[...r.er,...r.wa].map(x=>'- '+x)].join('\n'),'直しを頼む文をコピーしました。同じ会話に貼り付けてください')}
function check0(){const t=$('pnTxt').value,e=$('pnRes'),b=$('pnUse');if(!t.trim()){e.className='';e.textContent='AI の返事をそのまま貼り付けてください。抜けや重なりを点検します';b.disabled=true;return null}
  if(dlg==='pub'){const r=parsePub(t),n={title:'タイトル',desc:'説明文',tags:'タグ',cap:'短い投稿文',th:'サムネイルの文字'};b.disabled=!!r.er.length;e.className=r.er.length?'ng':'ok';e.textContent=r.er.length?'直す所があります\n'+r.er.join('\n'):Object.keys(r.o).map(k=>n[k]+' '+[...r.o[k]].length+'字').join('・')+(Object.keys(r.o).some(k=>k==='th'?P.pub.th.text:P.pub[k])?'\n今の内容と置き換わります（元に戻せます）':'')+(r.wa.length?'\n'+r.wa.join('\n'):'');return r}
  if(dlg==='music'){const r=parseMusic(t);b.disabled=!!r.er.length;e.className=r.er.length?'ng':'ok';e.textContent=r.er.length?'直す所があります\n'+r.er.join('\n'):[r.o.title?'「'+r.o.title+'」':'','スタイル '+[...r.o.style].length+'字',r.o.lyrics?'歌詞 '+[...r.o.lyrics].length+'字':''].filter(Boolean).join('・')+(P.music.style.trim()||P.brief.lyrics.trim()?'\n今の内容と置き換わります（元に戻せます）':'')+(r.wa.length?'\n'+r.wa.join('\n'):'');return r}
  if(dlg==='ref'){const r=parseRefs(t);b.disabled=!!r.er.length;e.className=r.er.length?'ng':'ok';e.textContent=r.er.length?'直す所があります\n'+r.er.join('\n'):r.L.length+'個を足します：'+r.L.map(x=>x.name).join('、')+(r.wa.length?'\n'+r.wa.join('\n'):'');return r}
  if(dlg==='dir'){const r=parseDir(t),pr=r.L.filter(q=>P.cuts[q.no-1]&&P.cuts[q.no-1].prompt).map(q=>q.no);b.disabled=!!r.er.length;e.className=r.er.length?'ng':'ok';e.textContent=(r.er.length?'直す所があります\n'+r.er.slice(0,8).join('\n'):r.L.length+'カット分の演出があります（カット '+r.L.map(q=>q.no).join('・')+'）'+(pr.length?'\nカット '+pr.join('・')+' は、手で書き換えたプロンプトと置き換わります（元に戻せます）':''))+(r.wa.length?'\n\n気になる所（このまま使えます）\n'+r.wa.slice(0,10).join('\n'):'');return r}
  const r=parseConte(t);b.disabled=!!r.er.length;e.className=r.er.length?'ng':'ok';e.textContent=r.er.length?'直す所があります\n'+r.er.slice(0,8).join('\n'):`${r.cuts.length}カット。抜けも重なりもありません`+(P.cuts.some(c=>c.file)?'\n小節・視点・文が変わるカットは、付けた動画が外れます（元に戻せます）':'')+(r.wa.length?'\n\n気になる所（このまま使えます）\n'+r.wa.slice(0,10).join('\n'):'');return r}
function lyGo(keep){const y=layout(),K=P.tel,s=P.song;closeDlg();const r=H.putLyrics({items:lyItems(),style:{size:K.size,color:K.color,stroke:K.stroke,x:50,y:K.y,font:K.font,bg:K.bg,fade:K.fade},song:s.kind==='file'?s:null,t0:y?y.t0:0,keep});if(!r){toast('入れられませんでした');return}if(setPhase('edit'))toast('歌詞 '+r.n+'行を入れました'+(r.cut?'。動画の外になる '+r.cut+'行は入れていません':''))}
function closeDlg(){const w=$('pnTel');if(w.classList.contains('open')){w.classList.remove('open');return true}const y=$('pnLay');if(y.classList.contains('open')){y.classList.remove('open');return true}const x=$('pnSrc');if(x.classList.contains('open')){x.classList.remove('open');msAll=null;$('pnSrcB').innerHTML='';return true}const d=$('pnDlg');if(!d.classList.contains('open'))return false;d.classList.remove('open');return true}
function zoom(k,at){if(!P.song)return;const w=clamp(view.w*k,1,P.song.dur),t=curT(),c=at!=null?at:t>=view.a&&t<=view.a+view.w?(t-view.a)/view.w:.5;view.a+=(view.w-w)*c;view.w=w;paint()}
function setPhase(p,quiet){
  if(!quiet&&H.busy()){toast('再生・書き出しを止めてから切り替えてください');return false}
  if(rec&&p!==phase){toast('記録を終えてから切り替えてください');return false}
  if(p==='edit'){halt();buf=null;if(phase!=='edit')keepPos()}phase=p;document.body.classList.toggle('planv',p!=='edit');
  document.querySelectorAll('#phases [data-ph]').forEach(b=>b.setAttribute('aria-current',b.dataset.ph===p));
  if(p==='edit'){$('plan').innerHTML='';delete $('plan').dataset.v;want=null;H.showEdit()}else render();if(!quiet)H.save();return true}
function bind(){
  const R=$('plan');for(const k of['load','loadedmetadata'])R.addEventListener(k,rePos,true);for(const k of['wheel','pointerdown','keydown'])R.addEventListener(k,()=>want=null,{capture:true,passive:true});$('phases').onclick=e=>{const b=e.target.closest('[data-ph]');if(b&&b.dataset.ph!==phase)setPhase(b.dataset.ph)};
  R.addEventListener('click',e=>{
    const b=e.target.closest('button,[data-seek]'),d=b&&b.dataset;
    if(b&&b.id==='pnUndo')undo();else if(b&&b.id==='pnRedo')redo();
    else if(d&&d.sub){if(rec){toast('記録を終えてから切り替えてください');return}halt();sub=d.sub;if(phase!=='plan')setPhase('plan');else{render();H.save()}}
    else if(d&&d.mk){if(rec){toast('記録を終えてから切り替えてください');return}halt();mk=d.mk;if(phase!=='make')setPhase('make');else{render();H.save()}}
    else if(d&&d.pb){pb=d.pb;render();H.save()}else if(d&&d.psvc){P.pub.svc=d.psvc;mark();render()}else if(d&&d.pcp){pubCopy(d.pcp,b)}else if(d&&d.thy){P.pub.th.y=+d.thy;mark();render()}else if(d&&d.tht){thGo(+d.tht)}else if(d&&d.pgo){pubGo(d.pgo)}
    else if(d&&d.radd){const x=addRef({kind:d.radd});if(x){mark();render();const n=R.querySelector('[data-r=name]');if(n)n.focus()}}else if(d&&d.rlore)addLore(d.rlore);else if(d&&d.ref){selR=d.ref;render()}
    else if(d&&d.con||d&&d.coff){const c=P.cuts[selC],L=cutRefs(c).map(x=>x.id);c.refs=d.con?[...L,d.con]:L.filter(x=>x!==d.coff);mark();render()}else if(d&&d.cimg)copyNext(refBy(d.cimg));
    else if(d&&d.ly){selL=+d.ly;const l=P.tel.lines[selL];if(l.s!=null)seek(l.s);lySel()}else if(d&&d.lyn){lyNudge(+d.lyn)}else if(d&&d.lya){lyShift(+d.lya)}else if(d&&d.lyy){P.tel.y=+d.lyy;mark();render()}
    else if(d&&d.part){P.srcOff=srcOn(d.part)?[...P.srcOff,d.part]:P.srcOff.filter(x=>x!==d.part);mark();render()}
    else if(d&&d.svc){P.music.svc=d.svc;mark();render()}else if(d&&d.fdel){P.music.form.splice(+d.fdel,1);mark();render()}else if(d&&d.fadd){if(P.music.form.length>=30){toast('構成は30個までです');return}P.music.form.push(d.fadd);mark();render()}
    else if(d&&d.ins)insTag(d.ins);else if(d&&d.cp){const v=fval(d.cp).trim();if(!v){toast('まだ空です');return}const f=SVC[P.music.svc].f.find(x=>x[0]===d.cp),ov=f[2]&&[...v].length>f[2];copy(v,ov?f[2].toLocaleString()+'字を超えています。コピーはしました':f[1]+'をコピーしました');b.classList.add('done');b.textContent='✓ コピー済み'}
    else if(d&&d.act)ACT[d.act](b);else if(d&&d.low){low=d.low;render()}else if(d&&d.tagnow)tagNow(d.tagnow);
    else if(d&&d.seek)seek(grid().bars[+d.seek][0]);
    else if(d&&d.cut){selC=+d.cut;const o=placed()[selC];if(!playing&&grid().bars[o.a])cur=grid().bars[o.a][0];render()}
    else if(d&&d.beat)setOff(P.song.off+ +d.beat*60/P.song.bpm);else if(d&&d.ms)setOff(d.ms==='here'?curT():P.song.off+ +d.ms);
    else if(d&&d.bpm)setBpm(d.bpm==='h'?P.song.bpm/2:d.bpm==='d'?P.song.bpm*2:d.bpm==='-'?P.song.bpm-.01:d.bpm==='+'?P.song.bpm+.01:+d.bpm);
    else if(d&&d.hd)headEdit(d.hd);else if(d&&d.all){const h=P.song.heads.map(x=>+(x+ +d.all).toFixed(3));if(h[0]<0||h[h.length-1]>P.song.dur){toast('これ以上ずらせません');return}timing(()=>P.song.heads=h)}else if(d&&d.use)useSet(d.use);
    else if(!b&&!e.target.closest('select')){const r=e.target.closest('[data-bar]');if(r&&!rec)seek(grid().bars[+r.dataset.bar][0])}});
  R.addEventListener('pointerdown',e=>{if(e.target.closest('#pnTap')){e.preventDefault();recTap(e);return}
    if(e.target.id==='pnWave'){drag={x:e.clientX,a:view.a,m:false};e.target.setPointerCapture(e.pointerId)}
    else if(e.target.id==='pnOver'&&!rec){const r=e.target.getBoundingClientRect(),t=(e.clientX-r.left)/r.width*P.song.dur;view.a=t-view.w*.3;seek(t)}});
  R.addEventListener('pointermove',e=>{if(!drag||e.target.id!=='pnWave')return;const d=e.clientX-drag.x;if(Math.abs(d)>5)drag.m=true;if(drag.m){view.a=drag.a-d/e.target.clientWidth*view.w;paint()}});
  R.addEventListener('pointerup',e=>{const d=drag;drag=null;if(d&&!d.m&&!rec&&e.target.id==='pnWave')seek(view.a+(e.clientX-e.target.getBoundingClientRect().left)/e.target.clientWidth*view.w)});R.addEventListener('pointercancel',()=>drag=null);
  /* ホイール：小節の帯は、縦に回すと横に動く（下＝右へ、上＝左へ）。波形も同じ。Ctrl を押しながらは拡大・縮小 */
  R.addEventListener('wheel',e=>{const sp=e.target.closest('#pnSpine'),wv=e.target.closest('#pnWave');userAt=Date.now();if(!sp&&!wv)return;
    const u=e.deltaMode===1?32:e.deltaMode===2?400:1,d=(Math.abs(e.deltaX)>Math.abs(e.deltaY)?e.deltaX:e.deltaY)*u;
    if(sp){if(e.ctrlKey||sp.scrollWidth<=sp.clientWidth)return;e.preventDefault();sp.scrollLeft+=d}
    else{e.preventDefault();if(e.ctrlKey)zoom(e.deltaY>0?1.2:1/1.2,(e.clientX-wv.getBoundingClientRect().left)/wv.clientWidth);else if(!playing){view.a+=d/wv.clientWidth*view.w;paint()}}},{passive:false});
  R.addEventListener('touchmove',()=>userAt=Date.now(),{passive:true});
  R.addEventListener('input',e=>{const d=e.target.dataset;H.setP(e.target);if(d.b){P.brief[d.b]=e.target.value;if(d.b==='lyrics')cntUpd('lyrics')}else if(d.m){P.music[d.m]=e.target.value;cntUpd(d.m)}else if('off'in d&&P.cuts[selC]&&P.cuts[selC].file){const f=P.cuts[selC].file,v=$('pnVid');f.off=+(+e.target.value).toFixed(3);$('pnOffV').textContent=$('pnOffV').textContent.replace(/^[\d.]+/,f.off.toFixed(1));if(v){v.pause();v.currentTime=f.off}}else if(d.r&&refBy(selR)){const x=refBy(selR);x[d.r]=e.target.value;if(d.r!=='prompt'&&!x.prompt)$('pnRP').value=refPromptOf(x);if(d.r==='name'){const t=R.querySelector('.rtile[aria-pressed=true] b');if(t)t.textContent=refName(x)}}else if(d.c&&P.cuts[selC])P.cuts[selC][d.c]=e.target.value;else if(d.p){P.pub[d.p]=e.target.value;pubCnt()}else if(d.pu){P.pub.urls[d.pu]=e.target.value.trim()}else if(d.h==='text'||d.h==='color'){P.pub.th[d.h]=e.target.value;thPaint()}else if(e.target.id==='pnThT'){thMove(+e.target.value);return}else return;H.save()});
  R.addEventListener('change',e=>{const x=e.target,d=x.dataset;if(d.b||d.p)mark();else if(d.pu){mark();render()}else if(d.h){P.pub.th[d.h]=d.h==='size'?+x.value:x.value;mark();thPaint()}else if(d.k2){if(x.checked)P.pub.done[d.k2]=true;else delete P.pub.done[d.k2];mark();render()}else if(d.m){mark();if(d.m==='voice')render()}else if(d.c){mark();const s=$('pnSpine')&&$('pnSpine').querySelector(`[data-cut="${selC}"] span`);if(s)s.innerHTML=tileTx(P.cuts[selC])}else if(d.t){const T=P.tel;T[d.t]=x.type==='checkbox'?x.checked:d.t==='size'||d.t==='fade'?+x.value:x.value;mark();lastL=null;paint()}else if(d.r||'off'in d)mark();else if('rk'in d){refBy(selR).kind=x.value;mark();render()}else if(d.tag)setTag(+d.tag,x.value);else if('via'in d){P.via=x.value;mark();render()}else if('cst'in d){P.cuts[selC].st=+x.value;mark();render()}
    else if(x.id==='pnRatio'){$('ratio').value=x.value;$('ratio').dispatchEvent(new Event('change'))}else if(x.id==='pnBpm')setBpm(+x.value);else if(x.id==='pnBeats')timing(()=>P.song.beats=+x.value);else if(x.id==='pnSplit')split=+x.value;
    else if(x.id==='pnLen'){const v=clamp(Math.round(+x.value)||30,4,1200);P.song.dur=v;gkey='';mark();render()}});
  $('pnFile').onchange=e=>{const f=e.target.files[0];e.target.value='';if(f)openSong(f)};
  $('pnVids').onchange=e=>{const L=[...e.target.files],one=e.target.dataset.one;e.target.value='';if(L.length)takeVids(L,one)};
  $('pnTelX').onclick=closeDlg;$('pnTelGo').onclick=()=>lyGo($('pnTelK').checked);$('pnTel').addEventListener('click',e=>{if(e.target.id==='pnTel')closeDlg()});
  $('pnLayX').onclick=closeDlg;$('pnLayGo').onclick=()=>doLay('all');$('pnLaySwap').onclick=()=>doLay('swap');$('pnLay').addEventListener('click',e=>{if(e.target.id==='pnLay')closeDlg()});
  $('pnImg').onchange=e=>{const f=e.target.files[0];e.target.value='';if(f&&phase==='pub')thFile(f);else if(f&&selR)setImg(selR,f)};
  const onRef=()=>phase==='make'&&mk==='ref';
  document.addEventListener('paste',e=>{if(!onRef()||document.querySelector('.pndlg.open,#projDlg.open,#relDlg.open'))return;const f=[...(e.clipboardData?e.clipboardData.files:[])].find(x=>x.type.startsWith('image/'));if(!f)return;e.preventDefault();if(!selR){toast('先に人物や場所を足してください');return}setImg(selR,f)});
  /* 画像を画面のどこに落としても、ブラウザがその画像を開いて編集が消えることがないように受け止める */
  R.addEventListener('dragover',e=>{if(e.dataTransfer&&[...e.dataTransfer.types].includes('Files'))e.preventDefault()});
  R.addEventListener('drop',e=>{if(!e.dataTransfer||!e.dataTransfer.files.length)return;e.preventDefault();if(phase==='make'&&mk==='gen'){const t=e.target.closest('[data-cut]'),c=P.cuts[t?+t.dataset.cut:selC];if(t)selC=+t.dataset.cut;takeVids(e.dataTransfer.files,c&&c.id);return}if(phase==='pub'&&pb==='thumb'){thFile(e.dataTransfer.files[0]);return}if(!onRef())return;const f=[...e.dataTransfer.files].find(x=>x.type.startsWith('image/')),t=e.target.closest('[data-ref]'),id=t?t.dataset.ref:selR;if(!f){toast('画像のファイルを落としてください');return}if(!id){toast('先に人物や場所を足してください');return}selR=id;setImg(id,f)});
  $('pnSrc').addEventListener('click',e=>{const b=e.target.closest('[data-work]');if(b)srcOne(b.dataset.work);else if(e.target.id==='pnSrc')closeDlg()});$('pnSrc').addEventListener('input',e=>{if(e.target.id==='pnSrcQ')srcList(e.target.value)});
  $('pnSrcBack').onclick=()=>{if(msPick){msPick='';$('pnSrcB').innerHTML='';srcList('')}else closeDlg()};$('pnSrcGo').onclick=srcTake;
  $('pnTxt').oninput=check;$('pnCancel').onclick=closeDlg;$('pnDlg').addEventListener('click',e=>{if(e.target.id==='pnDlg'&&!$('pnTxt').value.trim())closeDlg()});
  $('pnFix').onclick=fixAsk;$('pnUse').onclick=()=>{const r=check();if(!r||r.er.length)return;if(dlg==='dir'){for(const q of r.L){const c=P.cuts[q.no-1];if(q.view)c.view=q.view.slice(0,120);c.prompt='';c.dir=loadDir({cam:q.cam,mouth:q.mouth,still:q.still,beats:q.beats,t:c.text,sec:cutSec(c)})}selC=r.L[0].no-1;closeDlg();mark();render();showCut();const n=needDir().length;toast(r.L.length+'カットに演出を付けました'+(n?'。残り '+n+'カット':'。全部そろいました'));return}if(dlg==='pub'){const{th,...o}=r.o;Object.assign(P.pub,o);if(th)P.pub.th.text=th;closeDlg();mark();render();toast('投稿の文を入れました');return}if(dlg==='ref'){const f=r.L.map(addRef);selR=f[0].id;closeDlg();mark();render();toast(f.length+'個を足しました');return}if(dlg==='music'){const{lyrics,...o}=r.o;Object.assign(P.music,o);if(lyrics!=null)P.brief.lyrics=lyrics;closeDlg();mark();render();toast('歌詞とスタイルを入れました');return}{const old=new Map(placed().map(o=>[o.a+'|'+o.b+'|'+o.c.view+'|'+o.c.text,o.c]));P.cuts=r.cuts.map(c=>old.get(c.a+'|'+c.b+'|'+c.view+'|'+c.text)||newCut(c.b-c.a+1,c.text,{view:c.view.slice(0,120)}))}selC=0;closeDlg();mark();render();toast(r.cuts.length+'カットを並べました')};
  document.addEventListener('keydown',e=>{if(phase==='edit'||document.querySelector('.pndlg.open,#projDlg.open,#relDlg.open'))return;const typing=/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName),k=e.key.toLowerCase();
    if((e.ctrlKey||e.metaKey)&&!e.altKey){if(typing)return;if(k==='z'&&!e.shiftKey){e.preventDefault();undo()}else if(k==='y'||k==='z'){e.preventDefault();redo()}return}
    if(typing||e.altKey)return;
    if(rec&&rec.ly&&k==='x'){e.preventDefault();if(!e.repeat)lyOff()}
    else if(rec&&(k===' '||k==='t')){e.preventDefault();if(!e.repeat)recTap(e)}
    else if(k===' '&&P.song&&$('pnPlay')&&(e.target===document.body||e.target.id==='pnPlay')){e.preventDefault();if(!e.repeat)ACT.play()}
    else if(!rec&&!e.repeat&&$('pnNext')&&k==='n')ACT.nxt();
    else if(!rec&&!e.repeat&&$('pnWave')&&/^[1-7]$/.test(k))tagNow(TAGS[k-1][0])});
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&rec&&playing){halt();recUI()}})}
window.RWPlan={/* 書き出し直したら「最後まで見た」の印は外す（前の動画を見た印のまま公開しないように） */exported(){exd={h:H.editSig(),at:Date.now()};if(P.pub.done.watch){delete P.pub.done.watch;mark()}H.save()},init(h){H=h;bind()},relinked,load,data,has,setPhase,phase:()=>phase,
  back(){if($('pnSrc').classList.contains('open')&&msPick){$('pnSrcBack').click();return true}if(closeDlg())return true;if(rec){ACT.recx();return true}return false}};
})();
