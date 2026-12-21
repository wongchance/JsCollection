// ==UserScript==
// @name         QuestFern 呀哈哈收集记录器
// @namespace    https://questfern.com/
// @version      2.2.2
// @description  与 QuestFern 网页地图共用同一份进度数据，给克洛格记录找到时间（原有标记自动补记同步时间）；支持王国之泪与旷野之息两套站点，导出/导入本地 JSON，另可从 GitHub 按条数与时间合并更新。
// @author       WorkBuddy
// @match        https://questfern.com/*/totk/guides/korok-seeds/*
// @match        https://questfern.com/totk/guides/korok-seeds/*
// @match        https://questfern.com/*/botw/guides/korok-seeds/*
// @match        https://questfern.com/botw/guides/korok-seeds/*
// @grant        none
// @run-at       document-idle
// @updateURL     https://raw.githubusercontent.com/wongchance/JsCollection/master/questfern-korok-tracker.user.js
// @downloadURL   https://raw.githubusercontent.com/wongchance/JsCollection/master/questfern-korok-tracker.user.js
// ==/UserScript==

(function () {
  'use strict';

  /* ============ 配置 ============ */
  const CHANGE_EVENT = 'place-map-change';        // 网页地图监听的自定义事件
  const APP = 'qf-korok-tracker';
  const VERSION = 2;
  const MAX_RECENT = 8;
  const FETCH_TIMEOUT = 15000;                    // 网络超时（毫秒）

  // 两套站点各用一套本地键与远程基线，互不混淆
  const GAMES = {
    totk: {
      label: '王国之泪',
      timeKey: 'qf_korok_tracker_v1',             // 本脚本：只存"找到时间"（沿用旧键，保留已有记录）
      remoteAtKey: 'qf_korok_remote_at_v1',       // 上次成功导入的远程 exportedAt(ms)
      remoteUrl: 'https://raw.githubusercontent.com/wongchance/JsCollection/master/korok-records-baseline.json',
      exportPrefix: 'korok-records-',
      defaultSiteKey: 'questfern-places:totk-koroks' // 网页地图的进度 key
    },
    botw: {
      label: '旷野之息',
      timeKey: 'qf_korok_tracker_botw_v1',
      remoteAtKey: 'qf_korok_remote_at_botw_v1',
      remoteUrl: 'https://raw.githubusercontent.com/wongchance/JsCollection/master/botw-korok-records-baseline.json',
      exportPrefix: 'botw-korok-records-',
      defaultSiteKey: 'questfern-places:botw-koroks'
    }
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));
  const pad = (n) => String(n).padStart(2, '0');

  function fmtTime(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function fmtShort(ts) {
    const d = new Date(ts);
    return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function stamp() {
    const d = new Date();
    return '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes());
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // 按网址判断游戏；网址看不出来时退回按页面配置里的 storageKey 判断
  function detectGame() {
    const path = (location && location.pathname) || '';
    if (/\/botw(\/|$)/.test(path)) return 'botw';
    if (/\/totk(\/|$)/.test(path)) return 'totk';
    const cfg = readConfig();
    const sk = (cfg && cfg.storageKey) || '';
    if (/botw/i.test(sk)) return 'botw';
    if (/totk/i.test(sk)) return 'totk';
    return 'totk';
  }
  const GAME = detectGame();
  const CFG = GAMES[GAME];

  /* ============ 两份数据 ============ */
  // 1) 网页地图的进度：localStorage[siteKey] = ["0x...", ...]（string[]）
  // 2) 本脚本的时间：  localStorage[CFG.timeKey] = {version, updatedAt, found:{k:{at,region,puzzle,coord}}}
  let siteKey = CFG.defaultSiteKey;
  let siteFound = new Set();
  let state = loadTimes();
  const rows = [];
  const legacyMap = {}; // 旧版 key "地区序号-行号" -> 本行
  const rowByK = {};    // k -> 本行（补记时间时取地区/谜题/坐标）

  function loadTimes() {
    try {
      const raw = localStorage.getItem(CFG.timeKey);
      if (!raw) return { version: VERSION, updatedAt: 0, found: {} };
      const o = JSON.parse(raw);
      if (!o || typeof o.found !== 'object' || Array.isArray(o.found)) {
        return { version: VERSION, updatedAt: 0, found: {} };
      }
      // 旧版兼容：found 的 key 是 "0-1" 这种，迁移时按 legacyMap 转成 k
      const migrated = {};
      Object.keys(o.found).forEach(function (k) {
        const row = legacyMap[k];
        const nk = row && row.k ? row.k : k;
        migrated[nk] = o.found[k];
      });
      return { version: VERSION, updatedAt: o.updatedAt || 0, found: migrated };
    } catch (e) {
      return { version: VERSION, updatedAt: 0, found: {} };
    }
  }

  function saveTimes() {
    state.updatedAt = Date.now();
    try { localStorage.setItem(CFG.timeKey, JSON.stringify(state)); }
    catch (e) { alert('保存时间数据失败：' + e.message); }
  }

  // 给网页地图已有、但本脚本没有时间记录的标记补记时间。
  // est:true 表示按脚本首次同步时间补记，并非真实找到时间；用户取消后重新勾选会被真实时间覆盖。
  function backfillTimes() {
    let filled = 0;
    const now = Date.now();
    siteFound.forEach(function (k) {
      const rec = state.found[k];
      if (rec && typeof rec.at === 'number') return;
      const row = rowByK[k];
      state.found[k] = {
        at: now,
        est: true,
        region: (rec && rec.region) || (row && row.region) || '',
        puzzle: (rec && rec.puzzle) || (row && row.puzzle) || '',
        coord: (rec && rec.coord) || (row && row.coord) || ''
      };
      filled++;
    });
    return filled;
  }

  function loadSiteFound() {
    try {
      const arr = JSON.parse(localStorage.getItem(siteKey) || '[]');
      siteFound = new Set(Array.isArray(arr) ? arr.filter(function (x) { return typeof x === 'string'; }) : []);
    } catch (e) {
      siteFound = new Set();
    }
  }

  function saveSiteFound() {
    try {
      localStorage.setItem(siteKey, JSON.stringify(Array.from(siteFound)));
    } catch (e) {
      alert('保存进度失败：' + e.message);
      return;
    }
    // 通知网页地图刷新（from 传 null，避免被地图当成自己发的事件而忽略）
    try {
      window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: { key: siteKey, from: null } }));
    } catch (e) { /* 老浏览器忽略 */ }
  }

  /* ============ 读取网页配置，建立 表格行 <-> 地图点 的映射 ============ */
  function readConfig() {
    let el = $('[data-place-map] script[data-config]');
    if (!el) {
      const all = $$('script[data-config]');
      for (let i = 0; i < all.length; i++) {
        if ((all[i].textContent || '').indexOf('storageKey') !== -1) { el = all[i]; break; }
      }
    }
    if (!el) return null;
    try { return JSON.parse(el.textContent); } catch (e) { return null; }
  }

  function collectRows() {
    const cfg = readConfig();
    if (cfg && cfg.storageKey) siteKey = cfg.storageKey;

    const kByCoord = new Map();
    if (cfg && Array.isArray(cfg.points)) {
      cfg.points.forEach(function (p) {
        kByCoord.set(p.x + ',' + p.y + ',' + p.layer, p.k);
      });
    }

    const tables = $$('.place-table table');
    tables.forEach(function (tbl, ri) {
      let h = tbl.closest('.place-table');
      while (h && h.tagName !== 'H3') h = h.previousElementSibling;
      const headingRegion = h
        ? h.textContent.trim().replace(/\s*[（(]\s*\d+\s*[)）]\s*$/, '')
        : '地区' + (ri + 1);

      $$('tbody tr', tbl).forEach(function (tr) {
        const tds = $$('td', tr);
        if (tds.length < 2) return;
        const no = parseInt(tds[0].textContent.trim(), 10);
        if (!isFinite(no)) return;

        const puzzle = tds[1].textContent.trim();
        // 地区优先取「地区」列（tds[3]），两套站点列序一致：# / 谜题 / 最近的地标 / 地区 / 位置
        const region = (tds[3] && tds[3].textContent.trim()) || headingRegion;
        const loc = $('a.locate', tr);
        let k = null, coord = '';
        if (loc) {
          const x = loc.getAttribute('data-x'), y = loc.getAttribute('data-y'), layer = loc.getAttribute('data-layer');
          k = kByCoord.get(x + ',' + y + ',' + layer) || null;
          coord = String(loc.getAttribute('data-tip') || '').replace(/^.*?[:：]\s*/, '');
        }
        if (!k) k = 'row-' + ri + '-' + no; // 兜底：地图数据缺失时仍能本地记录

        const row = {
          key: ri + '-' + no,
          k: k,
          no: no,
          region: region,
          puzzle: puzzle,
          coord: coord,
          tr: tr,
          td0: tds[0],
          td1: tds[1]
        };
        rows.push(row);
        legacyMap[row.key] = row;
        if (!rowByK[k]) rowByK[k] = row;
      });
    });
  }

  /* ============ 样式：全部 !important + 内联双保险 ============ */
  function injectCSS() {
    const css = `
      .qf-panel, .qf-panel * { box-sizing: border-box !important; }
      .qf-panel {
        position: fixed !important; top: 16px !important; right: 16px !important;
        width: 320px !important; max-width: calc(100vw - 32px) !important;
        max-height: calc(100vh - 32px) !important; z-index: 2147483647 !important;
        display: flex !important; flex-direction: column !important;
        background: #fff !important; color: #1f2937 !important;
        border: 1px solid #d1d5db !important; border-radius: 12px !important;
        box-shadow: 0 8px 30px rgba(0,0,0,.22) !important;
        font: 13px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif !important;
        margin: 0 !important; padding: 0 !important; left: auto !important; bottom: auto !important;
      }
      .qf-head {
        display: flex !important; align-items: center !important; justify-content: space-between !important;
        flex: 0 0 auto !important; padding: 10px 12px !important;
        background: #f3f4f6 !important; border-bottom: 1px solid #e5e7eb !important;
        border-radius: 12px 12px 0 0 !important;
      }
      .qf-title { font-weight: 700 !important; font-size: 14px !important; color: #1f2937 !important; }
      .qf-min { border: 0 !important; background: transparent !important; font-size: 18px !important; line-height: 1 !important; cursor: pointer !important; color: #4b5563 !important; padding: 0 4px !important; }
      .qf-scroll { flex: 1 1 auto !important; min-height: 0 !important; overflow-y: auto !important; padding: 12px !important; }
      .qf-panel.qf-folded .qf-scroll, .qf-panel.qf-folded .qf-actions { display: none !important; }
      .qf-count { display: flex !important; align-items: baseline !important; gap: 4px !important; }
      .qf-count b { font-size: 30px !important; line-height: 1 !important; color: #16a34a !important; }
      .qf-count span { color: #6b7280 !important; font-size: 12px !important; }
      .qf-bar { height: 7px !important; background: #e5e7eb !important; border-radius: 99px !important; margin: 8px 0 12px !important; overflow: hidden !important; }
      .qf-bar i { display: block !important; height: 100% !important; width: 0 !important; background: linear-gradient(90deg,#22c55e,#15803d) !important; transition: width .3s !important; }
      .qf-note { font-size: 11px !important; color: #b45309 !important; background: #fffbeb !important; border: 1px solid #fde68a !important; border-radius: 6px !important; padding: 5px 7px !important; margin-bottom: 10px !important; }
      .qf-regions { border: 1px solid #e5e7eb !important; border-radius: 8px !important; padding: 6px 8px !important; margin-bottom: 10px !important; max-height: 170px !important; overflow: auto !important; }
      .qf-region { display: flex !important; justify-content: space-between !important; gap: 8px !important; padding: 2px 0 !important; color: #4b5563 !important; font-size: 12px !important; }
      .qf-region b { color: #111827 !important; font-variant-numeric: tabular-nums !important; }
      .qf-recent-title { margin: 4px 0 6px !important; font-weight: 700 !important; font-size: 12px !important; color: #374151 !important; }
      .qf-recent { border-top: 1px dashed #e5e7eb !important; }
      .qf-rec { display: flex !important; gap: 6px !important; padding: 4px 0 !important; border-bottom: 1px solid #f3f4f6 !important; font-size: 11px !important; }
      .qf-rec time { flex: 0 0 74px !important; color: #15803d !important; font-variant-numeric: tabular-nums !important; }
      .qf-rec span { flex: 1 !important; min-width: 0 !important; overflow: hidden !important; text-overflow: ellipsis !important; white-space: nowrap !important; color: #4b5563 !important; }
      .qf-empty { padding: 8px 0 !important; color: #9ca3af !important; font-size: 11px !important; }
      .qf-foot { margin-top: 10px !important; font-size: 10px !important; color: #9ca3af !important; text-align: right !important; }
      .qf-actions {
        flex: 0 0 auto !important; padding: 10px 12px !important;
        border-top: 1px solid #e5e7eb !important; background: #f9fafb !important;
        border-radius: 0 0 12px 12px !important;
      }
      .qf-btns { display: grid !important; grid-template-columns: 1fr 1fr !important; gap: 6px !important; }
      .qf-btns button, .qf-clear {
        border: 1px solid #d1d5db !important; background: #fff !important; color: #1f2937 !important;
        border-radius: 7px !important; padding: 7px 8px !important; font-size: 12px !important; cursor: pointer !important;
      }
      .qf-btns button:hover { border-color: #16a34a !important; color: #15803d !important; background: #f0fdf4 !important; }
      .qf-clear { width: 100% !important; margin-top: 6px !important; color: #b91c1c !important; }
      .qf-clear:hover { background: #fef2f2 !important; }
      .qf-row { cursor: pointer !important; }
      .qf-row.qf-done { background: #eafbe9 !important; }
      .qf-btn {
        width: 18px !important; height: 18px !important; line-height: 15px !important; padding: 0 !important;
        margin-right: 6px !important; border: 1.5px solid #9ca3af !important; border-radius: 4px !important;
        background: #fff !important; color: transparent !important; font-size: 12px !important;
        font-weight: bold !important; cursor: pointer !important; vertical-align: middle !important;
      }
      .qf-btn.qf-on { background: #16a34a !important; border-color: #16a34a !important; color: #fff !important; }
      .qf-num { font-variant-numeric: tabular-nums !important; }
      .qf-time { display: block !important; margin-top: 2px !important; font-size: 10px !important; color: #16a34a !important; white-space: nowrap !important; }
      .qf-toast {
        position: fixed !important; bottom: 24px !important; left: 50% !important; z-index: 2147483647 !important;
        transform: translateX(-50%) translateY(20px) !important; background: #111827 !important; color: #fff !important;
        padding: 9px 16px !important; border-radius: 8px !important; font: 13px/1.4 system-ui, sans-serif !important;
        box-shadow: 0 6px 20px rgba(0,0,0,.25) !important; opacity: 0 !important; pointer-events: none !important;
        transition: opacity .2s, transform .2s !important;
      }
      .qf-toast.qf-show { opacity: 1 !important; transform: translateX(-50%) translateY(0) !important; }
      .qf-remote { margin-bottom: 10px !important; }
      .qf-remote-title { display: flex !important; justify-content: space-between !important; gap: 8px !important; font-size: 11px !important; color: #374151 !important; margin-bottom: 4px !important; }
      .qf-remote-title b { color: #1d4ed8 !important; font-variant-numeric: tabular-nums !important; }
      .qf-remote-bar { height: 6px !important; background: #e5e7eb !important; border-radius: 99px !important; overflow: hidden !important; }
      .qf-remote-bar i { display: block !important; height: 100% !important; width: 0 !important; background: linear-gradient(90deg,#60a5fa,#2563eb) !important; transition: width .2s !important; }
      .qf-remote-bar.qf-err i { background: #dc2626 !important; }
      .qf-remote-bar.qf-ok i { background: linear-gradient(90deg,#22c55e,#15803d) !important; }
      .qf-remote-msg { font-size: 10px !important; color: #6b7280 !important; margin-top: 4px !important; word-break: break-all !important; }
      .qf-btns button:disabled { opacity: .5 !important; cursor: not-allowed !important; }
      .qf-btns button:last-child { grid-column: 1 / -1 !important; }
    `;
    const style = document.createElement('style');
    style.id = 'qf-style';
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  }

  /* ============ 行内标记 + 时间显示 ============ */
  function decorateRows() {
    rows.forEach(function (r) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'qf-btn';
      btn.textContent = '✓';

      const num = document.createElement('span');
      num.className = 'qf-num';
      num.textContent = r.no;

      const time = document.createElement('span');
      time.className = 'qf-time';

      r.td0.textContent = '';
      r.td0.classList.add('qf-no');
      r.td0.appendChild(btn);
      r.td0.appendChild(num);
      r.td1.appendChild(time);

      r.btn = btn;
      r.timeEl = time;
      r.tr.classList.add('qf-row');

      btn.addEventListener('click', function (e) { e.stopPropagation(); toggle(r); });
      r.tr.addEventListener('click', function () { toggle(r); });
    });
    syncAll();
  }

  function syncRow(r) {
    const on = siteFound.has(r.k);
    const rec = state.found[r.k];
    r.tr.classList.toggle('qf-done', on);
    r.btn.classList.toggle('qf-on', on);
    if (on) {
      const hasTime = rec && typeof rec.at === 'number';
      if (hasTime && rec.est) {
        r.timeEl.textContent = '补记 ' + fmtShort(rec.at);
        r.timeEl.title = '原有标记无原始时间，按脚本首次同步时间补记：' + fmtTime(rec.at) + '；点行取消再勾选可改写为真实时间';
      } else if (hasTime) {
        r.timeEl.textContent = '找到 ' + fmtShort(rec.at);
        r.timeEl.title = '找到时间：' + fmtTime(rec.at);
      } else {
        r.timeEl.textContent = '已找到';
        r.timeEl.title = '无时间记录';
      }
      r.btn.title = '已找到（点击取消）';
    } else {
      r.timeEl.textContent = '';
      r.timeEl.title = '';
      r.btn.title = '点击标记「已找到」';
    }
  }

  function syncAll() {
    rows.forEach(syncRow);
  }

  function toggle(r) {
    if (siteFound.has(r.k)) {
      siteFound.delete(r.k);
      delete state.found[r.k];
    } else {
      siteFound.add(r.k);
      state.found[r.k] = {
        at: Date.now(), region: r.region, puzzle: r.puzzle, coord: r.coord
      };
    }
    saveTimes();
    saveSiteFound();   // 写网页的 key 并通知地图刷新
    syncAll();
    refreshPanel();
  }

  /* ============ 面板 ============ */
  function injectPanel() {
    const panel = document.createElement('div');
    panel.id = 'qf-panel';
    panel.className = 'qf-panel';   // 修复：折叠 CSS 规则 .qf-panel.qf-folded 依赖这个 class
    panel.setAttribute('style',
      'position:fixed!important;top:16px!important;right:16px!important;width:320px!important;' +
      'max-height:calc(100vh - 32px)!important;z-index:2147483647!important;display:flex!important;' +
      'flex-direction:column!important;background:#fff!important;color:#1f2937!important;' +
      'border:1px solid #d1d5db!important;border-radius:12px!important;box-shadow:0 8px 30px rgba(0,0,0,.22)!important;' +
      'font:13px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif!important;margin:0!important;padding:0!important;');
    panel.innerHTML =
      '<div class="qf-head">' +
      '<span class="qf-title">呀哈哈收集记录 · ' + CFG.label + '</span>' +
      '<button class="qf-min" title="折叠 / 展开">−</button></div>' +
      '<div class="qf-scroll">' +
      '<div class="qf-count"><b id="qf-num">0</b><span>/ <span id="qf-total">900</span> 已找到</span></div>' +
      '<div class="qf-bar"><i id="qf-fill"></i></div>' +
      '<div class="qf-remote" id="qf-remote" hidden>' +
      '<div class="qf-remote-title"><span>GitHub 记录检查</span><b id="qf-remote-pct">0%</b></div>' +
      '<div class="qf-remote-bar" id="qf-remote-bar"><i id="qf-remote-fill"></i></div>' +
      '<div class="qf-remote-msg" id="qf-remote-msg"></div>' +
      '</div>' +
      '<div class="qf-note" id="qf-note" hidden></div>' +
      '<div class="qf-regions" id="qf-regions"></div>' +
      '<div class="qf-recent-title">最近找到（含时间）</div>' +
      '<div class="qf-recent" id="qf-recent"></div>' +
      '<div class="qf-foot" id="qf-foot"></div>' +
      '</div>' +
      '<div class="qf-actions">' +
      '<div class="qf-btns">' +
      '<button id="qf-export" title="下载 JSON 文件">导出记录</button>' +
      '<button id="qf-import" title="从本地 JSON 文件恢复">导入记录</button>' +
      '<button id="qf-github" title="从 GitHub 检查更新并合并导入">GitHub 更新</button>' +
      '<button id="qf-copy" title="复制 JSON 到剪贴板">复制 JSON</button>' +
      '<button id="qf-sync" title="重新读取网页地图进度">刷新同步</button>' +
      '</div>' +
      '<button class="qf-clear" id="qf-clear">清空全部记录</button>' +
      '<input type="file" id="qf-file" accept="application/json,.json" hidden>' +
      '</div>';
    document.body.appendChild(panel);

    const toast = document.createElement('div');
    toast.id = 'qf-toast';
    toast.className = 'qf-toast';
    document.body.appendChild(toast);

    $('.qf-min', panel).addEventListener('click', function () {
      const folded = panel.classList.toggle('qf-folded');
      $('.qf-min', panel).textContent = folded ? '+' : '−';
    });
    $('#qf-export').addEventListener('click', doExport);
    $('#qf-import').addEventListener('click', function () { $('#qf-file').click(); });
    $('#qf-github').addEventListener('click', checkGithub);
    $('#qf-copy').addEventListener('click', copyJson);
    $('#qf-sync').addEventListener('click', function () {
      reloadSite();
      toast('已与网页地图同步');
    });
    $('#qf-clear').addEventListener('click', doClear);
    $('#qf-file').addEventListener('change', function (e) {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = function () { doImport(String(reader.result)); };
      reader.readAsText(f, 'utf-8');
      e.target.value = '';
    });
  }

  function refreshPanel() {
    if (!$('#qf-num')) return;
    const total = rows.length || 900;
    const done = siteFound.size;
    $('#qf-num').textContent = done;
    $('#qf-total').textContent = total;
    $('#qf-fill').style.width = (done / total * 100).toFixed(1) + '%';

    const byRegion = {};
    rows.forEach(function (r) {
      if (!byRegion[r.region]) byRegion[r.region] = { all: 0, got: 0 };
      byRegion[r.region].all++;
      if (siteFound.has(r.k)) byRegion[r.region].got++;
    });
    $('#qf-regions').innerHTML = Object.keys(byRegion).map(function (name) {
      const o = byRegion[name];
      return '<div class="qf-region"><span>' + escapeHtml(name) + '</span><b>' + o.got + '/' + o.all + '</b></div>';
    }).join('');

    // 补记时间的条数（网页地图原有标记，无真实找到时间）
    const estCount = Array.from(siteFound).filter(function (k) {
      const rec = state.found[k];
      return rec && typeof rec.at === 'number' && rec.est;
    }).length;
    const note = $('#qf-note');
    if (estCount > 0) {
      note.textContent = estCount + ' 条为补记时间（原有标记无原始时间，按首次同步时间记录；点该行取消再勾选可改写为真实时间）。';
      note.hidden = false;
    } else {
      note.hidden = true;
    }

    const list = Object.keys(state.found).map(function (k) {
      const v = state.found[k];
      return { k: k, at: v && v.at, est: !!(v && v.est), region: v && v.region, puzzle: v && v.puzzle };
    }).filter(function (v) {
      return typeof v.at === 'number' && isFinite(v.at) && siteFound.has(v.k);
    }).sort(function (a, b) { return b.at - a.at; }).slice(0, MAX_RECENT);

    $('#qf-recent').innerHTML = list.length
      ? list.map(function (v) {
          return '<div class="qf-rec"><time title="' + (v.est ? '补记时间（非真实找到时间）' : '找到时间') + '">' +
            (v.est ? '补 ' : '') + fmtShort(v.at) + '</time><span>' +
            escapeHtml(v.region || '') + ' · ' + escapeHtml(v.puzzle || '') + '</span></div>';
        }).join('')
      : '<div class="qf-empty">还没有带时间的记录，点击页面上的方框开始标记</div>';

    $('#qf-foot').textContent = '与网页地图同步 · 更新 ' + (state.updatedAt ? fmtTime(state.updatedAt) : '—');
  }

  let toastTimer;
  function toast(msg) {
    const el = $('#qf-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('qf-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('qf-show'); }, 3200);
  }

  /* ============ 导出 / 导入 ============ */
  function buildPayload() {
    return {
      app: APP,
      game: GAME,
      version: VERSION,
      exportedAt: new Date().toISOString(),
      siteKey: siteKey,
      siteFound: Array.from(siteFound), // 网页地图能直接认的 k 数组
      times: state.found                 // k -> {at, region, puzzle, coord}
    };
  }

  function doExport() {
    const payload = buildPayload();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = CFG.exportPrefix + stamp() + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    toast('已导出 ' + payload.siteFound.length + ' 条记录 · ' + fmtTime(Date.now()));
  }

  function copyJson() {
    const payload = buildPayload();
    const text = JSON.stringify(payload);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast('已复制 ' + payload.siteFound.length + ' 条记录');
      }).catch(fallback);
    } else { fallback(); }
    function fallback() {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast('已复制 JSON 到剪贴板'); }
      catch (e) { toast('复制失败，请改用「导出记录」'); }
      ta.remove();
    }
  }

  // 解析各种版本的导出 JSON -> {found: string[], times: object, exportedAt: number}
  // 站点标识不匹配时返回 {mismatch: 远程 siteKey}
  function parsePayload(text) {
    let data;
    try { data = JSON.parse(text); }
    catch (e) { return null; }

    if (data && typeof data === 'object' && data.siteKey && siteKey && data.siteKey !== siteKey) {
      return { mismatch: String(data.siteKey) };
    }

    let found = null, times = null;
    if (Array.isArray(data.siteFound)) {
      found = data.siteFound.filter(function (x) { return typeof x === 'string'; });
      times = (data.times && typeof data.times === 'object' && !Array.isArray(data.times)) ? data.times : {};
    } else if (Array.isArray(data.found)) { // 兼容旧导出
      found = data.found.filter(function (x) { return typeof x === 'string'; });
      times = (data.times && typeof data.times === 'object' && !Array.isArray(data.times)) ? data.times : {};
    } else if (data.found && typeof data.found === 'object' && !Array.isArray(data.found)) { // 兼容 v1 脚本导出
      times = {};
      Object.keys(data.found).forEach(function (k) {
        const row = legacyMap[k];
        const nk = row && row.k ? row.k : k;
        times[nk] = data.found[k];
      });
      found = Object.keys(times);
    }
    if (!found) return null;

    const at = Date.parse(data.exportedAt);
    return { found: found, times: times, exportedAt: isFinite(at) ? at : 0 };
  }

  // 应用导入数据。merge=true 时并集（真实时间优先于补记时间，同级时本地优先），否则覆盖
  function applyPayload(p, merge, preferLocalTime) {
    if (merge) {
      p.found.forEach(function (k) { siteFound.add(k); });
      Object.keys(p.times).forEach(function (k) {
        if (!siteFound.has(k)) return;
        const rt = p.times[k];
        if (!rt || typeof rt.at !== 'number') return;
        const lt = state.found[k];
        if (!lt || typeof lt.at !== 'number') { state.found[k] = rt; return; }
        if (lt.est && !rt.est) { state.found[k] = rt; return; } // 真实时间优先于补记
        if (!lt.est && rt.est) return;                          // 本地已是真实时间
        if (!preferLocalTime) state.found[k] = rt;              // 同级别：合并时本地优先
      });
    } else {
      siteFound = new Set(p.found);
      state.found = {};
      Object.keys(p.times).forEach(function (k) {
        const rt = p.times[k];
        if (rt && typeof rt.at === 'number') state.found[k] = rt;
      });
    }
    backfillTimes(); // 合并/导入进来的标记若仍无时间，按当前同步时间补记
    saveTimes();
    saveSiteFound();   // 网页地图立即刷新
    syncAll();
    refreshPanel();
  }

  function doImport(text) {
    const p = parsePayload(text);
    if (p && p.mismatch) {
      toast('导入失败：这是另一套站点的记录（' + p.mismatch + '），当前页面是' + CFG.label);
      return;
    }
    if (!p) { toast('导入失败：文件里没有找到记录数据'); return; }

    const merge = window.confirm(
      '检测到 ' + p.found.length + ' 条记录，当前网页有 ' + siteFound.size + ' 条。\n\n' +
      '【确定】合并到当前记录（导入的时间优先）\n' +
      '【取消】用导入的记录完全替换当前记录'
    );

    applyPayload(p, merge, false);
    toast('导入完成：' + p.found.length + ' 条（' + (merge ? '合并' : '覆盖') + '）');
  }

  /* ============ GitHub 远程检查 ============ */
  function remoteUI(show, pct, msg, kind) {
    const box = $('#qf-remote');
    if (!box) return;
    box.hidden = !show;
    if (!show) return;
    const n = Math.max(0, Math.min(100, Math.round(pct || 0)));
    $('#qf-remote-pct').textContent = n + '%';
    $('#qf-remote-fill').style.width = n + '%';
    $('#qf-remote-bar').className = 'qf-remote-bar' + (kind ? ' qf-' + kind : '');
    $('#qf-remote-msg').textContent = msg || '';
  }

  // fetch + AbortController 超时；用 ReadableStream 按 content-length 报告真实下载进度
  function fetchRemote(url, onProgress) {
    return new Promise(function (resolve, reject) {
      let done = false;
      const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      const timer = setTimeout(function () {
        if (done) return;
        done = true;
        if (ctrl) ctrl.abort();
        reject(new Error('网络超时（' + (FETCH_TIMEOUT / 1000) + ' 秒），请检查网络或代理后重试'));
      }, FETCH_TIMEOUT);

      const opts = { cache: 'no-store' };
      if (ctrl) opts.signal = ctrl.signal;

      fetch(url, opts).then(function (resp) {
        if (!resp.ok) throw new Error('HTTP ' + resp.status + ' ' + (resp.statusText || ''));

        const total = parseInt(resp.headers.get('content-length'), 10) || 0;
        if (!resp.body || !resp.body.getReader || !total) {
          onProgress(0, '已连接，正在读取…');
          return resp.text().then(function (t) { onProgress(100, '读取完成'); return t; });
        }

        const reader = resp.body.getReader();
        const chunks = [];
        let loaded = 0;
        function pump() {
          return reader.read().then(function (r) {
            if (r.done) {
              const bytes = new Uint8Array(loaded);
              let off = 0;
              chunks.forEach(function (c) { bytes.set(c, off); off += c.length; });
              return new TextDecoder('utf-8').decode(bytes);
            }
            chunks.push(r.value);
            loaded += r.value.length;
            onProgress(Math.min(99, loaded / total * 100), '下载中 ' + loaded + ' / ' + total + ' 字节');
            return pump();
          });
        }
        return pump();
      }).then(function (text) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(text);
      }).catch(function (e) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(e && e.name === 'AbortError'
          ? new Error('网络超时（' + (FETCH_TIMEOUT / 1000) + ' 秒），请检查网络或代理后重试')
          : e);
      });
    });
  }

  function saveRemoteAt(ts) {
    try { localStorage.setItem(CFG.remoteAtKey, String(ts)); } catch (e) { /* 忽略 */ }
  }

  function checkGithub() {
    if (!$('#qf-github') || $('#qf-github').disabled) return;
    const btn = $('#qf-github');
    btn.disabled = true;
    remoteUI(true, 2, '正在连接 GitHub…');

    // 加时间戳参数绕开 CDN / 浏览器缓存
    const url = CFG.remoteUrl + (CFG.remoteUrl.indexOf('?') >= 0 ? '&' : '?') + '_t=' + Date.now();

    fetchRemote(url, function (pct, msg) { remoteUI(true, pct, msg); }).then(function (text) {
      remoteUI(true, 100, '解析记录…');
      const p = parsePayload(text);
      if (p && p.mismatch) throw new Error('远程 JSON 属于另一套站点（' + p.mismatch + '）');
      if (!p) throw new Error('GitHub 上的 JSON 里没有找到记录数据');

      // 条数兜底 + 时间合并：缺的 k 要补，已有 k 若远程有更好的时间（本地补记、远程真实）也要补
      let newKeys = 0, betterTimes = 0;
      p.found.forEach(function (k) {
        if (!siteFound.has(k)) { newKeys++; return; }
        const rt = p.times && p.times[k], lt = state.found[k];
        if (rt && typeof rt.at === 'number' &&
            (!lt || typeof lt.at !== 'number' || (lt.est && !rt.est))) betterTimes++;
      });
      const updates = newKeys + betterTimes;
      const when = p.exportedAt ? fmtTime(p.exportedAt) : '时间未知';

      if (updates === 0) {
        remoteUI(true, 100, '本地已包含远程全部 ' + p.found.length + ' 条（' + when + '）', 'ok');
        toast('已是最新，无需导入');
        btn.disabled = false;
        setTimeout(function () { remoteUI(false); }, 6000);
        return;
      }

      // 有缺漏或更好的时间：并集合并，真实时间优先，远程新增的补进来
      applyPayload(p, true, true);
      if (p.exportedAt) saveRemoteAt(p.exportedAt);
      const detail = [];
      if (newKeys > 0) detail.push('新增 ' + newKeys + ' 条');
      if (betterTimes > 0) detail.push('补时间 ' + betterTimes + ' 条');
      remoteUI(true, 100, '已导入远程 ' + p.found.length + ' 条（' + detail.join('，') + '）· ' + when, 'ok');
      toast('已从 GitHub 导入 ' + p.found.length + ' 条（' + detail.join('，') + '）');
      btn.disabled = false;
      setTimeout(function () { remoteUI(false); }, 8000);
    }).catch(function (e) {
      let msg = (e && e.message) ? e.message : String(e);
      if (/^HTTP 404\b/.test(msg)) msg = '远程尚无' + CFG.label + '基线文件（404），请先导出记录并上传';
      remoteUI(true, 100, '检查失败：' + msg, 'err');
      toast('GitHub 检查失败：' + msg);
      btn.disabled = false;
    });
  }

  function doClear() {
    if (!window.confirm('确定清空全部 ' + siteFound.size + ' 条记录？网页地图的进度也会一起清空，不可撤销。')) return;
    siteFound = new Set();
    state.found = {};
    saveTimes();
    saveSiteFound();
    syncAll();
    refreshPanel();
    toast('已清空全部记录');
  }

  /* ============ 监听网页地图自己的改动 ============ */
  function reloadSite() {
    loadSiteFound();
    if (backfillTimes() > 0) saveTimes();
    syncAll();
    refreshPanel();
  }

  function watchSite() {
    window.addEventListener('storage', function (e) {
      if (e.key === siteKey || e.key === null) reloadSite();
    });
    window.addEventListener(CHANGE_EVENT, function (e) {
      const d = e && e.detail;
      if (d && d.key === siteKey && d.from !== null) reloadSite();
    });
  }

  /* ============ 启动 ============ */
  function init() {
    if ($('#qf-panel')) return;
    collectRows();
    if (!rows.length) return;
    loadSiteFound();
    state = loadTimes(); // 迁移旧 key 需要 legacyMap，故在 collectRows 之后

    // v1 遗留数据迁移：旧脚本把勾选存在自己的 key 里，迁移后要同步进网页地图的进度
    let migrated = 0;
    const validK = new Set(rows.map(function (r) { return r.k; }));
    Object.keys(state.found).forEach(function (k) {
      if (!siteFound.has(k) && validK.has(k)) { siteFound.add(k); migrated++; }
    });
    if (migrated > 0) saveSiteFound();

    // 网页地图原有的标记没有时间，按本次同步时间补记（est），保证导出 JSON 每条都有时间
    if (backfillTimes() > 0) saveTimes();

    injectCSS();
    decorateRows();
    injectPanel();
    refreshPanel();
    watchSite();

    if (migrated > 0) toast('已把旧版 ' + migrated + ' 条记录同步到网页地图');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
