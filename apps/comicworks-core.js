/* =====================================================================
   COMICWORKS：計算だけの部分（画面・保存には触らない）（2027-01-02）
   ・構図の一覧（SHOTS）：AIへの依頼文・コンテの目安の絵・画像生成の言葉の3つをつなぐ「共通の言葉」。key の意味は変えない（保存した作品が参照する）
   ・作品の形を整える（normWork）・脚本の読み取り・AIへの依頼文・AIの答えの読み取り・プロンプトの組み立て・コマ割りの計算
   仕様は docs/apps/claude_アプリ_COMICWORKS_仕様書.md
   ===================================================================== */
(function (root) {
  'use strict';
  const MAX = { script: 60000, paste: 300000, pages: 60, panels: 10, lines: 10, chars: 30, vars: 12, sfx: 4, text: 300, field: 1500, alts: 8 };

  /* ===================== 構図の一覧 =====================
     use：使いどころ（依頼文に入る）／tags：WAI 用／en：Grok・Nano Banana 用／weak：タグのAIでは出にくい／
     pos：目安の人物 [x, 頭の上の y, 頭の高さ, 向き]（コマの幅・高さに対する割合。1人目＝いちばん見せたい人。足りない分は並べる）
     bg：人物のいないコマ・special：専用の目安の絵 */
  const SHOTS = [
    { key: 'wide', g: '情景', ja: '全景', use: '場面の頭で、場所と人の位置を見せる', tags: 'wide shot, scenery', en: 'Wide establishing shot showing the whole place', h: 0.085, y: 0.36, alias: ['ロング', 'ロングショット', 'wide', 'wide shot', '引き', '引きの絵'] },
    { key: 'distant', g: '情景', ja: '遠くの人影', use: '孤独・静けさ・距離を見せる', tags: 'very wide shot, scenery', en: 'Very wide shot with the figures tiny in the frame', h: 0.045, y: 0.52, alias: ['遠方観察', 'very wide shot', '超ロング', '遠景'] },
    { key: 'empty', g: '情景', ja: '人のいない風景', use: '間を置く・時間や場所が変わる', tags: 'no humans, scenery', en: 'Scenery with no people', bg: true, special: 'empty', alias: ['風景', '背景のみ', '情景', '空', 'scenery'] },
    { key: 'object', g: '情景', ja: '物のアップ', use: '大事な小物・伏線を読者に気づかせる', tags: 'no humans, still life, close-up', en: 'Close-up of a single object with no people', bg: true, special: 'object', alias: ['小物', '物アップ', 'インサート', 'insert'] },
    { key: 'through', g: '情景', ja: '窓・物越し', use: 'のぞき見る感じ・よそよそしさ', tags: 'blurry foreground, window, wide shot', en: 'Seen through a window frame with blurred foreground objects', h: 0.13, y: 0.25, weak: true, alias: ['窓越し', '窓枠越し', '前景物越し', '物越し'] },
    { key: 'full', g: '人物', ja: '全身', use: '立ち姿・服・登場を見せる', tags: 'full body', en: 'Full-body shot', h: 0.118, y: 0.08, alias: ['フルショット', 'full body', 'full shot'] },
    { key: 'knee', g: '人物', ja: '膝から上', use: '身ぶりと表情の両方を見せる', tags: 'cowboy shot', en: 'Shot from the knees up', h: 0.18, y: 0.08, alias: ['腰から上', 'ミディアム', 'cowboy shot', 'medium shot', '膝上'] },
    { key: 'bust', g: '人物', ja: '胸から上', use: 'ふつうの会話。続けて使わない', tags: 'upper body', en: 'Shot from the chest up', h: 0.34, y: 0.1, alias: ['バストアップ', 'バストショット', 'upper body', 'bust shot', 'bust'] },
    { key: 'face', g: '人物', ja: '顔のアップ', use: '気持ちが動いた瞬間', tags: 'close-up, portrait', en: 'Close-up of the face', h: 0.68, y: 0.1, alias: ['アップ', '大アップ', 'クローズアップ', 'close-up', 'closeup', 'portrait', 'extreme close-up'] },
    { key: 'eyes', g: '人物', ja: '目のアップ', use: '驚き・決意・気づき。1話に数回まで', tags: 'eye focus, close-up', en: 'Extreme close-up of the eyes', special: 'eyes', h: 1.5, y: -0.25, alias: ['目元', '目', 'eye focus'] },
    { key: 'hands', g: '人物', ja: '手元', use: '顔を見せずに気持ちを伝える・動作を見せる', tags: 'hand focus, close-up', en: 'Close-up of the hands', special: 'hands', alias: ['手のアップ', '手', 'hand focus'] },
    { key: 'action', g: '人物', ja: '動きのコマ', use: '走る・ぶつかる・振り返る', tags: 'dynamic pose, motion lines', en: 'Dynamic action shot with a strong sense of motion', h: 0.15, y: 0.1, tilt: 14, alias: ['アクション', 'dynamic pose'] },
    { key: 'two', g: '会話', ja: '並びのふたり', use: '会話の基本。ふたりの関係を見せる', tags: 'upper body, side by side', en: 'Medium two-shot with the characters side by side', h: 0.25, y: 0.16, min: 2, alias: ['ツーショット', '正面ツーショット', 'two shot', '2ショット'] },
    { key: 'facing', g: '会話', ja: '向かい合い', use: '対話・対立。真横から', tags: 'from side, facing another', en: 'Side view of the characters facing each other', h: 0.2, y: 0.18, face: true, min: 2, alias: ['真横', '対面', 'facing another'] },
    { key: 'shoulder', g: '会話', ja: '肩越し', use: '相手の反応を見せる・距離を感じさせる', tags: 'facing another, from behind, blurry foreground', en: 'Over-the-shoulder shot past the nearer character', pos: [[0.36, 0.2, 0.28, 'f'], [0.86, 0.12, 0.62, 'b']], min: 2, weak: true, alias: ['肩ごし', '背中越し', 'オーバーショルダー', 'over shoulder', 'over the shoulder', 'ots', 'A肩越し', 'B肩越し', '肩首前景'] },
    { key: 'listener', g: '会話', ja: '聞き手', use: 'しゃべる人ではなく、聞いている人の顔を見せる', tags: 'upper body, listening', en: 'Shot of the listener reacting in silence', h: 0.32, y: 0.14, alias: ['聞き手前景', 'リアクション'] },
    { key: 'gap', g: '会話', ja: '間をあけたふたり', use: '気まずさ・言えないこと', tags: 'wide shot, negative space', en: 'Two-shot with a large empty space between the characters', pos: [[0.88, 0.3, 0.17, 'l'], [0.12, 0.3, 0.17, 'r']], min: 2, alias: ['人物間の余白', '余白'] },
    { key: 'backs', g: '会話', ja: '背中合わせ', use: 'すれ違い・信頼', tags: 'back-to-back, from side', en: 'The characters sitting back to back', pos: [[0.6, 0.15, 0.2, 'r'], [0.4, 0.15, 0.2, 'l']], min: 2, alias: ['back-to-back'] },
    { key: 'high', g: '角度', ja: '見下ろす', use: '弱さ・孤立・全体の配置', tags: 'from above', en: 'High-angle shot looking down', h: 0.2, y: 0.2, squash: 0.72, alias: ['俯瞰', 'ハイ', 'ハイアングル', '真上', 'from above', 'high angle'] },
    { key: 'low', g: '角度', ja: '見上げる', use: '強さ・威圧・あこがれ', tags: 'from below', en: 'Low-angle shot looking up', h: 0.15, y: 0.05, alias: ['あおり', 'アオリ', 'ロー', 'ローアングル', 'from below', 'low angle'] },
    { key: 'back', g: '角度', ja: '後ろ姿', use: '去る・背負う・顔を隠す', tags: 'from behind', en: 'Shot from behind', h: 0.2, y: 0.1, dir: 'b', alias: ['背後', '背中', 'from behind'] },
    { key: 'pov', g: '角度', ja: '本人の目線', use: '読者をその人の立場に置く', tags: 'pov, looking at viewer', en: 'First-person point-of-view shot', h: 0.3, y: 0.14, special: 'pov', alias: ['主観', 'POV', 'ポブ'] },
    { key: 'dutch', g: 'ここぞ', ja: '傾けた画面', use: '不安・異変。1話に1〜2回まで', tags: 'dutch angle', en: 'Tilted dutch-angle shot', h: 0.22, y: 0.12, tilt: -14, alias: ['ダッチ', 'ダッチアングル', '斜め', 'dutch angle'] },
    { key: 'shade', g: 'ここぞ', ja: 'シルエット', use: '余韻・正体を隠す。1話に1〜2回まで', tags: 'silhouette, backlighting', en: 'Backlit silhouettes of the characters', h: 0.17, y: 0.14, dark: true, alias: ['影', '影のみ', '逆光', 'silhouette'] },
  ];
  const SHOT_BY = new Map(SHOTS.map((s) => [s.key, s]));
  const norm = (s) => String(s == null ? '' : s).normalize('NFKC').toLowerCase().replace(/[\s　・_]+/g, '');
  const SHOT_FIND = new Map();
  SHOTS.forEach((s) => [s.key, s.ja].concat(s.alias).forEach((a) => { if (!SHOT_FIND.has(norm(a))) SHOT_FIND.set(norm(a), s.key); }));
  // 構図の言葉 → key。分からないときは ''（勝手に決めず、画面で選んでもらう）
  function shotKey(v) {
    const n = norm(v); if (!n) return '';
    if (SHOT_FIND.has(n)) return SHOT_FIND.get(n);
    const hits = new Set(); SHOTS.forEach((s) => { if (n.includes(norm(s.ja))) hits.add(s.key); });
    return hits.size === 1 ? [...hits][0] : '';
  }

  const SIZES = { large: '大', wide: '横長', medium: '中', small: '小' };
  const SIZE_FIND = { '大': 'large', '大ゴマ': 'large', large: 'large', '特大': 'large', '横長': 'wide', '横': 'wide', wide: 'wide', landscape: 'wide', '中': 'medium', '普通': 'medium', 'ふつう': 'medium', medium: 'medium', '縦長': 'medium', '小': 'small', '小ゴマ': 'small', small: 'small' };
  const LINE_TYPES = { normal: 'ふつう', shout: '叫び', think: '心の声', narration: 'ナレーション' };
  const LINE_FIND = { 'ふつう': 'normal', '普通': 'normal', 'セリフ': 'normal', normal: 'normal', speech: 'normal', '叫び': 'shout', shout: 'shout', '心の声': 'think', 'モノローグ': 'think', think: 'think', thought: 'think', 'ナレーション': 'narration', narration: 'narration' };
  const FXS = { none: 'なし', focus: '集中線', speed: 'スピード線' };
  const FX_FIND = { 'なし': 'none', none: 'none', '集中線': 'focus', focus: 'focus', 'スピード線': 'speed', '流線': 'speed', speed: 'speed' };
  const MODELS = { wai: 'WAI-Illustrious', grok: 'Grok Imagine', nano: 'Nano Banana' };
  const COUNTS = { '1girl': '女性', '1boy': '男性', '1other': 'そのほか' };
  const BGS = { green: ['緑', 'green', '#00b140'], blue: ['青', 'blue', '#0047bb'], magenta: ['ピンク', 'magenta', '#ff00ff'] };
  const DEF_QUALITY = 'masterpiece, best quality, amazing quality';
  const DEF_NEG = 'bad quality, worst quality, low quality, lowres, bad anatomy, bad hands, extra fingers, missing fingers, text, signature, watermark, speech bubble';
  // キャラの項目。ja＝人が読む設定、t＝WAI のタグ、en＝英文。別の姿は、違う項目だけを持つ（キーがない＝もとを引き継ぐ。'' ＝わざと空）
  const FIELDS = [
    { k: 'hair', ja: '髪' }, { k: 'look', ja: '顔・体つき' }, { k: 'wear', ja: '服' }, { k: 'talk', ja: '話し方' }, { k: 'memo', ja: '性格・メモ' },
    { k: 'tLook', ja: '見た目のタグ', en: true }, { k: 'tWear', ja: '服のタグ', en: true }, { k: 'en', ja: '英文の見た目', en: true },
  ];

  /* ===================== 形を整える ===================== */
  let seq = 0;
  const uid = (p) => p + Date.now().toString(36) + (seq++).toString(36) + Math.random().toString(36).slice(2, 7);
  const str = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\r\n?/g, '\n').slice(0, max) : '');
  const arr = (v) => (Array.isArray(v) ? v : []);
  const idOf = (v, p) => (typeof v === 'string' && /^[\w-]{1,60}$/.test(v) ? v : uid(p));
  const split = (s) => String(s || '').split(/[,，、\n]/).map((t) => t.trim()).filter(Boolean);
  const hasJa = (s) => /[ぁ-んァ-ヶ一-龥]/.test(String(s || ''));
  function normPic(p) {
    if (!p || typeof p.blobId !== 'string') return null;
    const o = { blobId: p.blobId, w: Math.max(1, +p.w || 1), h: Math.max(1, +p.h || 1), name: str(p.name, 120) };
    if (typeof p.src === 'string') { o.src = p.src; o.cut = p.cut && typeof p.cut === 'object' ? { key: ['auto', 'white', 'black', 'pick'].includes(p.cut.key) ? p.cut.key : 'auto', color: /^#[0-9a-f]{6}$/i.test(p.cut.color) ? p.cut.color : '#00b140', strength: Math.min(100, Math.max(0, +p.cut.strength || 0)), erode: Math.min(3, Math.max(0, +p.cut.erode || 0)), flood: p.cut.flood !== false } : null; }
    return o;
  }
  const pickFields = (f) => { const o = {}; FIELDS.forEach(({ k }) => { if (f && typeof f[k] === 'string') o[k] = str(f[k], MAX.field); }); return o; };
  function normChar(c) {
    c = c || {};
    const f = pickFields(c.f); FIELDS.forEach(({ k }) => { if (f[k] === undefined) f[k] = ''; });
    return {
      id: idOf(c.id, 'ch_'), name: str(c.name, 40).trim() || '名前なし', count: COUNTS[c.count] ? c.count : '1other', f,
      lock: Object.fromEntries(FIELDS.filter(({ k }) => c.lock && c.lock[k]).map(({ k }) => [k, true])),
      bg: BGS[c.bg] ? c.bg : 'green', ref: normPic(c.ref),
      vars: arr(c.vars).slice(0, MAX.vars).map((v) => ({ id: idOf(v.id, 'va_'), name: str(v.name, 40).trim() || '別の姿', f: pickFields(v.f) })),
    };
  }
  function normLine(l) { return { who: str(l && l.who, 40).trim(), type: LINE_TYPES[l && l.type] ? l.type : 'normal', text: str(l && l.text, MAX.text).trim() }; }
  function normPanel(k) {
    k = k || {};
    const parts = {}; if (k.parts && typeof k.parts === 'object') Object.keys(k.parts).slice(0, 12).forEach((id) => { const p = normPic(k.parts[id]); if (p) parts[id] = p; });
    return {
      id: idOf(k.id, 'k_'), size: SIZES[k.size] ? k.size : 'medium', shot: SHOT_BY.has(k.shot) ? k.shot : '', shotRaw: str(k.shotRaw, 60),
      chars: arr(k.chars).filter((c) => c && typeof c.id === 'string').slice(0, 6).map((c) => ({ id: c.id, v: typeof c.v === 'string' ? c.v : '', act: str(c.act, 600), en: str(c.en, 900) })),
      scene: str(k.scene, 600), lines: arr(k.lines).slice(0, MAX.lines).map(normLine), sfx: arr(k.sfx).slice(0, MAX.sfx).map((s) => str(s, 30).trim()).filter(Boolean),
      fx: FXS[k.fx] ? k.fx : 'none', tags: str(k.tags, MAX.field), en: str(k.en, MAX.field), enFor: str(k.enFor, 600),
      mode: k.mode === 'split' ? 'split' : 'one', img: normPic(k.img), parts, alts: arr(k.alts).map((a) => { const p = normPic(a); if (p) p.slot = str(a.slot, 60); return p; }).filter(Boolean).slice(0, MAX.alts),
      off: arr(k.off).slice(0, 80).map((t) => str(t, 300).toLowerCase()).filter(Boolean), // プロンプトから外したタグ・文
    };
  }
  const int = (v, a, b) => Math.min(b, Math.max(a, Math.round(+v) || 0));
  // 話の見せ方：場面ごとのページ数・ねらい・間。コンテは g（何回目）ごとに数ページずつ頼む
  function normPlan(p) {
    if (!p || !Array.isArray(p.scenes) || !p.scenes.length) return null;
    return { aim: str(p.aim, 600), left: str(p.left, 600), cut: arr(p.cut).slice(0, 30).map((t) => str(t, 300).trim()).filter(Boolean), sig: str(p.sig, 40),
      scenes: p.scenes.slice(0, 40).map((s) => { s = s || {}; return { name: str(s.name, 120).trim() || '場面', from: str(s.from, 200), weight: ['見せ場', 'ふつう', 'さっと'].includes(s.weight) ? s.weight : 'ふつう', pages: int(s.pages, 1, 20), aim: str(s.aim, 600), ma: str(s.ma, 800), end: str(s.end, 400), g: int(s.g, 1, 40) }; }) };
  }
  function normPage(p) {
    p = p || {};
    const o = { id: idOf(p.id, 'pg_'), panels: arr(p.panels).slice(0, MAX.panels).map(normPanel), built: null, fx: ['', 'g', 'tn'].includes(p.fx) ? p.fx : '', g: int(p.g, 0, 60) }; // g＝話の見せ方（plan）の何回目の分か。0＝どれでもない
    const b = p.built;
    if (b && Array.isArray(b.layers)) o.built = { layers: b.layers.slice(0, 120), map: b.map && typeof b.map === 'object' ? b.map : {}, hand: b.hand && typeof b.hand === 'object' ? b.hand : {}, gone: b.gone && typeof b.gone === 'object' ? b.gone : {}, sig: str(b.sig, 40) };
    return o;
  }
  function normWork(w) {
    w = w || {}; const o = w.opt || {};
    return {
      id: idOf(w.id, 'cw_'), name: str(w.name, 80).trim() || '無題', script: str(w.script, MAX.script), idea: str(w.idea, 4000),
      opt: {
        size: str(o.size, 20) || 'webL', color: o.color === 'color' ? 'color' : 'mono', pages: int(o.pages, 0, 40)/* 0＝おまかせ */, per: ['3〜4', '4〜5', '5〜6'].includes(o.per) ? o.per : '4〜5',
        model: MODELS[o.model] ? o.model : 'wai', brk: o.brk !== false, quality: typeof o.quality === 'string' ? str(o.quality, 600) : DEF_QUALITY, neg: typeof o.neg === 'string' ? str(o.neg, 1200) : DEF_NEG,
        style: str(o.style, 600), styleEn: str(o.styleEn, 600), vertical: o.vertical !== false,
      },
      out: Object.assign({ fmt: 'zip', img: 'jpeg', width: 0, nb: false, start: 1 }, w.out && typeof w.out === 'object' ? { fmt: ['zip', 'pdf', 'long'].includes(w.out.fmt) ? w.out.fmt : 'zip', img: w.out.img === 'png' ? 'png' : 'jpeg', width: [0, 1600, 1280, 1080, 800].includes(+w.out.width) ? +w.out.width : 0, nb: !!w.out.nb, start: Math.min(9999, Math.max(0, Math.round(+w.out.start || 0))) } : {}),
      plan: normPlan(w.plan), chars: arr(w.chars).slice(0, MAX.chars).map(normChar), pages: arr(w.pages).slice(0, MAX.pages).map(normPage),
      step: [0, 1, 2, 3].includes(w.step) ? w.step : 0, createdAt: +w.createdAt || Date.now(), updatedAt: +w.updatedAt || Date.now(),
    };
  }
  // その姿の設定（もと＋違う所だけ）
  function charView(c, vid) { const v = vid && c.vars.find((x) => x.id === vid); return Object.assign({}, c.f, v ? v.f : {}); }
  const allPanels = (w) => w.pages.flatMap((p, pi) => p.panels.map((k, ki) => ({ p, k, pi, ki })));
  const fileBase = (pi, ki) => `p${String(pi + 1).padStart(2, '0')}_k${String(ki + 1).padStart(2, '0')}`;
  // このコマで用意する絵：[{ key, label, file, pic }]（key：'' ＝1枚、'bg' ＝背景、ほかはキャラの id）
  function slots(w, k, pi, ki) {
    const f = fileBase(pi, ki);
    if (k.mode !== 'split' || !k.chars.length) return [{ key: '', label: 'コマの絵', file: f, pic: k.img }];
    return k.chars.map((c, i) => ({ key: c.id, label: (w.chars.find((x) => x.id === c.id) || { name: '？' }).name, file: `${f}_c${i + 1}`, pic: k.parts[c.id] || null }))
      .concat({ key: 'bg', label: '背景', file: f + '_bg', pic: k.parts.bg || null });
  }
  const panelReady = (w, k) => slots(w, k, 0, 0).every((s) => s.pic);

  /* ===================== 脚本を読む ===================== */
  // 「■ 場面」「名前「セリフ」」「（ト書き）」→ [{ type:'scene'|'line'|'act', … }]
  function readScript(text) {
    const out = [];
    String(text || '').replace(/\r\n?/g, '\n').split('\n').forEach((raw) => {
      const s = raw.trim(); if (!s) return;
      let m = s.match(/^(?:■|□|◆|○|#+)\s*(.+)$/); if (m) { out.push({ type: 'scene', text: m[1].trim() }); return; }
      m = s.match(/^([^「『（(]{0,20}?)[：:\s　]*([「『])([\s\S]+?)[」』]?$/);
      if (m && m[1].trim().length <= 20 && !/[。、]/.test(m[1])) { out.push({ type: 'line', who: m[1].trim(), text: m[3].trim(), think: m[2] === '『' }); return; }
      out.push({ type: 'act', text: s });
    });
    return out;
  }
  // AIを使わない下敷き：ト書き1つ・セリフ1つで1コマ、場面の頭は大ゴマの全景。演出は考えない
  function draftPages(w) {
    const items = readScript(w.script), ks = []; let cur = null, place = '';
    const find = (t) => w.chars.filter((c) => c.name && t.includes(c.name));
    const add = (o) => { cur = normPanel(o); ks.push(cur); return cur; };
    const join = (k, cs) => cs.forEach((c) => { if (!k.chars.some((x) => x.id === c.id) && k.chars.length < 3) k.chars.push({ id: c.id, v: '', act: '', en: '' }); });
    let fresh = false;
    items.forEach((it) => {
      if (it.type === 'scene') { place = it.text; add({ size: 'large', shot: 'wide', scene: it.text }); fresh = true; return; }
      if (it.type === 'act') { if (fresh) { cur.scene += '。' + it.text; fresh = false; } else add({ scene: it.text }); join(cur, find(it.text)); return; }
      const c = w.chars.find((x) => x.name === it.who);
      if (!cur || cur.lines.length || (fresh && cur.shot === 'wide')) { add({ scene: it.who ? `${it.who}が話す` : place }); }
      fresh = false;
      cur.lines.push(normLine({ who: it.who, type: it.think ? 'think' : /[！!]{1,}$/.test(it.text) ? 'shout' : it.who ? 'normal' : 'narration', text: it.text }));
      if (c) join(cur, [c]);
    });
    const one = ['bust', 'knee', 'face', 'listener'], two = ['two', 'facing', 'shoulder']; let a = 0, b = 0;
    ks.forEach((k) => { if (!k.shot) k.shot = !k.chars.length ? 'empty' : k.chars.length > 1 ? two[a++ % 3] : one[b++ % 4]; });
    if (!ks.length) return [];
    const top = +w.opt.per.slice(-1), pages = Math.min(MAX.pages, Math.max(Math.ceil(ks.length / top), Math.min(w.opt.pages, Math.ceil(ks.length / 2))));
    const out = []; for (let i = 0; i < pages; i++) { const s = Math.floor(ks.length * i / pages), e = Math.floor(ks.length * (i + 1) / pages); out.push(normPage({ panels: ks.slice(s, e) })); }
    return out.filter((p) => p.panels.length);
  }

  /* ===================== AIへの依頼文 ===================== */
  function charBlock(w) {
    if (!w.chars.length) return '（まだ決めていません。脚本から読み取って、characters に書いてください）';
    return w.chars.map((c) => {
      const row = (f, l) => FIELDS.filter((d) => !d.en && f[d.k]).map((d) => `${d.ja}：${f[d.k].replace(/\n+/g, ' ')}`).join('／') || l;
      return `- ${c.name}（${COUNTS[c.count]}）：${row(c.f, '設定なし')}` + c.vars.map((v) => `\n  - 姿「${v.name}」：${row(v.f, 'ふだんと同じ')}`).join('');
    }).join('\n');
  }
  const needEn = (w) => w.chars.flatMap((c) => [{ c, v: null, f: c.f }].concat(c.vars.map((v) => ({ c, v, f: v.f })))).filter((x) => (x.v ? ['tLook', 'tWear', 'en'].every((k) => !x.f[k]) : ['tLook', 'tWear', 'en'].some((k) => !x.f[k])));
  const CHAR_RULE = `characters の書き方：
- "count"：女性は "1girl"、男性は "1boy"、それ以外は "1other"
- "look_tags"：髪・目・体つき・いつも付けている物だけを、実在する Danbooru タグの英語で（例 "short hair, black hair, bangs"）。服・表情・人数は書かない
- "wear_tags"：服だけを Danbooru タグの英語で。色は服とセットで（例 "navy blazer, grey scarf"）
- "en"：見た目と服を、英語の名詞句1つで（例 "a slim teenage boy with short black hair, wearing a navy blazer and a grey scarf"）。名前は書かない
- 設定に書かれていない特徴を足さない。書かれていない服だけは、場面に合うものを1つ決めてよい`;
  const CHAR_JSON = `{"name":"キャラの名前","variant":"ふだん","count":"1girl","look_tags":"…","wear_tags":"…","en":"…"}`;
  const clampScript = (w) => w.script.trim() || '（まだ書いていません）';

  function askScript(w, note) {
    return `あなたは漫画の脚本家です。下の内容から、${w.opt.pages ? w.opt.pages + 'ページの' : ''}漫画の脚本を書いてください。${w.opt.pages ? '入りきらないときは、あらすじに縮めないでください。見せる場面を選び、選んだ場面をていねいに書いてください。' : '長さは、話に合わせて決めてください。'}

【内容】
${(note || '').trim() || '（なし）'}
${w.script.trim() ? `\n【もとになる文章】\n${w.script.trim()}\n` : ''}
【登場するキャラ】
${charBlock(w)}

【書き方】
- 場面が変わるところは、行の頭に「■」を付けて「■ 場所・時間・天気」と書く
- セリフは1行に1つ、「名前「セリフ」」の形で書く。心の声は「名前『心の声』」
- 動きや表情は、ふつうの文で1行に1つずつ書く（カメラの指示は書かない。次の工程で決める）
- セリフは1つ30字まで。説明のためのセリフを減らし、行動や間で見せる
- 1ページに入るのは、セリフと動きを合わせて6〜8行くらい
- キャラの話し方を守る。キャラの設定を勝手に変えない
- 前置きやあとがきを付けず、脚本の本文だけを書く`;
  }

  const CONTE_RULES = `【いちばん大事なこと】
あらすじをコマに並べないでください。1コマは「出来事のまとめ」ではなく「ある一瞬」です。読者が、その場に居合わせて時間が流れるのを感じるコンテにしてください。

【間の作り方】
- 大事な動きは、1コマで済ませずに分ける（手を伸ばす → 止まる → ふれる、のように、前・さなか・後を見せる）
- 大事なセリフの前か後に、セリフのないコマを置く（顔・手元・物・人のいない風景・聞いている人）
- 何か起きたら、次のコマで受けた人の反応を見せる。反応は言葉にせず、目線・手・姿勢・相手との距離で見せる
- 時間の速さに差をつける。見せ場はコマを使ってゆっくり、つなぎは1コマで飛ばす
- セリフのないコマを、全体の3〜4割入れる

【見せ方】
- 場面の頭のどこかで、場所と人の位置が分かるコマを入れる
- 1ページのコマ数はそろえない。会話や動きの続くページは多く、見せ場は1〜3コマ。いちばんの見せ場は、1ページに1コマだけでもよい
- 大ゴマ（大）は1ページに1つまで。その場面でいちばん見せたい所に使う
- 同じ構図を2コマ続けない。「胸から上」ばかりにしない
- 「ここぞ」の構図は、話の山だけに使う
- ページの最後のコマは、次をめくりたくなる所で切る。答えや驚きは、次のページの最初に置く

【セリフ】
- 筋をナレーションで説明しない。ナレーションは、時間や場所が飛ぶときだけ
- 脚本のセリフの言い回しは変えない。ただし、絵で伝わるセリフは省いてよい。小説の地の文は、絵か沈黙に置きかえる
- 1コマのセリフは2つまで。長いセリフは、コマを分ける

【悪い例と良い例】脚本が「ミオが傘を返す。ハルは去年なくした傘だと気づく。」のとき
悪い例（筋をなぞっただけ。1コマ）：
1. 並びのふたり「ミオが傘を返し、ハルは驚く」 ハル「これ、去年なくした傘だ！」
良い例（6コマ）：
1. 手元「差し出された青い傘。持つ手が雨でぬれている」 ミオ「これ」
2. 聞き手「傘を見て、動きが止まったハル。口が少し開く」 セリフなし
3. 物のアップ「傘の柄。かすれて読みにくい、子どもの字の名前」 セリフなし
4. 人のいない風景「軒先から落ちる雨だれ」 セリフなし
5. 間をあけたふたり「傘に手を伸ばせないハルと、前を向いたままのミオ」 セリフなし
6. 顔のアップ「目をふせて、少しだけ笑うハル」 ハル「……まだ、持ってたんだ」`;
  const PANEL_EN_RULE = `【画像生成用の英語】（あなたがタグと英文の両方を書く）
- chars の "act_tags"：その人の表情・目線・ポーズ・持ち物を、実在する Danbooru タグの英語で（例 "looking up, closed mouth, hands in pockets"）
- chars の "act_en"：同じ内容を、he / she / they で始まる英語の1文で
- "tags"：場所・時間・天気・光・置いてある物だけを Danbooru タグの英語で。人物のことは書かない
- "en"：場所・時間・天気・光を、英語の1〜2文で。人物のことは書かない
- 見た目・服・構図・画質の言葉は書かない（アプリが足します）。文字・吹き出しを絵に描かせる言葉も書かない`;
  const shotList = () => { const g = {}; SHOTS.forEach((s) => (g[s.g] = g[s.g] || []).push(`${s.ja}（${s.use}）`)); return Object.keys(g).map((k) => `〈${k}〉\n` + g[k].map((x) => '- ' + x).join('\n')).join('\n'); };

  const scriptSig = (w) => { let h = 5381; for (const c of w.script.trim()) h = (h * 33 ^ c.codePointAt(0)) >>> 0; return h.toString(36); };
  function estPages(w) { // 急がずに見せたときの、ページ数の目安 [少なめ, 多め]
    const r = readScript(w.script), n = r.length, talk = r.filter((x) => x.type === 'line').length, len = w.script.trim().length;
    const a = r.some((x) => x.type === 'scene') && talk >= n * 0.25 && len / Math.max(1, n) < 60 ? [n / 6, n / 4] : [len / 300, len / 180];
    return [Math.max(1, Math.ceil(a[0])), Math.max(2, Math.ceil(a[1]))];
  }
  const noteBlock = (note) => ((note || '').trim() ? `\n【とくに頼みたいこと】\n${note.trim()}\n` : '');

  /* コンテは2段で頼む。1：話の見せ方（どこに何ページ使うか）→ 2：数ページずつのコンテ。
     一度に全部を頼むと、AIは答えの長さに合わせて均等に縮め、あらすじになる */
  function askPlan(w, note) {
    const need = needEn(w), e = estPages(w);
    return `あなたは漫画の演出家です。下の脚本（小説のこともあります）を漫画にします。コマを割る前に、「どこをじっくり見せ、どこを飛ばすか」を決めてください。まだコマは割らないでください。

【長さ】${w.opt.pages ? `全部で${w.opt.pages}ページ。` : `ページ数はあなたが決めてください（${Math.min(40, e[0])}〜${Math.min(40, e[1])}ページくらいが目安。多くても40ページ）。`}1ページは平均${w.opt.per}コマです。

【脚本】
${clampScript(w)}

【キャラ】
${charBlock(w)}
${noteBlock(note)}
【決め方】
- 筋を全部入れようとしない。全部を同じ速さで追うと、あらすじになってしまう
- 読者の気持ちがいちばん動く所（見せ場）を1〜3か所選び、ページの半分近くを使う
- 見せ場でない所は、短くする・1コマで飛ばす・思い切って切る。切った所は "cut" に書く
- それでも入りきらないときは、縮めずに、切りのいい所で終える。残りは "left" に書く（次の回に回す）
- 場面ごとに、読者に何を感じさせたいかを1つ決める。筋の説明ではなく、気持ちを書く
- 場面ごとに、どこで時間を止めるか（間）を具体的に決める。例「返事をする前に、手元だけを見せて黙らせる」
- 短い場面は、前後とまとめて1ページ以上にする。1つの場面が6ページを超えるときは、途中で2つに分ける
- pages は整数。${w.opt.pages ? `足すと、ちょうど${w.opt.pages}になるようにする` : '足した数が、全体のページ数になる'}

【characters】
${need.length ? `次のキャラは、画像生成用の英語がまだないので書いてください：${need.map((x) => `${x.c.name}（${x.v ? x.v.name : 'ふだん'}）`).join('、')}。` : 'いまのキャラの分は要りません。'}上の【キャラ】にいない人が脚本に出るときも、ここに書いてください。要らないときは空の [] にしてください。
${CHAR_RULE}

【答えの形】次の JSON だけを、\`\`\`json で囲んで出してください。説明は要りません。
{
  "aim": "この漫画で、読者にいちばん感じてほしいこと（1文）",
  "scenes": [
    { "name": "場面の名前", "from": "脚本の、この場面が始まる所の文（そのまま20字くらい）", "weight": "見せ場・ふつう・さっと のどれか", "pages": 3, "aim": "この場面で読者に感じさせたいこと", "ma": "どこで、何を見せて時間を止めるか", "end": "最後のコマで、何を見せて次をめくらせるか" }
  ],
  "cut": [ "切った所と、その理由" ],
  "left": "入りきらずに次の回へ回した所（なければ空）",
  "characters": [ ${CHAR_JSON} ]
}`;
  }
  // 1回に頼む分を5ページまでにまとめる（場面の途中では分けない）
  function groupPlan(plan) { let g = 0, n = 99; plan.scenes.forEach((s) => { if (n + s.pages > 5) { g++; n = 0; } n += s.pages; s.g = g; }); return plan; }
  function planParts(w) { // [{ g, from, to, scenes, done }] ページは計画の上の番号
    const out = []; let at = 1; if (!w.plan) return out;
    w.plan.scenes.forEach((s) => { let o = out[out.length - 1]; if (!o || o.g !== s.g) { o = { g: s.g, from: at, to: at - 1, scenes: [], done: w.pages.some((p) => p.g === s.g) }; out.push(o); } o.scenes.push(s); o.to += s.pages; at += s.pages; });
    return out;
  }
  function readPlan(w, text) {
    const { j, fixed } = jsonOf(text), notes = []; if (fixed) notes.push('答えの小さな崩れを直して読みました');
    if (!arr(j.scenes).length) throw new Error(arr(j.pages).length ? 'これはコンテの答えのようです。先に、話の見せ方の答えを貼ってください' : '場面（scenes）が入っていません。見せ方の依頼文への答えか確かめてください');
    const plan = groupPlan(normPlan(Object.assign({}, j, { sig: scriptSig(w) }))), total = plan.scenes.reduce((a, s) => a + s.pages, 0);
    if (total > MAX.pages) throw new Error(`合わせて${total}ページあります。${MAX.pages}ページまでなので、AIに短くしてもらってください`);
    if (w.opt.pages && total !== w.opt.pages) notes.push(`合わせて${total}ページです（希望は${w.opt.pages}ページ）。次の画面で直せます`);
    if (!plan.scenes.some((s) => s.weight === '見せ場')) notes.push('見せ場が選ばれていません。平らな漫画になるかもしれません');
    if (plan.left) notes.push('次の回に回した所：' + plan.left);
    const chars = JSON.parse(JSON.stringify(w.chars)); notes.push(...mergeChars(chars, j.characters));
    return { plan, chars, notes, total };
  }
  function askConte(w, g, note) {
    const parts = planParts(w), at = parts.findIndex((p) => p.g === g), me = parts[at], n = me.to - me.from + 1, before = at > 0 ? w.pages.filter((p) => p.g === parts[at - 1].g).slice(-1)[0] : null, last = parts[parts.length - 1].to;
    return `あなたは漫画の演出家です。下の脚本を漫画にします。全部で${last}ページのうち、今回は${n > 1 ? `${me.from}〜${me.to}ページの${n}ページ分` : `${me.from}ページ目の1ページ`}だけ、コンテを切ってください。右から左へ読む日本の漫画で、1ページは平均${w.opt.per}コマです。

【話の見せ方】読者にいちばん感じてほしいこと：${w.plan.aim || '（なし）'}
${parts.map((p) => p.scenes.map((s) => `${p === me ? '★今回 ' : '（今回は書かない）'}${s.name}：${s.pages}ページ・${s.weight}`).join('\n')).join('\n')}

【今回の場面】
${me.scenes.map((s) => `■ ${s.name}（${s.pages}ページ・${s.weight}）\n- 始まる所：「${s.from}」\n- 感じさせたいこと：${s.aim}\n- 間：${s.ma}\n- 終わり方：${s.end}`).join('\n')}
${w.plan.cut.length ? `\n【切ると決めた所】入れないでください\n${w.plan.cut.map((t) => '- ' + t).join('\n')}\n` : ''}${before ? `\n【すぐ前のページ】ここから続けてください。同じ構図で始めないでください\n${before.panels.slice(-3).map((k) => `- ${k.shot ? SHOT_BY.get(k.shot).ja : '未定'}「${k.scene}」${k.lines.map((l) => `${l.who}「${l.text}」`).join(' ')}`).join('\n')}\n` : ''}
【脚本】（全体。今回の場面のほかは、話のつながりを知るためだけに読む）
${clampScript(w)}

【キャラ】
${charBlock(w)}
${noteBlock(note)}
${CONTE_RULES}

【使ってよい構図】"shot" には、ここにある名前（（）の前の言葉）をそのまま1つ書いてください。ほかの言葉は使わないでください。
${shotList()}

【答えの形】次の JSON だけを、\`\`\`json で囲んで出してください。説明は要りません。pages は、ちょうど${n}ページ分にしてください。長くなっても、縮めたり省いたりしないでください。
{
  "pages": [
    { "panels": [
      {
        "size": "大・横長・中・小 のどれか（大と横長は1段まるごと、中は1段に2つ、小は1段に3つまで）",
        "shot": "構図の名前",
        "chars": [ { "name": "映る人の名前", "look": "姿の名前（ふだん など）" } ],
        "scene": "その一瞬に見えているもの。表情・目線・手・姿勢・距離まで、日本語で1〜2文。あらすじは書かない",
        "lines": [ { "who": "話す人", "type": "ふつう・叫び・心の声・ナレーション のどれか", "text": "セリフ" } ],
        "sfx": [ "効果音" ],
        "fx": "なし・集中線・スピード線 のどれか"
      }
    ] }
  ]
}
chars は、いちばん見せたい人を先に書いてください。lines は読む順で、セリフのないコマは [] にしてください。人のいない構図では chars を [] にしてください。`;
  }
  // 「なぞっているだけ」になっていないかの目安。直しの依頼文に、そのまま使う
  function thin(pages, want) {
    const ks = pages.flatMap((p) => p.panels), out = [], n = ks.length, quiet = ks.filter((k) => !k.lines.length).length, tell = ks.filter((k) => k.lines.some((l) => l.type === 'narration')).length, same = ks.filter((k, i) => i && k.shot && k.shot === ks[i - 1].shot).length;
    if (want && pages.length < want) out.push(`${want}ページのはずが${pages.length}ページしかありません。縮めずに、${want}ページ使ってください`);
    if (n >= 5 && quiet / n < 0.25) out.push(`セリフのないコマが、${n}コマのうち${quiet}コマしかありません。大事なセリフや出来事の前後に、黙っているコマ（顔・手元・物・風景）を足してください`);
    if (tell > Math.max(1, pages.length / 2)) out.push(`ナレーションのコマが${tell}コマあります。筋を説明せず、絵と行動で見せてください`);
    if (same >= 2) out.push(`同じ構図が続く所が${same}か所あります。写し方を変えてください`);
    if (pages.length >= 3 && new Set(pages.map((p) => p.panels.map((k) => k.size).join())).size === 1) out.push('どのページも同じコマ割りです。見せ場はコマを減らして大きく、つなぎは小さくしてください');
    return out;
  }
  const askRetake = (list) => `いまの答えは、筋をなぞっているだけに見えます。次の所を直して、同じ JSON の形で、全ページを出し直してください。コマが増えてもかまいません。\n\n${list.map((t) => '- ' + t).join('\n')}\n\n1コマは「出来事のまとめ」ではなく「ある一瞬」です。説明は要りません。JSON だけを出してください。`;
  // 脚本にあって、コンテにないセリフ（記号と空白を除いて比べる）
  function lostLines(w, pages) {
    const flat = (s) => norm(s).replace(/[、。！？!?…「」『』ー\-.,]/g, ''), got = flat(pages.flatMap((p) => p.panels.flatMap((k) => k.lines.map((l) => l.text))).join(''));
    return readScript(w.script).filter((x) => x.type === 'line' && flat(x.text) && !got.includes(flat(x.text))).map((x) => x.text);
  }

  function askChars(w, note) {
    const need = needEn(w);
    return `漫画のキャラの設定を、画像生成AIに渡す英語に直してください。

【キャラ】
${charBlock(w)}
${(note || '').trim() ? `\n【とくに頼みたいこと】\n${note.trim()}\n` : ''}
【書いてほしいキャラと姿】
${(need.length ? need : w.chars.flatMap((c) => [{ c, v: null }].concat(c.vars.map((v) => ({ c, v }))))).map((x) => `- ${x.c.name}（${x.v ? x.v.name : 'ふだん'}）`).join('\n')}

${CHAR_RULE}

【答えの形】次の JSON だけを、\`\`\`json で囲んで出してください。
{ "characters": [ ${CHAR_JSON} ] }`;
  }
  // 絵の内容はあるのに英語がない（または、英語のあとで絵の内容を直した）コマ
  const lackEn = (k) => (!k.tags && !k.en && !k.chars.some((c) => c.act || c.en)) || (!!k.enFor && k.enFor !== k.scene);
  const EN_ONCE = 24; // 一度に頼むコマの数。多いと、答えが途中で切れる
  function askPanels(w) {
    const list = allPanels(w).filter((x) => lackEn(x.k)).slice(0, EN_ONCE), nm = (id) => (w.chars.find((c) => c.id === id) || {}).name || '？';
    return `漫画のコマの内容を、画像生成AIに渡す英語に直してください。

【コマ】
${list.map((x) => `- ${x.pi + 1}-${x.ki + 1}：構図「${x.k.shot ? SHOT_BY.get(x.k.shot).ja : '未定'}」／映る人「${x.k.chars.map((c) => nm(c.id)).join('、') || 'なし'}」／内容「${x.k.scene.replace(/\n/g, ' ')}」`).join('\n')}

${PANEL_EN_RULE}

【答えの形】次の JSON だけを、\`\`\`json で囲んで出してください。id は上の番号をそのまま使ってください。
{ "panels": [ { "id": "1-1", "chars": [ { "name": "…", "act_tags": "…", "act_en": "…" } ], "tags": "…", "en": "…" } ] }`;
  }

  /* ===================== AIの答えを読む ===================== */
  function jsonOf(text) { // 前後の文や ```json を除いて読む。小さな崩れは直す
    let s = String(text || '').slice(0, MAX.paste).trim();
    if (!s) throw new Error('答えが空です');
    const f = s.match(/```(?:json)?\s*([\s\S]*?)```/i); if (f) s = f[1].trim();
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0) throw new Error('{ … } の形が見つかりません。AIの答えを全部コピーしたか確かめてください');
    if (b <= a) throw new Error('答えが途中で切れているようです。AIに「続きを書いて」と頼むか、ページ数を減らしてください');
    s = s.slice(a, b + 1);
    try { return { j: JSON.parse(s), fixed: false }; } catch (_) { /* 直してもう一度 */ }
    try { return { j: JSON.parse(s.replace(/,\s*([\]}])/g, '$1').replace(/[“”]/g, '"').replace(/[\u0000-\u001f]+/g, ' ')), fixed: true }; }
    catch (e) { throw new Error('答えの形が崩れていて読めません（' + String(e.message).slice(0, 90) + '）。途中で切れていないか確かめてください'); }
  }
  const pick = (map, v, def, bad) => { if (v == null || v === '') return def; const k = map[String(v).trim()] || map[norm(v)]; if (!k && bad) bad(v); return k || def; };
  const tagStr = (v, max) => split(Array.isArray(v) ? v.join(',') : str(v, max || MAX.field)).map((t) => (/_/.test(t) && !/[\^(]_/.test(t) ? t.replace(/_/g, ' ') : t)).join(', ').slice(0, max || MAX.field);

  // characters を、空いている欄だけに入れる（固定した項目・書いてある項目は変えない）。chars を書き換えて、知らせの配列を返す
  function mergeChars(chars, list) {
    const notes = [];
    arr(list).slice(0, 60).forEach((x) => {
      const name = str(x && x.name, 40).trim(); if (!name) return;
      let c = chars.find((y) => norm(y.name) === norm(name));
      if (!c) { if (chars.length >= MAX.chars) return; c = normChar({ name, count: x.count }); chars.push(c); notes.push(`キャラ「${name}」を足しました`); }
      const vn = norm(x.variant), v = vn && vn !== norm('ふだん') ? c.vars.find((y) => norm(y.name) === vn) : null;
      if (vn && vn !== norm('ふだん') && !v) { notes.push(`「${name}」に姿「${str(x.variant, 40)}」がないので、入れませんでした`); return; }
      if (!v && COUNTS[x.count] && c.count === '1other') c.count = x.count;
      const f = v ? v.f : c.f; let kept = 0;
      [['tLook', tagStr(x.look_tags)], ['tWear', tagStr(x.wear_tags)], ['en', str(x.en, MAX.field).trim()]].forEach(([k, val]) => {
        if (!val || f[k] === val) return;
        if (v && val === c.f[k]) return; // もとと同じなら、別の姿には持たせない
        if (c.lock[k] || f[k]) { kept++; return; }
        f[k] = val;
      });
      if (kept) notes.push(`「${name}」の書いてある項目・固定した項目 ${kept} 件は、そのままにしました`);
    });
    return notes;
  }
  function readCharsOf(chars, list) { // 名前と姿 → { id, v }
    return (x, warn) => {
      const name = str(typeof x === 'string' ? x : x && x.name, 40).trim(); if (!name) return null;
      const c = chars.find((y) => norm(y.name) === norm(name)); if (!c) { warn(`キャラ「${name}」がいないので外しました`); return null; }
      const vn = norm(x && x.look), v = vn && vn !== norm('ふだん') ? c.vars.find((y) => norm(y.name) === vn) : null;
      if (vn && vn !== norm('ふだん') && !v) warn(`「${name}」に姿「${str(x.look, 40)}」がないので、ふだんの姿にしました`);
      return { id: c.id, v: v ? v.id : '', act: tagStr(x && x.act_tags, 600), en: str(x && x.act_en, 900).trim() };
    };
  }
  // コンテの答え → { pages, chars, notes }。作品は書き換えない
  function readConte(w, text, g) {
    const { j, fixed } = jsonOf(text), notes = [], seen = new Set();
    const note = (t) => { if (!seen.has(t)) { seen.add(t); notes.push(t); } };
    if (fixed) note('答えの小さな崩れを直して読みました');
    const src = Array.isArray(j) ? [{ panels: j }] : arr(j.pages).length ? j.pages : arr(j.panels).length ? [{ panels: j.panels }] : [];
    if (!src.length) throw new Error(arr(j.scenes).length ? 'これは「話の見せ方」の答えです。コンテの依頼文への答えを貼ってください' : 'ページ（pages）が入っていません。コンテの依頼文への答えか確かめてください');
    const chars = JSON.parse(JSON.stringify(w.chars)); mergeChars(chars, j.characters).forEach(note);
    // characters に書き忘れた人も、コマに出ていれば名前だけで足す
    src.forEach((p) => arr(p && p.panels).forEach((k) => arr(k && k.chars).forEach((x) => { const n = str(typeof x === 'string' ? x : x && x.name, 40).trim(); if (n && chars.length < MAX.chars && !chars.some((c) => norm(c.name) === norm(n))) { chars.push(normChar({ name: n })); note(`キャラ「${n}」を足しました（見た目はまだ空です）`); } })));
    const readCh = readCharsOf(chars), pages = [];
    src.slice(0, MAX.pages).forEach((p, pi) => {
      const ks = arr(p && p.panels);
      if (ks.length > MAX.panels) note(`${pi + 1}ページのコマが多すぎるので、次のページに分けました`);
      for (let s = 0; s < ks.length; s += MAX.panels) {
        pages.push(normPage({ panels: ks.slice(s, s + MAX.panels).map((k, i) => {
          k = k || {}; const at = `${pi + 1}ページ ${s + i + 1}コマ目`, shot = shotKey(k.shot);
          if (!shot) note(`${at}：構図「${str(k.shot, 30) || '空'}」が一覧にないので、選んでください`);
          const ch = []; arr(k.chars).forEach((x) => { const c = readCh(x, (t) => note(`${at}：${t}`)); if (c && !ch.some((y) => y.id === c.id)) ch.push(c); });
          const ln = arr(k.lines).map((l) => (typeof l === 'string' ? { text: l } : l || {}));
          if (ln.length > MAX.lines) note(`${at}：セリフが多すぎるので、${MAX.lines} 個までにしました`);
          return { size: pick(SIZE_FIND, k.size, 'medium', (v) => note(`${at}：大きさ「${str(v, 20)}」が分からないので「中」にしました`)), shot, shotRaw: shot ? '' : str(k.shot, 60), chars: ch, scene: str(k.scene, 600).trim(),
            lines: ln.map((l) => ({ who: str(l.who, 40), type: pick(LINE_FIND, l.type, l.who ? 'normal' : 'narration'), text: str(l.text, MAX.text).trim().replace(/^[「『]([\s\S]*)[」』]$/, '$1') })).filter((l) => l.text),
            sfx: (Array.isArray(k.sfx) ? k.sfx : split(k.sfx)).filter((x) => x && !/^なし$/.test(String(x))), fx: pick(FX_FIND, k.fx, 'none'), tags: tagStr(k.tags), en: str(k.en, MAX.field).trim(), enFor: str(k.scene, 600).trim() };
        }) }));
      }
    });
    if (src.length > MAX.pages) note(`${MAX.pages} ページを超えた分は読みませんでした`);
    const out = pages.filter((p) => p.panels.length).slice(0, MAX.pages);
    if (!out.length) throw new Error('コマが1つも入っていません');
    if (g) out.forEach((p) => { p.g = g; });
    return { pages: out, chars, notes };
  }
  function readChars(w, text) {
    const { j } = jsonOf(text), list = arr(j.characters); if (!list.length) throw new Error('characters が入っていません。キャラの依頼文への答えか確かめてください');
    const chars = JSON.parse(JSON.stringify(w.chars)), notes = mergeChars(chars, list); return { chars, notes };
  }
  function readPanels(w, text) { // コマの英語だけの答え → { pages, notes, n }
    const { j } = jsonOf(text), list = arr(j.panels); if (!list.length) throw new Error('panels が入っていません。コマの英語の依頼文への答えか確かめてください');
    const pages = JSON.parse(JSON.stringify(w.pages)), notes = []; let n = 0; const readCh = readCharsOf(w.chars);
    list.forEach((x) => {
      const m = str(x && x.id, 20).match(/(\d+)\D+(\d+)/), k = m && pages[+m[1] - 1] && pages[+m[1] - 1].panels[+m[2] - 1];
      if (!k) { notes.push(`「${str(x && x.id, 20) || '番号なし'}」のコマが見つかりません`); return; }
      if (!lackEn(k)) return; // 英語がそろっているコマは変えない
      k.tags = tagStr(x.tags); k.en = str(x.en, MAX.field).trim(); k.enFor = k.scene; n++;
      arr(x.chars).forEach((c) => { const r = readCh(c, () => {}), t = r && k.chars.find((y) => y.id === r.id); if (t) { t.act = r.act; t.en = r.en; } });
    });
    return { pages, notes, n };
  }

  /* ===================== 画像生成のプロンプト =====================
     返り値：{ parts:[{ t, kind }], text, neg, warns, ratio, size }。kind：fix＝キャラ設定／shot＝構図／here＝このコマだけ／all＝全コマ共通 */
  const RATIOS = { wai: [[1024, 1024], [896, 1152], [832, 1216], [768, 1344], [1152, 896], [1216, 832], [1344, 768]], nano: [[1, 1], [3, 2], [2, 3], [3, 4], [4, 3], [4, 5], [5, 4], [9, 16], [16, 9], [21, 9]], grok: [[1, 1], [3, 2], [2, 3], [4, 3], [3, 4], [16, 9], [9, 16]] };
  function near(r, list) { let b = list[0], d = 1e9; list.forEach((x) => { const q = Math.abs(Math.log(x[0] / x[1] / r)); if (q < d) { d = q; b = x; } }); return b; }
  const esc2 = (t) => (/^\(.+:\s*[\d.]+\)$/.test(t) ? t : t.replace(/(^|[^\\])([()])/g, '$1\\$2'));
  const dot = (s) => { s = s.trim(); return !s ? '' : /[.!?]$/.test(s) ? s : s + '.'; };
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const STYLE_EN = { mono: 'Black-and-white manga illustration with clean ink lines and screentone shading', color: 'Anime-style illustration with clean lines and soft cel shading' };
  const SINGLE = { two: 'upper body', facing: 'upper body, from side', shoulder: 'upper body', gap: 'upper body, from side', backs: 'full body, sitting, from side', wide: 'full body', distant: 'full body', through: 'upper body', shade: 'full body' };
  function prompt(w, k, slot, ratio) {
    const o = w.opt, warns = [], s = SHOT_BY.get(k.shot), cs = k.chars.map((c) => ({ c, d: w.chars.find((x) => x.id === c.id) })).filter((x) => x.d);
    const off = new Set(k.off), isBg = slot === 'bg', one = slot && !isBg ? cs.filter((x) => x.c.id === slot) : null, show = isBg || (s && s.bg) ? [] : one || cs;
    const wai = o.model === 'wai', mono = o.color === 'mono' && !one; // 人物だけの絵はカラーで描いてもらい、アプリで白黒にする（単色の背景が出なくなるため）
    if (!s) warns.push('構図が決まっていません（2 コンテで選びます）');
    if (lackEn(k)) warns.push(k.enFor ? '絵の内容を直したので、英語が古いかもしれません' : 'このコマの英語がまだありません。［足りない英語をAIに頼む］で足せます');
    if (wai && s && s.weak && !slot) warns.push(`「${s.ja}」は、WAI ではうまく出ないことがあります。うまくいかないときは構図を変えるか、［ひとりずつ描く］を試してください`);
    show.forEach((x) => { const f = charView(x.d, x.c.v); if (wai ? !f.tLook : !f.en) warns.push(`「${x.d.name}」の${wai ? '見た目のタグ' : '英文の見た目'}が空です（キャラの画面で足します）`); });
    const size = one ? (wai ? [832, 1216] : [2, 3]) : near(ratio || 1, RATIOS[o.model]), parts = [];
    if (wai) {
      const seen = new Set(), put = (src, kind) => split(src).forEach((t) => { const q = t.toLowerCase(); if (seen.has(q)) return; seen.add(q); parts.push({ t: esc2(t), kind, key: q, off: kind !== 'fix' && off.has(q) }); });
      put(o.quality, 'all');
      if (show.length) {
        const n = {}; show.forEach((x) => { n[x.d.count] = (n[x.d.count] || 0) + 1; });
        put(['1girl', '1boy', '1other'].filter((c) => n[c]).map((c) => (n[c] === 1 ? c : n[c] + c.slice(1) + 's')).join(','), 'fix');
        if (show.length === 1) put('solo', 'fix');
      } else put('no humans', 'shot');
      const shot = one ? SINGLE[k.shot] || (s ? s.tags : '') : isBg ? 'scenery' : s ? s.tags : '';
      const tail = () => { put(shot, 'shot'); if (one) put(`simple background, ${BGS[one[0].d.bg][1]} background`, 'shot'); else put(k.tags, 'here'); if (mono) put('monochrome, greyscale', 'all'); put(o.style, 'all'); };
      const who = (x) => { const f = charView(x.d, x.c.v); put(f.tLook, 'fix'); put(f.tWear, 'fix'); put(x.c.act, 'here'); };
      if (show.length > 1 && o.brk) { tail(); show.forEach((x) => { parts.push({ t: 'BREAK', kind: 'brk' }); seen.clear(); put(x.d.count, 'fix'); who(x); }); }
      else { show.forEach(who); tail(); }
      const text = parts.filter((p) => !p.off).map((p) => p.t).join(', ').replace(/,? BREAK,? ?/g, ' BREAK ');
      if (hasJa(text)) warns.push('日本語が混ざっています。タグは英語だけにしてください');
      const neg = new Set(split(o.neg)); if (one) neg.add('multiple views'); if (show.length === 1) neg.add(show[0].d.count === '1girl' ? 'multiple girls' : show[0].d.count === '1boy' ? 'multiple boys' : 'multiple others');
      return { parts, text, neg: [...neg].join(', '), warns, size: `${size[0]}×${size[1]}` };
    }
    const put = (t, kind) => { t = dot(t); if (t) { const q = t.toLowerCase().slice(0, 300); parts.push({ t, kind, key: q, off: kind !== 'fix' && off.has(q) }); } };
    put(o.model === 'nano' ? `Create ${mono ? 'a' : 'an'} ${STYLE_EN[mono ? 'mono' : 'color'].replace(/^./, (c) => c.toLowerCase())}` : STYLE_EN[mono ? 'mono' : 'color'], 'all');
    if (isBg) put('Background art only, with no people', 'shot'); else if (s) put(one ? `A single character, ${{ bust: 'from the chest up', face: 'close-up of the face', knee: 'from the knees up' }[k.shot] || 'framed to match this shot: ' + s.en.charAt(0).toLowerCase() + s.en.slice(1)}` : s.en, 'shot');
    show.forEach((x, i) => { const f = charView(x.d, x.c.v); put(show.length > 1 ? `Character ${i + 1}: ${f.en}` : f.en && cap(f.en), 'fix'); put(x.c.en, 'here'); });
    if (one) put(`Plain solid ${BGS[one[0].d.bg][1]} background with no shadow, and the whole visible figure inside the frame`, 'shot'); else put(k.en, 'here');
    put(o.styleEn, 'all'); put('No text and no speech bubbles in the image', 'all');
    if (o.model === 'nano') put(`${size[0] === size[1] ? 'Square' : size[0] < size[1] ? 'Vertical' : 'Horizontal'} ${size.join(':')} composition`, 'all');
    const text = parts.filter((p) => !p.off).map((p) => p.t).join(' '); if (hasJa(text)) warns.push('日本語が混ざっています。英文だけにしてください');
    if (show.some((x) => x.d.ref)) warns.push('基準の絵があります。AIに一緒に渡すと、見た目がそろいやすくなります');
    return { parts, text, neg: '', warns, size: size.join(':') };
  }

  /* ===================== コマ割り・目安の人物 ===================== */
  function rows(panels) { // 大・横長は1段まるごと。中は1段に2つ、小だけなら3つまで
    const out = [];
    panels.forEach((k, i) => {
      if (k.size === 'large' || k.size === 'wide') { out.push({ idx: [i], h: k.size === 'large' ? 1.7 : 1, open: false }); return; }
      const last = out[out.length - 1], cap = last && k.size === 'small' && last.idx.every((j) => panels[j].size === 'small') ? 3 : 2;
      if (last && last.open && last.idx.length < cap) { last.idx.push(i); last.h = Math.max(last.h, k.size === 'small' ? 0.9 : 1.15); }
      else out.push({ idx: [i], h: k.size === 'small' ? 0.9 : 1.15, open: true });
    });
    return out;
  }
  function layout(panels, W, H, m, g) { // コマごとの四角 [[x,y]×4]。段の中は右から読む
    const rs = rows(panels), out = new Array(panels.length); if (!rs.length) return [];
    const x1 = W - m, usable = H - m * 2 - g * (rs.length - 1), total = rs.reduce((a, r) => a + r.h, 0); let y = m;
    rs.forEach((r) => {
      const rh = usable * r.h / total, ws = r.idx.map((j) => (panels[j].size === 'small' ? 0.8 : 1)), sum = ws.reduce((a, b) => a + b, 0), avail = x1 - m - g * (r.idx.length - 1); let xr = x1;
      r.idx.forEach((j, n) => { const cw = avail * ws[n] / sum; out[j] = [[xr - cw, y], [xr, y], [xr, y + rh], [xr - cw, y + rh]]; xr -= cw + g; });
      y += rh + g;
    });
    return out;
  }
  // 構図の目安：人物の位置 [{ x, y, h, d, tilt }]（コマの割合。1人目を右に）
  function figures(shot, n) {
    const s = SHOT_BY.get(shot) || SHOT_BY.get('bust'); if (s.bg || !n) return [];
    const out = []; for (let i = 0; i < n; i++) {
      if (s.pos && s.pos[i]) { const p = s.pos[i]; out.push({ x: p[0], y: p[1], h: p[2], d: p[3], tilt: 0 }); continue; }
      const wdt = s.h > 0.3 ? 0.5 : 0.64, x = n === 1 ? 0.5 : 0.5 + wdt / 2 - wdt * i / (n - 1);
      out.push({ x, y: s.y, h: s.h, d: s.face ? (i % 2 ? 'r' : 'l') : s.dir || 'f', tilt: s.tilt || 0 });
    }
    return out;
  }
  // 吹き出しの改行：言葉の切れ目で、per 字くらいに分ける（記号・小さい字は行の頭に置かない。最後に1〜2字だけ余らせない）
  const SEG = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('ja', { granularity: 'word' }) : null;
  const brk = (text, per) => {
    const out = [], HEAD = /^[、。！？!?…‥」』）)ー～〜っゃゅょァィゥェォッャュョ々]/, STOP = /[、。！？!?]$/, JOIN = /^(は|が|を|に|へ|と|で|も|の|や|か|な|ね|よ|ぞ|さ|わ|て|た|だ|です|ます|ない|から|まで|より|って|じゃ|でしょ|れ|る)$/, len = (s) => [...s].length;
    String(text).replace(/[ 　]+/g, '').split('\n').forEach((seg) => {
      if (len(seg) <= per + 2 && !/[、。！？!?][^、。！？!?…」』]/.test(seg)) { if (seg) out.push(seg); return; }
      const words = []; (SEG ? [...SEG.segment(seg)].map((x) => x.segment) : [...seg]).forEach((t) => { const l = words.length - 1; if (l >= 0 && (HEAD.test(t) || /^…+$/.test(words[l]) || (SEG && JOIN.test(t) && !STOP.test(words[l]) && len(words[l]) + len(t) <= per + 2))) words[l] += t; else words.push(t); });
      const rows = []; let cur = '';
      words.forEach((t) => { if (cur && (len(cur) + len(t) > per + (STOP.test(t) ? 1 : 0) || (STOP.test(cur) && len(cur) >= per * 0.5))) { rows.push(cur); cur = ''; } cur += t; while (len(cur) > per + 3) { const c = [...cur]; let n = per; while (n < c.length && HEAD.test(c[n])) n++; if (n >= c.length) break; rows.push(c.slice(0, n).join('')); cur = c.slice(n).join(''); } });
      if (cur) { const l = rows.length - 1; if (l >= 0 && len(cur) <= 2 && len(rows[l]) + len(cur) <= per + 3) rows[l] += cur; else rows.push(cur); } out.push(...rows);
    });
    return out.slice(0, 14).join('\n');
  };
  const hash = (s) => { let a = 5381, b = 52711; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = (a * 33 ^ c) >>> 0; b = (b * 31 + c) >>> 0; } return a.toString(36) + b.toString(36); };
  // ページを組み直す必要があるかの印（コンテと絵から作る）
  const pageSig = (w, p) => hash(JSON.stringify([w.opt.size, w.opt.color, w.opt.vertical, p.panels.map((k) => [k.id, k.size, k.shot, k.chars.map((c) => c.id), k.lines, k.sfx, k.fx, k.mode, k.img && k.img.blobId, Object.keys(k.parts).map((x) => [x, k.parts[x].blobId])])]));
  function parseName(name) { // 絵のファイル名 → { pi, ki, part:''|'c1'…|'bg' }
    const s = String(name || '').replace(/\.[a-z0-9]+$/i, ''), m = s.match(/p\s*0*(\d{1,3})\D{0,3}?k\s*0*(\d{1,3})(?:[_\- ]*(bg|c\d))?/i) || s.match(/^0*(\d{1,3})[-_ ]0*(\d{1,3})(?:\D|$)/);
    return m ? { pi: +m[1] - 1, ki: +m[2] - 1, part: (m[3] || '').toLowerCase() } : null;
  }

  const SAMPLE = { name: '雨やどり（見本）', opt: { pages: 2, size: 'web' }, script: `■ 商店街・夕方・雨
シャッターの下りた店先。ハルが雨やどりをしている。
ハル「……やまないな」
駆けこんでくるミオ。髪がぬれている。
ミオ「となり、いい？」
ハル、少しだけ横にずれる。

■ 同じ場所・少しあと
ミオが一本の傘を差し出す。
ミオ「これ、きみのでしょ」
ハル「！」
傘の柄に、薄くなった名前の字。
ハル『去年なくした、青い傘』`,
  chars: [
    { id: 'ch_haru', name: 'ハル', count: '1boy', bg: 'green', lock: { hair: true, tLook: true }, f: { hair: '短い黒髪、前髪は目の上', look: '切れ長の目、やせ型', wear: '紺のブレザー、灰色のマフラー', talk: '一人称「おれ」。言葉は短い', memo: '人見知り', tLook: 'short hair, black hair, bangs, narrow eyes, slender', tWear: 'navy blazer, grey scarf', en: 'a slim teenage boy with short black hair and bangs just above his narrow eyes, wearing a navy blazer and a grey scarf' }, vars: [{ id: 'va_natsu', name: '去年の夏', f: { wear: '白い半袖シャツ、マフラーなし', tWear: 'white shirt, short sleeves', en: 'a slim teenage boy with short black hair and bangs just above his narrow eyes, wearing a white short-sleeved shirt' } }] },
    { id: 'ch_mio', name: 'ミオ', count: '1girl', bg: 'green', f: { hair: '肩までの明るい髪、右に赤い髪留め', look: '丸い目、小柄', wear: 'ベージュのカーディガン', talk: '一人称「わたし」。語尾がやわらかい', memo: 'まっすぐ', tLook: 'medium hair, light brown hair, red hairclip, round eyes', tWear: 'beige cardigan, white shirt', en: 'a petite teenage girl with shoulder-length light brown hair, a red hairclip on the right side and round eyes, wearing a beige cardigan' }, vars: [] },
  ],
  pages: [
    { panels: [
      { size: 'large', shot: 'wide', scene: '雨の商店街。店先にハルがひとり', chars: [['ch_haru', 'standing, hands in pockets', 'He stands alone under a shop awning with his hands in his pockets.']], sfx: ['ザアアア'], tags: 'rain, shopping street, evening, closed shutter, awning', en: 'A rainy shopping street at dusk with closed shutters and wet pavement.' },
      { size: 'medium', shot: 'bust', scene: '空を見上げるハル', chars: [['ch_haru', 'looking up, closed mouth', 'He looks up at the rain with a tired face.']], lines: [['ハル', 'normal', '……やまないな']], tags: 'rain, awning, evening', en: 'Rain falls just beyond the edge of the awning.' },
      { size: 'medium', shot: 'action', scene: '駆けこんでくるミオ', chars: [['ch_mio', 'running, wet hair, water splash', 'She runs in from the rain, water splashing around her shoes.']], sfx: ['バシャッ'], fx: 'speed', tags: 'rain, puddle, street, evening', en: 'A wet street with puddles in the evening rain.' },
      { size: 'large', shot: 'gap', scene: '離れて並ぶふたり。ハルが少しずれる', chars: [['ch_mio', 'looking to the side, smile', 'She glances at him with a small smile.'], ['ch_haru', 'looking away', 'He looks away and shifts aside.']], lines: [['ミオ', 'normal', 'となり、いい？']], tags: 'awning, rain, closed shutter', en: 'The closed shutter of a shop under an awning, rain in front.' }] },
    { panels: [
      { size: 'wide', shot: 'shoulder', scene: '青い傘を差し出すミオ', chars: [['ch_mio', 'holding umbrella, closed umbrella, offering', 'She holds out a closed blue umbrella.'], ['ch_haru', 'from behind', 'He is seen from behind.']], lines: [['ミオ', 'normal', 'これ、きみのでしょ']], tags: 'blue umbrella, awning, rain', en: 'Under a shop awning in the rain.' },
      { size: 'medium', shot: 'eyes', scene: '目を見開くハル', chars: [['ch_haru', 'wide-eyed, surprised', 'His eyes are wide with surprise.']], lines: [['ハル', 'shout', '！']], fx: 'focus', tags: 'simple background', en: 'A plain background.' },
      { size: 'medium', shot: 'object', scene: '傘の柄。薄くなった名前の字', tags: 'umbrella, handle, name tag', en: 'A worn umbrella handle with a faded name tag.' },
      { size: 'large', shot: 'distant', scene: '去年の夏。青い傘をさすハル', chars: [['ch_haru', 'walking, holding umbrella', 'He walks away under a blue umbrella.', 'va_natsu']], lines: [['ハル', 'think', '去年なくした、青い傘']], tags: 'summer, blue umbrella, sunlight, country road', en: 'A bright country road in the height of summer.' }] }].map((p) => ({ panels: p.panels.map((k) => Object.assign({}, k, { enFor: k.scene, chars: (k.chars || []).map((c) => ({ id: c[0], act: c[1], en: c[2], v: c[3] || '' })), lines: (k.lines || []).map((l) => ({ who: l[0], type: l[1], text: l[2] })) })) })) };
  const sample = () => { const s = normWork(JSON.parse(JSON.stringify(Object.assign({}, SAMPLE, { step: 0 })))); s.id = uid('cw_'); return s; };

  const api = { MAX, SHOTS, SHOT_BY, shotKey, SIZES, LINE_TYPES, FXS, MODELS, COUNTS, BGS, FIELDS, DEF_QUALITY, DEF_NEG, uid, split, hasJa, normWork, normPage, normPanel, normChar, normPic, charView, allPanels, fileBase, slots, panelReady, readScript, draftPages,
    needEn, lackEn, EN_ONCE, scriptSig, estPages, askPlan, readPlan, planParts, thin, askRetake, lostLines, askScript, askConte, askChars, askPanels, readConte, readChars, readPanels, prompt, layout, figures, brk, pageSig, parseName, sample };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ComicCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
