/* =====================================================================
   SIDE-OPS：.novel（AIのべりすと）・テキストファイルの読み方の共通部品（2026-12-30）
   LIBRARIUM の取り込み（2026-10-07）から取り出したもの。本体の一時メモ（js/temp-memo.js）でも使う。
   画面には何も出さない。文字を読んで返すだけ。

   使い方：
     SideOpsNovel.decodeText(bytes)          … UTF-8（だめなら Shift_JIS）で文字にする。BOM は外す
     SideOpsNovel.parseNovel(text, 名前)     … { title, body, workId, savedAt, turns, think }。形が違えば例外
     SideOpsNovel.parseTxt(text, 名前)       … { title, body, … }
     SideOpsNovel.chatBody(turns)            … 会話形式の発言のうち、keep のものをつないだ本文
     SideOpsNovel.NOVEL_SEP                  … 欄の区切りの印
   ここを変えたら librarium_e2e.dart と tempmemo_tools_e2e.dart の両方で確認する
   ===================================================================== */
(function () {
  'use strict';

  const NOVEL_SEP = '<|endofsection|>';

  /* =====================================================================
     .novel の読み方
     AIのべりすとの .novel は UTF-8 のテキストで、「<|endofsection|>」で区切った欄が並ぶ
     （0：本文、1：メモリ、2：脚注、3：パラメータ、4：キャラクターブック、5：禁止ワード、6：タイトル、
      7：作品ID、……、最後の方に保存した時刻（UNIX時間））。本文は改行が <br> になっていて、
     AIが書いた部分は <span id="ai_output" ...> で囲まれている。
     参考：AIのべりすと非公式Wiki「novelファイルフォーマット」（2023-06時点の情報）。
     形式が変わっても困らないように：本文＝先頭の欄、題名＝7番目の欄（なければファイル名）、
     作品ID＝8番目の欄が数字のときだけ、保存時刻＝後ろから探した10〜13桁の数字、とゆるく読む
     ===================================================================== */
  function decodeText(buf) {
    // UTF-8 として正しく読めなければ Shift_JIS で読む（古いテキストファイル向け）
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, ''); }
    catch (e) {
      try { return new TextDecoder('shift_jis').decode(buf); } catch (e2) { return new TextDecoder('utf-8').decode(buf).replace(/^﻿/, ''); }
    }
  }
  // 本文の HTML（<br>・<span> 等）をふつうの文字にする。DOMParser はスクリプトを動かさない
  function htmlToText(html) {
    let s = String(html || '').replace(/\r\n?/g, '\n');
    s = s.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '');
    s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div)\s*>/gi, '\n');
    const doc = new DOMParser().parseFromString('<!DOCTYPE html><html><body>' + s + '</body></html>', 'text/html');
    let text = (doc.body && doc.body.textContent) || '';
    text = text.replace(/ /g, ' ');
    // 先頭・末尾の空行と、行末の空白を整える（行頭の字下げはそのまま）
    text = text.split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n');
    return text.replace(/^\n+/, '').replace(/\n+$/, '');
  }
  function oneLine(s, max) {
    return htmlToText(s).replace(/\s+/g, ' ').trim().slice(0, max || 200);
  }
  function baseName(name) {
    return String(name || '').split(/[\\/]/).pop().replace(/\.(novel|txt)$/i, '').trim();
  }
  /* ---- AIの「思考」（<think>〜</think>）を除く（2026-10-07） ----
     タグのまま（<think>）でも、文字として（&lt;think&gt;）でも入りうる。本文の HTML を文字にする前に、
     タグのものは文字に直しておき（DOMParser に消されないように）、文字にしてから取り除く。
       ・<think>〜</think> の組 → 丸ごと除く
       ・</think> だけ（始まりの印がない）→ その区切り（会話の1発言）の頭から印までを思考とみなして除く。
         会話の区切りがない本文では、印だけを消す（どこからが思考か分からないため）
       ・<think> だけ（終わりの印がない）→ 印からその区切りの終わりまでを除く */
  const thinkTagsToText = (html) => String(html || '').replace(/<(\/?)think\b[^>]*>/gi, '&lt;$1think&gt;');
  function removeThink(text, isTurn) {
    let n = 0;
    let t = text.replace(/<think>[\s\S]*?<\/think>/gi, () => { n++; return ''; });
    const closes = [...t.matchAll(/<\/think>/gi)];
    if (closes.length) {
      n++;
      if (isTurn) { const last = closes[closes.length - 1]; t = t.slice(last.index + last[0].length); }
      else t = t.replace(/<\/think>/gi, '');
    }
    const open = t.search(/<think>/i);
    if (open >= 0) { n++; t = t.slice(0, open); }
    return { text: t.replace(/^\n+/, '').replace(/\n+$/, ''), n };
  }

  /* ---- 会話形式（チャット）の作品（2026-10-07） ----
     AIのべりすとのチャットで書いた作品は、発言ごとに
       <img src="images/chat_icon_user00.png" class="chat_icon" alt="[＃ユーザー]">
       <img src="images/chat_icon_assistant00.png" class="chat_icon" alt="[＃アシスタント]">
     のアイコンが本文に入る。発言ごとに分け、取り込みの確認で本文にする発言を選べるようにする。
     既定：アシスタントの発言だけ。断りの返事らしいもの（「お断りします」等で始まる）と、
     ユーザーの発言・最初のアイコンより前の文は入れない */
  const CHAT_ICON_RE = /<img\b[^>]*\bclass\s*=\s*["'][^"']*\bchat_icon\b[^"']*["'][^>]*>/gi;
  const REFUSAL_RE = /^(お断りします|申し訳(ありません|ございません)|すみません|ごめんなさい|そのような(内容|ご依頼|文章|リクエスト)|この(ご依頼|リクエスト)には|I'?m sorry|I can(no|')t|I am unable|I'?m unable)/i;
  function chatRole(tag) {
    const src = (tag.match(/\bsrc\s*=\s*["']([^"']*)["']/i) || [])[1] || '';
    const alt = (tag.match(/\balt\s*=\s*["']([^"']*)["']/i) || [])[1] || '';
    if (/assistant/i.test(src) || /アシスタント/.test(alt)) return 'assistant';
    if (/user/i.test(src) || /ユーザー/.test(alt)) return 'user';
    return 'other';
  }
  function splitChat(html) {
    const icons = [...String(html).matchAll(CHAT_ICON_RE)];
    if (!icons.length) return null;
    const turns = [];
    const push = (role, part) => {
      const r = removeThink(htmlToText(thinkTagsToText(part)), true);
      if (!r.text.trim() && !r.n) return;
      const refusal = role === 'assistant' && REFUSAL_RE.test(r.text.trim());
      turns.push({ role, text: r.text, think: r.n, refusal, keep: role === 'assistant' && !refusal && !!r.text.trim() });
    };
    push('pre', html.slice(0, icons[0].index));
    icons.forEach((m, i) => {
      const end = i + 1 < icons.length ? icons[i + 1].index : html.length;
      push(chatRole(m[0]), html.slice(m.index + m[0].length, end));
    });
    return turns;
  }
  function chatBody(turns) {
    return turns.filter((t) => t.keep && t.text.trim()).map((t) => t.text).join('\n\n');
  }

  function parseNovel(text, fileName) {
    const parts = String(text).split(NOVEL_SEP);
    if (parts.length < 2) throw new Error('AIのべりすとの .novel の形ではありません（区切りが見つかりません）');
    const turns = splitChat(parts[0]);
    let body, think = 0;
    if (turns) {
      body = chatBody(turns);
      think = turns.reduce((s, t) => s + t.think, 0);
    } else {
      const r = removeThink(htmlToText(thinkTagsToText(parts[0])), false);
      body = r.text; think = r.n;
    }
    let title = parts.length > 6 ? oneLine(parts[6], 200) : '';
    if (!title) title = baseName(fileName);
    const idRaw = parts.length > 7 ? parts[7].trim() : '';
    const workId = /^\d{1,20}$/.test(idRaw) ? idRaw : '';
    let savedAt = null;
    for (let i = parts.length - 1; i >= 8 && savedAt === null; i--) {
      const v = parts[i].trim();
      if (/^\d{10}$/.test(v)) savedAt = Number(v) * 1000;
      else if (/^\d{13}$/.test(v)) savedAt = Number(v);
    }
    return { kind: 'novel', title, body, workId, savedAt, turns, think };
  }
  function parseTxt(text, fileName) {
    const body = String(text).replace(/\r\n?/g, '\n').replace(/^\n+/, '').replace(/\s+$/, '');
    return { kind: 'txt', title: baseName(fileName) || '無題', body, workId: '', savedAt: null };
  }

  window.SideOpsNovel = { NOVEL_SEP, decodeText, parseNovel, parseTxt, chatBody };
})();
