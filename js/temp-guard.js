/* 一時利用の見張り（2026-12-10。設計：docs/planning/claude_クラウド同期_仕様書.md「スマホで承認して入る」）
   一時端末で期限が切れていたら、SIDE-OPS の何かがデータを開く前に「消す」画面（temp-end.html）へ移す。
   <head> のいちばん最初に読み込む（ほかのスクリプトより先に動かすため）。印は localStorage の sideops_temp */
(() => {
  'use strict';
  let t = null;
  try { t = JSON.parse(localStorage.getItem('sideops_temp') || 'null'); } catch (err) { t = null; }
  if (!t || typeof t !== 'object') return;
  if (!(Number(t.expiresAt) > Date.now())) location.replace('temp-end.html#expired');
})();
