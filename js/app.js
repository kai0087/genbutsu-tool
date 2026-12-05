/*
 * 現物表示マス編集ツール — 動き（プログラム）
 * バージョン 1.0.0（2026-12-05）
 *
 * この1ファイルに、画面の動きがすべて入っています。
 * 大まかな並び（上から下）：
 *   1. 設定（版数・画像サイズ・余白の色）…… よく変える値はここ
 *   2. 部品の準備・用紙の大きさ・親の定位置（getParentGridSlot / relayoutParentsToGrid）
 *   3. 拡大縮小・全体表示（applyScale / fitStage / focusParentCell）
 *   4. 親・子・フリーマスの追加（addCell / addParentTemplate / addFreeCell）
 *   5. 画面の描画・編集パネル（render / syncPanel / updateFromPanel）
 *   6. 指の操作：移動・ピンチ・つまみ（pointerDown / pointerMove / zoomAt）
 *   7. スマホ対策：キーボード・拡大からの復帰・長押し抑止・診断表示
 *   8. E/G型式と余白の色、保存（snapshot / restoreSnapshot / doSave）
 *   9. 画像の取り込み・縮小、一括画像（fileToCompactDataURL / makeImageCell）
 *  10. 文字画像、印刷、各ボタンの割り当て
 * くわしくは docs/保守ガイド.md を見てください。
 */
(() => {
 /* ============================================================
  * 設定：よく変える値は、ここだけを直せば足ります
  * ============================================================ */
 const APP_VERSION = '1.0.0';                        /* 版数。上げるときは sw.js と index.html の ?v= も同じ数字に */
 const IMG_MAX = 1200;                            /* 画像の長辺の最大px（取り込み時に縮小） */
 const IMG_QUALITY = 0.85;                        /* 画像のJPEG品質（0〜1。上げるほどきれいで重い） */
 const IMG_DEFAULT_W = 95, IMG_DEFAULT_H = 65;    /* 画像を入れた時の初期サイズ(mm)。下端を親の下枠にそろえる */
 const PAPER_COLORS = {                           /* E/G型式 → 用紙の余白の色 */
  L4: '#4caf50',   /* 緑 */
  V6: '#3b82f6',   /* 青 */
  GD: '#e5484d',   /* 赤 */
  none: '#ffffff'  /* 白（未選択） */
 };

 const $ = id => document.getElementById(id);
 /* どこかで例外が出たら画面下に赤帯で表示（原因が分かるように） */
 function showError(msg) {
  const b = document.getElementById('errorBanner');
  if (!b) return;
  b.hidden = false;
  b.textContent = 'エラー: ' + msg;
 }
 window.addEventListener('error', e => showError((e.message || '不明') + (e.lineno ? ' (行' + e.lineno + ')' : '')));
 window.addEventListener('unhandledrejection', e => showError(String(e.reason)));
 const paper = $('paper'), stage = $('stage'), stageSizer = $('stageSizer'), stageWrap = $('stageWrap'), gridBg = $('gridBg'), popup = $('contextPopup');
 const mm = 3.78;
 const sizes = { A4: [210, 297], B5: [182, 257] };
 let cells = [], selected = null, nextId = 1, drag = null, textImageEditId = null, currentScale = 1, focusedParentId = null, cellTouchedAt = 0;
 const fields = ['w', 'h', 'bg', 'fontSize', 'lockRatio', 'cellText', 'textColor', 'qty'];
 const get = id => $(id).value;
 const set = (id, v) => $(id).value = v;
 const selectedCell = () => cells.find(c => c.id === selected);

 /* 操作対象の親：親選択中ならそれ自身、子・画像選択中ならその持ち主の親 */
 const targetParent = () => {
  const c = selectedCell();
  if (!c) return null;
  if (c.kind === 'parent') return c;
  return c.parentId ? (cells.find(p => p.id === c.parentId) || null) : null;
 };

 /* 全マスの枠線を1本のパスにまとめて描く（重なっても・隣り合っても1本線になる） */
 function drawBorders() {
  const paths = { parent: '', free: '', image: '', child: '' };
  for (const c of cells) {
   if (c.type === 'textImage') continue;
   const key = c.kind === 'parent' ? (c.free ? 'free' : 'parent') : c.kind === 'child' ? 'child' : 'image';
   const p = c.parentId ? cells.find(q => q.id === c.parentId) : null;
   const x = (c.x + (p ? p.x : 0)) * mm, y = (c.y + (p ? p.y : 0)) * mm;
   const w = c.w * mm, h = c.h * mm;
   paths[key] += 'M' + x + ' ' + y + 'h' + w + 'v' + h + 'h' + (-w) + 'z';
  }
  for (const k in paths) {
   const el = document.getElementById('borderPath-' + k);
   if (el) el.setAttribute('d', paths[k]);
  }
 }

 function dims() {
  let [w, h] = sizes[get('paperSize')] || sizes.A4;
  if (get('orientation') === 'landscape') [w, h] = [h, w];
  return [w, h];
 }

 function stagePixelDims() {
  const [w, h] = dims();
  return { rawW: Math.max(100, w * mm), rawH: Math.max(100, h * mm) };
 }

 function boardBounds() {
  const [pw, ph] = dims();
  return { x: 0, y: ph * 0.10, w: pw, h: ph * 0.90 };
 }

 /* 縦・横どちらの用紙でも等間隔の定位置グリッドを算出（横: 3列×2行 / 縦: 2列×3行） */
 function getParentGridSlot(slotIndex) {
  const board = boardBounds();
  const isLandscape = get('orientation') === 'landscape';
  const cols = isLandscape ? 3 : 2;
  const rows = isLandscape ? 2 : 3;
  const gapX = 5;
  const gapY = 5;
  const floor5 = v => Math.floor(v / 5) * 5;
  const cellW = Math.max(20, floor5((board.w - gapX * (cols + 1)) / cols));
  const cellH = Math.max(20, floor5((board.h - gapY * (rows + 1)) / rows));
  const offsetX = (board.w - (cols * cellW + gapX * (cols - 1))) / 2;
  const offsetY = (board.h - (rows * cellH + gapY * (rows - 1))) / 2;

  const pageCapacity = cols * rows;
  const localIdx = slotIndex % pageCapacity;
  const pageOffset = Math.floor(slotIndex / pageCapacity) * 3;
  const col = localIdx % cols;
  const row = Math.floor(localIdx / cols);

  const x = Math.round((board.x + offsetX + col * (cellW + gapX) + pageOffset) * 10) / 10;
  const y = Math.round((board.y + offsetY + row * (cellH + gapY) + pageOffset) * 10) / 10;
  return { x, y, w: cellW, h: cellH };
 }

 function relayoutParentsToGrid() {
  const parents = cells.filter(isSlotted);
  parents.forEach((p, idx) => {
   if (p.free && p.moved) { p.slotIndex = idx; return; } /* 動かしたフリーマスは、番号だけ持ち、位置はそのまま */
   const oldW = p.w || 1;
   const oldH = p.h || 1;
   const slot = getParentGridSlot(idx);
   const scaleX = slot.w / oldW;
   const scaleY = slot.h / oldH;

   p.slotIndex = idx;
   p.x = slot.x;
   p.y = slot.y;
   p.w = slot.w;
   p.h = slot.h;

   descendants(p.id).forEach(ch => {
    ch.x = Math.round(ch.x * scaleX * 10) / 10;
    ch.y = Math.round(ch.y * scaleY * 10) / 10;
    ch.w = Math.max(5, Math.round(ch.w * scaleX * 10) / 10);
    ch.h = Math.max(5, Math.round(ch.h * scaleY * 10) / 10);
    ch.x = Math.max(0, Math.min(ch.x, p.w - ch.w));
    ch.y = Math.max(0, Math.min(ch.y, p.h - ch.h));
   });
  });
 }

 function applyScale(scale, centerTarget = null) {
  const { rawW, rawH } = stagePixelDims();
  stage.style.width = rawW + 'px';
  stage.style.height = rawH + 'px';

  const safeScale = Number.isFinite(scale) && scale > 0 ? Math.max(0.1, Math.min(3, scale)) : 0.5;
  currentScale = safeScale;

  const scaledW = rawW * currentScale;
  const scaledH = rawH * currentScale;
  stageSizer.style.width = scaledW + 'px';
  stageSizer.style.height = scaledH + 'px';
  stage.style.transform = 'scale(' + currentScale + ')';
  stage.style.margin = '0';

  requestAnimationFrame(() => {
   if (centerTarget) {
    const cx = (centerTarget.x + centerTarget.w / 2) * mm * currentScale;
    const cy = (centerTarget.y + centerTarget.h / 2) * mm * currentScale;
    stageWrap.scrollLeft = Math.max(0, stageSizer.offsetLeft + cx - stageWrap.clientWidth / 2);
    stageWrap.scrollTop = Math.max(0, stageSizer.offsetTop + cy - stageWrap.clientHeight / 2);
   } else {
    stageWrap.scrollLeft = 0;
    stageWrap.scrollTop = 0;
   }
   positionPopup();
  });
 }

 /* 表示領域のサイズ。レイアウト未確定で0や極小が返ったら画面サイズで代用 */
 function wrapSize() {
  let w = stageWrap.clientWidth, h = stageWrap.clientHeight;
  if (!(w >= 120)) w = window.innerWidth || 390;
  if (!(h >= 120)) h = (window.innerHeight || 700) - 100;
  return { w, h };
 }

 function fitStage() {
  focusedParentId = null;
  const { rawW, rawH } = stagePixelDims();
  const { w: wrapW, h: wrapH } = wrapSize();
  const scaleW = (wrapW - 32) / rawW;
  const scaleH = (wrapH - 44) / rawH;
  const s = Math.max(0.1, Math.min(1, scaleW, scaleH));
  applyScale(s, null);
 }

 function focusParentCell(parentCell) {
  if (!parentCell || parentCell.kind !== 'parent') return;
  focusedParentId = parentCell.id;
  const { w: wrapW, h: wrapH } = wrapSize();
  const availW = Math.max(120, wrapW - 36);
  const availH = Math.max(120, wrapH - 130);
  const cellW = Math.max(20, parentCell.w * mm);
  const cellH = Math.max(20, parentCell.h * mm);
  const s = Math.max(0.35, Math.min(2.5, availW / cellW, availH / cellH));
  applyScale(s, parentCell);
 }

 function paperSetup() {
  const [w, h] = dims();
  const { rawW, rawH } = stagePixelDims();
  stage.style.width = rawW + 'px';
  stage.style.height = rawH + 'px';
  $('paperLabel').textContent = `${get('paperSize')}・${get('orientation') === 'portrait' ? '縦' : '横'}（${w}×${h}mm）`;
  $('sheetHeader').style.height = '10%';
  relayoutParentsToGrid();
  cells.filter(c => c.free).forEach(c => {
   c.x = Math.max(0, Math.min(c.x, w - c.w));
   c.y = Math.max(0, Math.min(c.y, h - c.h));
  });
  render();
  fitStage();
 }

 function snap(v) { return $('gridToggle').checked ? Math.round(v / 5) * 5 : v; }

 function findEmptySpotInParent(parent, w, h) {
  const cw = Math.min(w, parent.w);
  const ch = Math.min(h, parent.h);
  const maxX = Math.max(0, parent.w - cw);
  const maxY = Math.max(0, parent.h - ch);
  const step = $('gridToggle').checked ? 5 : 2.5;
  const siblings = cells.filter(c => c.parentId === parent.id);

  const overlaps = (x, y) => siblings.some(s =>
   x < s.x + s.w && x + cw > s.x && y < s.y + s.h && y + ch > s.y
  );

  for (let y = 0; y <= maxY + 0.001; y += step) {
   for (let x = 0; x <= maxX + 0.001; x += step) {
    const rx = Math.min(maxX, Math.round(x * 10) / 10);
    const ry = Math.min(maxY, Math.round(y * 10) / 10);
    if (!overlaps(rx, ry)) {
     return { x: rx, y: ry, w: cw, h: ch };
    }
   }
  }
  return { x: 0, y: 0, w: cw, h: ch };
 }

 /* 定位置の番号を持つ枠：親と、「定位置から出発した」フリーマス（保存データの古いフリーマスは含めない） */
 const isSlotted = c => c.kind === 'parent' && (!c.free || c.slotted);

 function nextAvailableParentSlotIndex() {
  const used = new Set(cells.filter(c => isSlotted(c) && typeof c.slotIndex === 'number').map(c => c.slotIndex));
  let idx = 0;
  while (used.has(idx)) idx++;
  return idx;
 }

 function addCell(kind, parentId = null) {
  const c = {
   id: nextId++, kind, parentId,
   x: 5, y: 5, w: 20, h: 15,
   text: kind === 'parent' ? '親' : '子',
   type: 'text', bg: '#ffffff', textColor: '#111111', fontSize: kind === 'child' ? 28 : 20
  };
  if (kind === 'parent') {
   const slotIdx = nextAvailableParentSlotIndex();
   const slot = getParentGridSlot(slotIdx);
   c.slotIndex = slotIdx;
   c.x = slot.x; c.y = slot.y; c.w = slot.w; c.h = slot.h;
  }
  if (parentId) {
   const p = cells.find(x => x.id === parentId);
   if (!p) return null;
   const spot = findEmptySpotInParent(p, c.w, c.h);
   c.x = spot.x; c.y = spot.y; c.w = spot.w; c.h = spot.h;
  }
  cells.push(c);
  selected = c.id;
  render();
  syncPanel();
  if (kind === 'parent') focusParentCell(c);
  return c;
 }

 function addParentTemplate(format) {
  const parent = addCell('parent');
  if (!parent) return;
  parent.format = format;
  const childH = Math.min(15, Math.max(8, Math.round(parent.h * 0.22 * 10) / 10));
  const specs = format === 'assembly'
   ? [
      { x: 0, w: Math.round(parent.w * (2 / 9) * 10) / 10 },
      { x: Math.round(parent.w * (2 / 9) * 10) / 10, w: Math.round(parent.w * (2 / 9) * 10) / 10 },
      { x: Math.round(parent.w * (4 / 9) * 10) / 10, w: Math.round(parent.w * (3 / 9) * 10) / 10 },
      { x: Math.round(parent.w * (7 / 9) * 10) / 10, w: Math.max(5, Math.round((parent.w - parent.w * (7 / 9)) * 10) / 10) }
     ]
   : [
      { x: 0, w: Math.round(parent.w * (2 / 9) * 10) / 10 },
      { x: Math.round(parent.w * (2 / 9) * 10) / 10, w: Math.round(parent.w * (2 / 9) * 10) / 10 }
     ];
  specs.forEach(spec => cells.push({
   id: nextId++, kind: 'child', parentId: parent.id,
   x: spec.x, y: 0, w: spec.w, h: childH,
   text: '子', type: 'text', bg: '#ffffff', textColor: '#111111', fontSize: 28
  }));
  selected = parent.id;
  render();
  syncPanel();
  focusParentCell(parent);
 }

 /* ---- カラー設定：用紙の余白（マスの外側）の色 ---- */
 let paperColorKey = 'none';
 function applyPaperColor() {
  const col = PAPER_COLORS[paperColorKey] || '#ffffff';
  paper.style.background = col;
  stage.style.background = col;
 }

 /* ---- フリーマス：用紙のどこにでも置ける・大きさも自由な枠。中に子・画像・文字画像を自由に配置 ---- */
 function addFreeCell() {
  /* 親と同じルール：次の空き位置に、親と同じ大きさで置く。動かす・大きさを変えると、定位置から外れる */
  const slotIdx = nextAvailableParentSlotIndex();
  const slot = getParentGridSlot(slotIdx);
  const c = {
   id: nextId++, kind: 'parent', free: true, slotted: true, moved: false, slotIndex: slotIdx, parentId: null, format: 'free',
   x: slot.x, y: slot.y, w: slot.w, h: slot.h,
   text: '', type: 'text', bg: '#ffffff', textColor: '#111111', fontSize: 28
  };
  cells.push(c);
  selected = c.id;
  render();
  syncPanel();
  focusParentCell(c);
 }

 function descendants(id) { return cells.filter(c => c.parentId === id); }

 function makeTextImage(text, color, size, clearBg = true, bg = '#ffffff') {
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = `bold ${size}px sans-serif`;
  const width = Math.max(20, Math.ceil(measure.measureText(text).width + 24));
  const height = Math.max(30, Math.ceil(size * 1.8));
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!clearBg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, width, height); }
  ctx.font = `bold ${size}px sans-serif`;
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  let x = 12;
  for (const ch of text) {
   const cw = ctx.measureText(ch).width;
   if (ch === '□') { const side = size * .68; ctx.fillRect(x + (cw - side) / 2, (height - side) / 2, side, side); }
   else if (ch === '○') { const r = size * .36; ctx.beginPath(); ctx.arc(x + cw / 2, height / 2, r, 0, Math.PI * 2); ctx.fill(); }
   else { ctx.fillText(ch, x, height / 2); }
   x += cw;
  }
  return canvas.toDataURL('image/png');
 }

 function updateContextPopup() {
  const c = selectedCell();
  if (!c || drag) {
   popup.hidden = true;
   return;
  }
  let html = '';
  if (c.kind === 'parent') {
   html = `
    <span class="badge">${c.free ? 'フリーマス' : '親'}</span>
    ${c.free ? '<button type="button" data-act="zoom">ズーム</button>' : ''}
    <button type="button" class="primary" data-act="addChild">＋子</button>
    <button type="button" data-act="addImg">＋画像</button>
    <button type="button" data-act="addTxtImg">＋文字画像</button>
    <button type="button" data-act="edit">編集</button>
    <button type="button" data-act="dup">複製</button>
    <button type="button" class="danger" data-act="del">削除</button>
   `;
  } else if (c.kind === 'child') {
   html = `
    <span class="badge">子</span>
    <button type="button" data-act="toParent">↑親</button>
    <button type="button" class="primary" data-act="edit">文字・サイズ編集</button>
    <button type="button" data-act="dup">複製</button>
    <button type="button" class="danger" data-act="del">削除</button>
   `;
  } else {
   const isTextImg = c.type === 'textImage';
   html = `
    <span class="badge">${isTextImg ? '文字画像' : '画像'}</span>
    <button type="button" data-act="toParent">↑親</button>
    ${isTextImg
      ? `<button type="button" class="primary" data-act="editTextImg">文言・色編集</button>`
      : `<button type="button" data-act="rotL">↺90°</button><button type="button" data-act="rotR">↻90°</button>`}
    <button type="button" data-act="edit">サイズ・色編集</button>
    <button type="button" data-act="dup">複製</button>
    <button type="button" class="danger" data-act="del">削除</button>
   `;
  }
  popup.innerHTML = html;
  popup.hidden = false;
  positionPopup();
 }

 function positionPopup() {
  const c = selectedCell();
  if (!c || popup.hidden) return;
  const el = paper.querySelector(`.cell[data-id="${c.id}"]`);
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const popRect = popup.getBoundingClientRect();
  const margin = 8;
  const topLimit = (document.querySelector('header').offsetHeight || 46) + 8;
  const bottomLimit = window.innerHeight - ((document.querySelector('.bottom-bar').offsetHeight || 54) + 10);

  let left = rect.left + rect.width / 2 - popRect.width / 2;
  left = Math.max(margin, Math.min(window.innerWidth - popRect.width - margin, left));

  let top = rect.top - popRect.height - margin;
  if (top < topLimit) {
   top = rect.bottom + margin;
  }
  if (top + popRect.height > bottomLimit) {
   top = Math.max(topLimit, Math.min(bottomLimit - popRect.height, topLimit));
  }

  popup.style.left = left + 'px';
  popup.style.top = top + 'px';
 }

 popup.addEventListener('click', e => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const c = selectedCell();
  if (!c) return;
  const act = btn.dataset.act;

  const tp = targetParent();
  if (act === 'toParent') { if (tp) { selected = tp.id; render(); syncPanel(); focusParentCell(tp); } }
  else if (act === 'zoom') { if (tp) focusParentCell(tp); }
  else if (act === 'addChild') { if (tp) addCell('child', tp.id); }
  else if (act === 'addImg') $('imageFile').click();
  else if (act === 'addTxtImg') openTextImageDialog();
  else if (act === 'editTextImg') openTextImageDialog(c);
  else if (act === 'edit') { syncPanel(); $('editSheet').hidden = false; }
  else if (act === 'rotL') rotateSelectedImage(-90);
  else if (act === 'rotR') rotateSelectedImage(90);
  else if (act === 'dup') {
   if (c.kind === 'parent' && c.free) {
    const copy = { ...c, id: nextId++, x: c.x + 5, y: c.y + 5, moved: true, slotIndex: nextAvailableParentSlotIndex() };
    cells.push(copy);
    descendants(c.id).forEach(ch => cells.push({ ...ch, id: nextId++, parentId: copy.id }));
    selected = copy.id;
    render();
    syncPanel();
    focusParentCell(copy);
   } else if (c.kind === 'parent') {
    const slotIdx = nextAvailableParentSlotIndex();
    const slot = getParentGridSlot(slotIdx);
    const copy = { ...c, id: nextId++, slotIndex: slotIdx, x: slot.x, y: slot.y, w: slot.w, h: slot.h };
    cells.push(copy);
    descendants(c.id).forEach(ch => cells.push({ ...ch, id: nextId++, parentId: copy.id }));
    selected = copy.id;
    render();
    syncPanel();
    focusParentCell(copy);
   } else {
    const parent = c.parentId ? cells.find(p => p.id === c.parentId) : null;
    const spot = parent ? findEmptySpotInParent(parent, c.w, c.h) : { x: c.x + 10, y: c.y + 10, w: c.w, h: c.h };
    const copy = { ...c, id: nextId++, x: spot.x, y: spot.y, w: spot.w, h: spot.h };
    cells.push(copy);
    selected = copy.id;
    render();
    syncPanel();
   }
  } else if (act === 'del') {
   const wasParent = c.kind === 'parent';
   cells = cells.filter(x => x.id !== c.id && x.parentId !== c.id);
   selected = null;
   if (wasParent) relayoutParentsToGrid();
   render();
   syncPanel();
   fitStage();
  }
 });

 function render() {
  paper.querySelectorAll('.cell').forEach(e => e.remove());
  const layer = c => c.kind === 'parent' ? (c.free ? 10 : 1) : c.kind === 'child' ? 30 : (c.type === 'textImage' ? 40 : 20);
  const sorted = [...cells].sort((a, b) => layer(a) - layer(b));

  for (const c of sorted) {
   const cls = c.kind === 'parent' ? (c.free ? 'parent free' : 'parent') : c.kind === 'child' ? 'child' : (c.type === 'textImage' ? 'text-image' : 'image-object');
   const el = document.createElement('div');
   el.className = 'cell ' + cls + (c.id === selected ? ' selected' : '');
   el.dataset.id = c.id;

   const parent = c.parentId ? cells.find(p => p.id === c.parentId) : null;
   let x = c.x, y = c.y;
   if (parent) { x += parent.x; y += parent.y; }

   el.style.left = x * mm + 'px';
   el.style.top = y * mm + 'px';
   el.style.width = c.w * mm + 'px';
   el.style.height = c.h * mm + 'px';
   el.style.background = c.type === 'textImage' ? 'transparent' : c.bg;
   el.style.zIndex = String(layer(c));

   const content = document.createElement('div');
   content.className = 'cell-content';
   content.style.fontSize = c.fontSize + 'px';
   content.style.color = c.textColor || '#111111';

   if (c.contentData) {
    const img = document.createElement('img');
    img.src = c.contentData;
    img.alt = c.text || '挿入画像';
    const rot = ((c.rotation || 0) % 360 + 360) % 360;
    if (rot % 180) {
     img.style.position = 'absolute';
     img.style.left = '50%';
     img.style.top = '50%';
     img.style.width = (c.h / c.w * 100) + '%';
     img.style.height = (c.w / c.h * 100) + '%';
     img.style.transform = 'translate(-50%,-50%) rotate(' + rot + 'deg)';
     img.style.objectFit = 'contain';
    } else if (rot) {
     img.style.transform = 'rotate(' + rot + 'deg)';
    }
    content.style.position = 'relative';
    content.appendChild(img);
   } else {
    content.textContent = (c.kind === 'child' && c.qty)
     ? (c.text ? c.text + ' ' : '') + 'x ' + c.qty
     : (c.text || (c.kind === 'child' ? '子' : (c.free ? '' : '親')));
   }
   el.appendChild(content);

   if (c.id === selected && (c.kind !== 'parent' || c.free)) {
    ['nw', 'ne', 'sw', 'se'].forEach(pos => {
     const h = document.createElement('i');
     h.className = 'handle ' + pos;
     h.dataset.handle = pos;
     el.appendChild(h);
    });
   }

   el.addEventListener('pointerdown', pointerDown);
   paper.appendChild(el);
  }
  gridBg.hidden = !$('gridView').checked;
  drawBorders();
  updateContextPopup();
 }

 function syncPanel() {
  const c = selectedCell();
  if (!c) { $('imageRotateControls').hidden = true; return; }
  const isImg = c.kind === 'image';
  const isParent = c.kind === 'parent';
  const isFree = !!c.free;
  $('imageRotateControls').hidden = !(isImg && !!c.contentData);
  $('textFieldWrap').hidden = isImg || isFree;
  $('qtyFieldWrap').hidden = c.kind !== 'child';
  $('qty').value = String(c.qty || 0);
  $('fontSizeFieldWrap').hidden = isImg || isFree;
  $('w').readOnly = isParent && !isFree;
  $('h').readOnly = isParent && !isFree;
  $('editSheetTitle').textContent = (isFree ? 'フリーマス' : isParent ? '親' : c.kind === 'child' ? '子' : (c.type === 'textImage' ? '文字画像' : '画像')) + 'の編集';
  set('kindLabel', isFree ? 'フリーマス（自由配置）' : isParent ? '親（定位置グリッド・' + (c.format === 'assembly' ? '部品＋ボルト・ナット' : '部品単品') + '）' : c.kind === 'child' ? '子' : c.type === 'textImage' ? '文字画像' : '画像');
  set('w', Math.round(c.w));
  set('h', Math.round(c.h));
  set('bg', c.bg === 'transparent' ? '#ffffff' : c.bg);
  set('fontSize', c.fontSize);
  set('cellText', c.text || '');
  set('textColor', c.textColor || '#111111');
 }

 function updateFromPanel(e) {
  const c = selectedCell();
  if (!c) return;
  if (c.kind !== 'parent' || c.free) {
   const minSize = c.kind === 'child' ? 5 : 10;
   const nw = Math.max(minSize, +get('w') || minSize), nh = Math.max(minSize, +get('h') || minSize);
   if (c.free && (nw !== c.w || nh !== c.h)) c.moved = true;
   c.w = nw;
   c.h = nh;
  }
  if (c.bg !== 'transparent' || (e && e.target && e.target.id === 'bg')) c.bg = get('bg');
  c.fontSize = +get('fontSize') || 16;
  c.text = get('cellText');
  if (c.kind === 'child') c.qty = +get('qty') || 0;
  c.textColor = get('textColor');
  if (c.type === 'textImage') c.contentData = makeTextImage(c.text, c.textColor, c.fontSize, c.bg === 'transparent', c.textImageBg || '#ffffff');
  if (c.parentId) {
   const p = cells.find(p => p.id === c.parentId);
   if (p) {
    c.x = Math.max(0, Math.min(c.x, p.w - c.w));
    c.y = Math.max(0, Math.min(c.y, p.h - c.h));
   }
  }
  render();
 }

 /* ---- 指の管理：1本＝マス操作／スクロール、2本＝用紙の拡大縮小 ---- */
 const pointers = new Map();
 let pinch = null, pan = null;
 const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) || 1;

 function placeCellEl(c) {
  const el = paper.querySelector(`.cell[data-id="${c.id}"]`);
  if (!el) return;
  const parent = c.parentId ? cells.find(p => p.id === c.parentId) : null;
  el.style.left = (c.x + (parent ? parent.x : 0)) * mm + 'px';
  el.style.top = (c.y + (parent ? parent.y : 0)) * mm + 'px';
  el.style.width = c.w * mm + 'px';
  el.style.height = c.h * mm + 'px';
  drawBorders();
 }

 function cancelDrag() {
  if (!drag) return;
  const c = cells.find(x => x.id === drag.id);
  if (c) {
   Object.assign(c, drag.orig);
   placeCellEl(c); /* 指が触れているマスの部品を作り直さず、位置だけ戻す */
   if (c.kind === 'parent') descendants(c.id).forEach(placeCellEl);
  }
  drag = null;
 }

 /* 指の中心点を動かさないまま倍率だけ変える */
 function zoomAt(s, mx, my) {
  s = Math.max(0.1, Math.min(3, s));
  const r = stageWrap.getBoundingClientRect();
  const px = (stageWrap.scrollLeft + mx - r.left - stageSizer.offsetLeft) / currentScale;
  const py = (stageWrap.scrollTop + my - r.top - stageSizer.offsetTop) / currentScale;
  const { rawW, rawH } = stagePixelDims();
  currentScale = s;
  stageSizer.style.width = rawW * s + 'px';
  stageSizer.style.height = rawH * s + 'px';
  stage.style.transform = 'scale(' + s + ')';
  stageWrap.scrollLeft = stageSizer.offsetLeft + px * s - (mx - r.left);
  stageWrap.scrollTop = stageSizer.offsetTop + py * s - (my - r.top);
 }

 function startPinch() {
  cancelDrag();
  pan = null;
  focusedParentId = null;
  const [a, b] = [...pointers.values()];
  pinch = { d0: dist(a, b), s0: currentScale };
  popup.hidden = true;
 }

 function tapSelect(id) {
  const c = cells.find(x => x.id === id);
  if (!c) return;
  const was = selected === id;
  selected = id;
  render();
  syncPanel();
  if (c.kind === 'parent' && (!was || focusedParentId !== id)) focusParentCell(c);
 }

 /* 子・画像：押したらすぐ選択してドラッグ開始 */
 function markSelected(id) {
  paper.querySelectorAll('.cell.selected').forEach(el => {
   el.classList.remove('selected');
   el.querySelectorAll('.handle').forEach(h => h.remove());
  });
  const c = cells.find(x => x.id === id);
  const el = paper.querySelector(`.cell[data-id="${id}"]`);
  if (!c || !el) return;
  el.classList.add('selected');
  if (c.kind !== 'parent' || c.free) {
   ['nw', 'ne', 'sw', 'se'].forEach(pos => {
    const h = document.createElement('i');
    h.className = 'handle ' + pos;
    h.dataset.handle = pos;
    el.appendChild(h);
   });
  }
 }

 function pointerDown(e) {
  if (zoomEscape || pointers.size >= 2) return;
  const id = +e.currentTarget.dataset.id, c = cells.find(c => c.id === id);
  if (!c || (c.kind === 'parent' && !c.free)) return; /* 親は「タップ」で選択 */
  const changed = selected !== id;
  selected = id;
  drag = {
   id, pid: e.pointerId, handle: e.target.dataset.handle || null,
   scale: currentScale || 1,
   startX: e.clientX, startY: e.clientY,
   orig: { x: c.x, y: c.y, w: c.w, h: c.h },
   parent: c.parentId ? cells.find(p => p.id === c.parentId) : null
  };
  popup.hidden = true;
  if (changed) { markSelected(id); syncPanel(); }
  e.preventDefault();
  e.stopPropagation();
 }

 function pointerMove(e) {
  if (!drag) return;
  const c = cells.find(c => c.id === drag.id);
  if (!c) return;
  const dx = (e.clientX - drag.startX) / (mm * drag.scale);
  const dy = (e.clientY - drag.startY) / (mm * drag.scale);
  const o = drag.orig;

  if (!drag.handle) {
   c.x = snap(o.x + dx);
   c.y = snap(o.y + dy);
  } else {
   let x = o.x, y = o.y, w = o.w, h = o.h;
   const k = drag.handle;
   const minSize = c.kind === 'child' ? 5 : 10;
   if (k.includes('e')) w = Math.max(minSize, o.w + dx);
   if (k.includes('s')) h = Math.max(minSize, o.h + dy);
   if (k.includes('w')) { w = Math.max(minSize, o.w - dx); x = o.x + (o.w - w); }
   if (k.includes('n')) { h = Math.max(minSize, o.h - dy); y = o.y + (o.h - h); }
   if ($('lockRatio').checked) {
    const ratio = o.w / o.h;
    if (Math.abs(dx) > Math.abs(dy)) h = w / ratio; else w = h * ratio;
   }
   c.x = snap(x); c.y = snap(y); c.w = snap(w); c.h = snap(h);
  }
  if (drag.parent) {
   c.x = Math.max(0, Math.min(c.x, drag.parent.w - c.w));
   c.y = Math.max(0, Math.min(c.y, drag.parent.h - c.h));
  } else if (c.free) {
   const [pw, ph] = dims();
   c.x = Math.max(0, Math.min(c.x, pw - c.w));
   c.y = Math.max(0, Math.min(c.y, ph - c.h));
   c.moved = true;
  }
  placeCellEl(c);
  if (c.free) descendants(c.id).forEach(placeCellEl); /* 動かしている間は対象マスの位置だけ更新（全再描画しない） */
 }

 function pointerUp() {
  const dc = drag ? cells.find(x => x.id === drag.id) : null;
  if (dc && dc.free) {
   /* 枠を小さくした時、中身が枠からはみ出さないよう収める */
   descendants(dc.id).forEach(ch => {
    ch.w = Math.min(ch.w, dc.w); ch.h = Math.min(ch.h, dc.h);
    ch.x = Math.max(0, Math.min(ch.x, dc.w - ch.w));
    ch.y = Math.max(0, Math.min(ch.y, dc.h - ch.h));
   });
  }
  drag = null;
  render();
  syncPanel();
 }

 /* 用紙エリアの指の動きを一括で見る（キャプチャ段階） */
 stageWrap.addEventListener('pointerdown', e => {
  if (zoomEscape) return;
  if (e.isPrimary) { pointers.clear(); pinch = null; pan = null; drag = null; }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) { startPinch(); return; }
  if (pointers.size > 2) return;
  const t = e.target;
  if (t.closest && t.closest('input,select,button,label')) return;
  const cellEl = t.closest ? t.closest('.cell') : null;
  const c = cellEl ? cells.find(x => x.id === +cellEl.dataset.id) : null;
  if (c && (c.kind !== 'parent' || c.free)) return; /* 子・画像・フリーマスはドラッグ操作に任せる */
  const blank = !c && (t === paper || t === gridBg || t === stageWrap || t === stageSizer || t === stage);
  pan = { pid: e.pointerId, x0: e.clientX, y0: e.clientY, l0: stageWrap.scrollLeft, t0: stageWrap.scrollTop, moved: false, tapId: c ? c.id : null, blank };
 }, true);

 window.addEventListener('pointermove', e => {
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && pointers.size >= 2) {
   const [a, b] = [...pointers.values()];
   zoomAt(pinch.s0 * dist(a, b) / pinch.d0, (a.x + b.x) / 2, (a.y + b.y) / 2);
   return;
  }
  if (drag && e.pointerId === drag.pid) { pointerMove(e); return; }
  if (pan && e.pointerId === pan.pid) {
   const dx = e.clientX - pan.x0, dy = e.clientY - pan.y0;
   if (!pan.moved) {
    if (Math.hypot(dx, dy) < 8) return;
    pan.moved = true;
    popup.hidden = true;
   }
   stageWrap.scrollLeft = pan.l0 - dx;
   stageWrap.scrollTop = pan.t0 - dy;
  }
 });

 function onPointerEnd(e) {
  pointers.delete(e.pointerId);
  if (pinch) {
   if (pointers.size < 2) { pinch = null; updateContextPopup(); }
   return;
  }
  if (drag && e.pointerId === drag.pid) { pointerUp(); return; }
  if (pan && e.pointerId === pan.pid) {
   const p = pan;
   pan = null;
   if (p.moved) { updateContextPopup(); return; }
   if (e.type !== 'pointerup') return;
   if (p.tapId) tapSelect(p.tapId);
   else if (p.blank) { selected = null; render(); syncPanel(); fitStage(); }
  }
 }
 window.addEventListener('pointerup', onPointerEnd);
 window.addEventListener('pointercancel', onPointerEnd);
 window.addEventListener('blur', () => { pointers.clear(); pinch = null; pan = null; cancelDrag(); });

 /* キーボードや各種バーの出し入れで画面位置がズレたら元に戻す */
 const blurActive = () => { const a = document.activeElement; if (a && a !== document.body && a.blur) a.blur(); };
 let lastEditAt = 0, healCount = 0, lastHealAt = 0;
 document.addEventListener('focusin', () => { lastEditAt = Date.now(); });
 document.addEventListener('focusout', () => { lastEditAt = Date.now(); });
 const isEditing = () => { const a = document.activeElement; return !!a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName); };
 const healViewport = () => { if (isEditing()) return; if (window.scrollX || window.scrollY) window.scrollTo(0, 0); };
 window.addEventListener('scroll', healViewport, { passive: true });
 document.addEventListener('focusout', () => setTimeout(healViewport, 150));
 if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', healViewport);
  window.visualViewport.addEventListener('scroll', healViewport);
 }

 /* ブラウザ側のページ拡大縮小（このアプリの拡大縮小とは別物）が起きたら、自動で元に戻す */
 let zoomEscape = false, zoomedSince = 0, autoHealTries = 0;
 const zoomBanner = document.getElementById('zoomBanner');
 const zoomBannerReset = document.getElementById('zoomBannerReset');
 const metaEl = document.querySelector('meta[name=viewport]');
 const META_LOCKED = metaEl ? metaEl.getAttribute('content') : '';
 const META_FREE = 'width=device-width,initial-scale=1,minimum-scale=1,maximum-scale=5,viewport-fit=cover';
 const currentMeta = () => (zoomEscape ? META_FREE : META_LOCKED);

 /* ブラウザ側のページ拡大縮小（このアプリの用紙の拡大縮小とは別物）が起きたら、元に戻す */
 const pageNeedsHeal = () => !!window.visualViewport && Math.abs(window.visualViewport.scale - 1) > 0.02;
 function resetPageZoom() {
  if (!metaEl) return;
  healCount++;
  lastHealAt = Date.now();
  metaEl.setAttribute('content', 'width=device-width,initial-scale=1,minimum-scale=0.99,maximum-scale=1.01,viewport-fit=cover');
  setTimeout(() => { metaEl.setAttribute('content', currentMeta()); window.scrollTo(0, 0); }, 80);
 }
 /* 拡大中でも見える位置に、案内の帯を出す（画面の固定表示は、拡大すると画面外へ出てしまうため） */
 function placeZoomBanner() {
  const vv = window.visualViewport;
  if (!vv || zoomBanner.hidden) return;
  zoomBanner.style.width = (vv.width * vv.scale) + 'px';
  zoomBanner.style.transform = 'translate(' + vv.offsetLeft + 'px,' + vv.offsetTop + 'px) scale(' + (1 / vv.scale) + ')';
 }
 function enterZoomEscape() {
  if (zoomEscape) return;
  zoomEscape = true;
  document.documentElement.classList.add('zoom-escape');
  if (metaEl) metaEl.setAttribute('content', META_FREE); /* つまんで戻せるよう、拡大縮小を許可 */
  pointers.clear(); pinch = null; pan = null; drag = null;
  zoomBanner.hidden = false;
  placeZoomBanner();
 }
 function leaveZoomEscape() {
  if (!zoomEscape) return;
  zoomEscape = false;
  document.documentElement.classList.remove('zoom-escape');
  if (metaEl) metaEl.setAttribute('content', META_LOCKED);
  zoomBanner.hidden = true;
  window.scrollTo(0, 0);
  if (!focusedParentId) fitStage();
 }
 function checkZoom() {
  const vv = window.visualViewport;
  if (!vv) return;
  if (Math.abs(vv.scale - 1) > 0.02) {
   if (!zoomedSince) zoomedSince = Date.now();
   if (!zoomEscape) {
    if (!isEditing() && autoHealTries < 2 && Date.now() - lastHealAt > 600) { autoHealTries++; resetPageZoom(); } /* まず自動で戻してみる */
    if (Date.now() - zoomedSince > 900) enterZoomEscape(); /* 戻らなければ、手でつまんで戻せる状態にする */
   }
   placeZoomBanner();
  } else {
   zoomedSince = 0; autoHealTries = 0;
   if (zoomEscape) leaveZoomEscape();
  }
 }
 let healTimer = null;
 const scheduleHeal = () => { clearTimeout(healTimer); healTimer = setTimeout(checkZoom, 300); };
 if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', () => { placeZoomBanner(); scheduleHeal(); });
  window.visualViewport.addEventListener('scroll', () => { placeZoomBanner(); scheduleHeal(); });
 }
 setInterval(checkZoom, 1000);
 zoomBannerReset.onclick = () => { autoHealTries = 0; resetPageZoom(); };
 $('appVersion').textContent = 'バージョン ' + APP_VERSION;

 /* キーボードの高さ(--kb)と、見えてる高さ(--vvh)を測って、編集画面に伝える */
 const rootEl = document.documentElement;
 function updateKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  const raw = vv.scale > 1.02 ? 0 : Math.round(window.innerHeight - vv.height - vv.offsetTop);
  rootEl.style.setProperty('--kb', (raw > 80 ? raw : 0) + 'px');
  rootEl.style.setProperty('--vvh', Math.round(vv.height) + 'px');
 }
 if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', updateKeyboard);
  window.visualViewport.addEventListener('scroll', updateKeyboard);
  updateKeyboard();
 }
 /* 入力欄をタップしたら、キーボードが出きった頃に、その欄が見える位置までスクロール */
 document.addEventListener('focusin', e => {
  const t = e.target;
  if (!t.closest || !t.closest('.bottom-sheet') || !/^(INPUT|TEXTAREA)$/.test(t.tagName)) return;
  setTimeout(() => { try { t.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (err) {} }, 350);
 });

 /* 診断表示：URL末尾に #debug を付けて開くと、左下に状態が出る */
 const dbgEl = document.createElement('div');
 dbgEl.style.cssText = 'position:fixed;left:4px;bottom:calc(64px + env(safe-area-inset-bottom,0px));z-index:3000;background:rgba(0,0,0,.82);color:#7CFC7C;font:10px/1.35 monospace;padding:4px 6px;border-radius:6px;pointer-events:none;white-space:pre;max-width:96vw;overflow:hidden';
 dbgEl.hidden = true;
 document.body.appendChild(dbgEl);
 let dbgLast = '（まだタップなし）';
 const dsc = el => !el ? 'null' : el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).join('.') : '');
 function dbgRender() {
  const vv = window.visualViewport;
  dbgEl.textContent =
   'pointers=' + pointers.size + ' drag=' + (drag ? 'ON' : '-') + ' pinch=' + (pinch ? 'ON' : '-') + ' pan=' + (pan ? 'ON' : '-') + '\n' +
   'selected=' + selected + ' scale=' + (+currentScale).toFixed(2) + ' heal=' + healCount + ' v=' + APP_VERSION + (zoomEscape ? ' ZOOM!' : '') + '\n' +
   'inner=' + window.innerWidth + 'x' + window.innerHeight + ' scroll=' + window.scrollX + ',' + window.scrollY + '\n' +
   (vv ? 'vv scale=' + vv.scale.toFixed(2) + ' off=' + Math.round(vv.offsetLeft) + ',' + Math.round(vv.offsetTop) + ' size=' + Math.round(vv.width) + 'x' + Math.round(vv.height) : 'vv なし') + '\n' +
   dbgLast;
 }
 window.addEventListener('pointerdown', e => {
  if (dbgEl.hidden) return;
  const stack = (document.elementsFromPoint ? document.elementsFromPoint(e.clientX, e.clientY) : []).slice(0, 3).map(dsc).join(' > ');
  dbgLast = 'tap(' + Math.round(e.clientX) + ',' + Math.round(e.clientY) + ') 当たり: ' + dsc(e.target) + '\n重なり順: ' + stack;
  dbgRender();
 }, true);
 const dbgToggle = () => { dbgEl.hidden = !(/debug/.test(location.hash) || $('debugToggle').checked); if (!dbgEl.hidden) dbgRender(); };
 $('debugToggle').onchange = dbgToggle;
 $('forceUpdate').onclick = async () => {
  try {
   if ('serviceWorker' in navigator) {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map(r => r.unregister()));
   }
   if (window.caches) {
    const keys = await caches.keys();
    await Promise.all(keys.map(k => caches.delete(k)));
   }
  } catch (err) { /* 失敗しても再読み込みする */ }
  location.reload();
 };
 window.addEventListener('hashchange', dbgToggle);
 setInterval(() => { if (!dbgEl.hidden) dbgRender(); }, 500);
 dbgToggle();
 ['gesturestart', 'gesturechange', 'gestureend'].forEach(t => document.addEventListener(t, e => { if (!zoomEscape) e.preventDefault(); }, { passive: false }));

 /* ---- 長押しで、文字の選択・拡大鏡・画像メニューが出ないようにする（入力欄は除く） ---- */
 const isFormEl = t => !!(t && t.closest && t.closest('input,select,textarea,label,button'));
 document.addEventListener('contextmenu', e => { if (!isFormEl(e.target)) e.preventDefault(); });
 document.addEventListener('selectstart', e => { if (!isFormEl(e.target)) e.preventDefault(); });
 stageWrap.addEventListener('touchstart', e => { if (!zoomEscape && !isFormEl(e.target)) e.preventDefault(); }, { passive: false });
 document.addEventListener('selectionchange', () => {
  if (isEditing()) return;
  const sel = window.getSelection && window.getSelection();
  if (sel && sel.rangeCount && !sel.isCollapsed) sel.removeAllRanges();
 });
 /* 更新用の特別なURL（?fresh=1）で開いた後は、アドレスから目印を消す */
 if (/[?&]fresh=/.test(location.search)) { try { history.replaceState(null, '', location.pathname + location.hash); } catch (err) {} }

 function rotateSelectedImage(delta) {
  const c = selectedCell();
  if (!c || c.kind !== 'image' || !c.contentData) return;
  c.rotation = ((c.rotation || 0) + delta + 360) % 360;
  render();
  syncPanel();
 }

 function openTextImageDialog(c = null) {
  textImageEditId = c ? c.id : null;
  $('textImageValue').value = c ? (c.text || '') : '';
  $('textImageColor').value = c ? (c.textColor || '#111111') : '#111111';
  $('textImageSize').value = c ? (c.fontSize || 22) : 22;
  $('textImageClearBg').checked = !c || c.bg === 'transparent';
  $('textImageBg').value = c && c.textImageBg ? c.textImageBg : '#ffffff';
  $('textImageBgField').hidden = $('textImageClearBg').checked;
  $('textImageTitle').textContent = c ? '文字画像の編集' : '文字画像の作成';
  $('confirmTextImage').textContent = c ? '変更を反映' : '挿入';
  $('textImageDialog').hidden = false;
  if (!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches)) $('textImageValue').focus(); /* スマホは自動フォーカスしない */
 }

 $('addParent').onclick = () => { $('parentFormatDialog').hidden = false; };
 $('cancelParent').onclick = () => { $('parentFormatDialog').hidden = true; };
 $('confirmParent').onclick = () => {
  const fmt = get('parentFormat');
  $('parentFormatDialog').hidden = true;
  addParentTemplate(fmt);
 };

 fields.forEach(id => $(id).addEventListener('input', updateFromPanel));
 $('qty').addEventListener('change', updateFromPanel);

 $('addFree').onclick = () => { addFreeCell(); };
 /* E/G型式を選ぶと、余白の色が決まる（L4＝緑、V6＝青、GD＝赤、未選択＝白） */
 $('engineType').addEventListener('change', () => {
  paperColorKey = $('engineType').value;
  applyPaperColor();
 });

 /* ---- 保存（この端末のブラウザ内に保存：IndexedDB） ---- */
 const DB_NAME = 'genbutsu-tool', STORE = 'records';
 const HEADER_IDS = ['engineType', 'processName', 'ttValue', 'createdDate'];
 let currentRecordId = null, currentRecordName = '';
 const dbOpen = () => new Promise((resolve, reject) => {
  if (!window.indexedDB) { reject(new Error('この環境では保存機能が使えません')); return; }
  let r;
  try { r = indexedDB.open(DB_NAME, 1); } catch (err) { reject(err); return; }
  r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE, { keyPath: 'id' }); };
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error || new Error('保存領域を開けません'));
 });
 const dbRun = (mode, fn) => dbOpen().then(db => new Promise((resolve, reject) => {
  const tx = db.transaction(STORE, mode);
  const req = fn(tx.objectStore(STORE));
  tx.oncomplete = () => { db.close(); resolve(req ? req.result : undefined); };
  tx.onerror = () => { db.close(); reject(tx.error || new Error('保存に失敗しました')); };
  tx.onabort = () => { db.close(); reject(tx.error || new Error('保存が中断されました（容量不足の可能性）')); };
 }));
 const fmtTime = ts => new Date(ts).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
 const saveStatus = msg => { $('saveStatus').textContent = msg; };
 function defaultSaveName() {
  const code = $('engineType').value !== 'none' ? $('engineType').value + ' ' : '';
  const base = $('processName').value.trim() || '無題';
  return code + base + ' ' + fmtTime(Date.now());
 }
 function updateSaveButtons() { $('saveOverwrite').disabled = !currentRecordId; }

 function snapshot() {
  const header = {};
  HEADER_IDS.forEach(id => { header[id] = $(id).value; });
  return JSON.parse(JSON.stringify({
   paperSize: $('paperSize').value, orientation: $('orientation').value,
   colorKey: paperColorKey, gridToggle: $('gridToggle').checked,
   header, cells, nextId
  }));
 }
 function restoreSnapshot(data) {
  $('paperSize').value = data.paperSize;
  $('orientation').value = data.orientation;
  $('gridToggle').checked = !!data.gridToggle;
  HEADER_IDS.forEach(id => { if (id !== 'engineType' && data.header && data.header[id] !== undefined) $(id).value = data.header[id]; });
  /* E/G型式：新形式はヘッダーに保存。古い保存データは、車型記号・余白の色・E/G型式の文字から復元 */
  const hdr = data.header || {};
  const ok = v => v && v !== 'none' && PAPER_COLORS[v];
  const found = String(hdr.engineType || '').toUpperCase().match(/L4|V6|GD/);
  const code = ok(hdr.engineType) ? hdr.engineType : ok(hdr.vehicleCode) ? hdr.vehicleCode : ok(data.colorKey) ? data.colorKey : (found ? found[0] : 'none');
  $('engineType').value = code;
  paperColorKey = code;
  applyPaperColor();
  cells = Array.isArray(data.cells) ? data.cells : [];
  nextId = data.nextId || (cells.reduce((m, c) => Math.max(m, c.id), 0) + 1);
  selected = null; focusedParentId = null; drag = null;
  paperSetup();
 }

 async function renderSaveList() {
  const box = $('saveList');
  box.textContent = '';
  let list;
  try { list = await dbRun('readonly', s => s.getAll()); }
  catch (err) { saveStatus('この環境では保存・読み込みができません（' + (err && err.message ? err.message : err) + '）'); return; }
  list.sort((a, b) => b.savedAt - a.savedAt);
  if (!list.length) {
   const d = document.createElement('div');
   d.className = 'save-empty';
   d.textContent = '保存データはまだありません';
   box.appendChild(d);
   return;
  }
  list.forEach(rec => {
   const row = document.createElement('div');
   row.className = 'save-row';
   const info = document.createElement('div');
   info.className = 'save-info';
   const nm = document.createElement('strong');
   nm.textContent = rec.name;
   const tm = document.createElement('small');
   tm.textContent = fmtTime(rec.savedAt) + (rec.id === currentRecordId ? '　・　現在開いている保存' : '');
   info.appendChild(nm); info.appendChild(tm);
   const btns = document.createElement('div');
   btns.className = 'save-btns';
   const open = document.createElement('button');
   open.type = 'button'; open.textContent = '開く'; open.dataset.act = 'open'; open.dataset.id = rec.id;
   const del = document.createElement('button');
   del.type = 'button'; del.textContent = '削除'; del.className = 'danger'; del.dataset.act = 'del'; del.dataset.id = rec.id;
   btns.appendChild(open); btns.appendChild(del);
   row.appendChild(info); row.appendChild(btns);
   box.appendChild(row);
  });
 }

 async function doSave(overwrite) {
  const name = $('saveName').value.trim() || defaultSaveName();
  const rec = { id: (overwrite && currentRecordId) ? currentRecordId : 'r' + Date.now(), name, savedAt: Date.now(), data: snapshot() };
  try { await dbRun('readwrite', s => s.put(rec)); }
  catch (err) { saveStatus('保存できませんでした：' + (err && err.message ? err.message : err)); return; }
  currentRecordId = rec.id; currentRecordName = name;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  saveStatus('保存しました：' + name + '（' + fmtTime(rec.savedAt) + '）');
  updateSaveButtons();
  await renderSaveList();
 }

 $('saveBtn').onclick = () => {
  $('saveName').value = currentRecordId ? currentRecordName : defaultSaveName();
  saveStatus('');
  updateSaveButtons();
  $('saveDialog').hidden = false;
  renderSaveList();
 };
 $('saveNew').onclick = () => { doSave(false); };
 $('saveOverwrite').onclick = () => { doSave(true); };
 $('saveList').addEventListener('click', async e => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const id = b.dataset.id;
  try {
   if (b.dataset.act === 'open') {
    const rec = await dbRun('readonly', s => s.get(id));
    if (!rec) return;
    if (!confirm('「' + rec.name + '」を開きます。今の画面の内容は消えます。よろしいですか？')) return;
    restoreSnapshot(rec.data);
    currentRecordId = rec.id; currentRecordName = rec.name;
    $('saveDialog').hidden = true;
   } else if (b.dataset.act === 'del') {
    if (!confirm('この保存データを削除します。よろしいですか？')) return;
    await dbRun('readwrite', s => s.delete(id));
    if (id === currentRecordId) { currentRecordId = null; currentRecordName = ''; updateSaveButtons(); }
    saveStatus('削除しました');
    await renderSaveList();
   }
  } catch (err) {
   saveStatus('操作できませんでした：' + (err && err.message ? err.message : err));
  }
 });
 $('rotateLeft').onclick = () => rotateSelectedImage(-90);
 $('rotateRight').onclick = () => rotateSelectedImage(90);

 /* ---- 画像の取り込み：長辺1200pxに縮小し、JPEG(品質85%)で保存（容量削減） ---- */
 let toastTimer = null;
 function showToast(msg, ms) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => { t.hidden = true; }, ms);
 }
 function loadImageFile(file) {
  return new Promise((resolve, reject) => {
   const url = URL.createObjectURL(file);
   const img = new Image();
   img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
   img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('画像を読み込めません（' + (file.name || '名称不明') + '）')); };
   img.src = url;
  });
 }
 async function fileToCompactDataURL(file) {
  const img = await loadImageFile(file); /* 写真の向き(EXIF)は、ブラウザが読み込み時に反映する */
  const sw = img.naturalWidth, sh = img.naturalHeight;
  const k = Math.min(1, IMG_MAX / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#ffffff'; /* 透明部分は白（JPEGは透明を持てないため） */
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  const url = cv.toDataURL('image/jpeg', IMG_QUALITY);
  cv.width = 0; cv.height = 0; /* メモリを早めに解放 */
  return url;
 }
 /* 初期サイズは設定（IMG_DEFAULT_W×IMG_DEFAULT_H mm）。親より大きい時は親に収める。下枠を0点として下に揃え、左右は中央 */
 function makeImageCell(parent, dataUrl, name) {
  const imgW = Math.min(IMG_DEFAULT_W, parent.w);
  const imgH = Math.min(IMG_DEFAULT_H, parent.h);
  const c = {
   id: nextId++, kind: 'image', parentId: parent.id,
   x: Math.round(((parent.w - imgW) / 2) * 10) / 10,
   y: Math.round((parent.h - imgH) * 10) / 10,
   w: imgW, h: imgH,
   text: name || '', contentData: dataUrl, rotation: 0,
   bg: 'transparent', textColor: '#111111', fontSize: 22
  };
  cells.push(c);
  return c;
 }

 $('imageFile').onchange = async e => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const parent = targetParent();
  if (!parent) {
   alert('画像を配置する親を選択してから画像挿入してください。');
   return;
  }
  showToast('画像を縮小して取り込み中…');
  try {
   const url = await fileToCompactDataURL(file);
   const c = makeImageCell(parent, url, file.name);
   selected = c.id;
   render();
   syncPanel();
   $('toast').hidden = true;
  } catch (err) {
   showToast(err && err.message ? err.message : '画像を取り込めませんでした', 4000);
  }
 };

 /* ---- 一括画像：選んだ写真を、画像が未挿入の親へ、並び順（左→右、上→下）に1枚ずつ入れる。フリーマスは対象外 ---- */
 let batchBusy = false;
 const hasPicture = p => cells.some(x => x.parentId === p.id && x.kind === 'image' && x.type !== 'textImage');
 $('batchImage').onclick = () => {
  if (batchBusy) return;
  const frames = cells.filter(c => c.kind === 'parent' && !c.free && !hasPicture(c));
  if (!frames.length) { showToast('画像が未挿入の親がありません。先に「＋親」で親を追加してください。', 4000); return; }
  $('batchImageFile').click();
 };
 $('batchImageFile').onchange = async e => {
  const files = [...(e.target.files || [])];
  e.target.value = '';
  if (!files.length || batchBusy) return;
  const frames = cells
   .filter(c => c.kind === 'parent' && !c.free && !hasPicture(c))
   .sort((a, b) => ((a.slotIndex ?? 1e9) - (b.slotIndex ?? 1e9)) || (a.id - b.id));
  if (!frames.length) { showToast('画像が未挿入の親がありません。', 4000); return; }
  const n = Math.min(files.length, frames.length);
  batchBusy = true;
  $('batchImage').disabled = true;
  let ok = 0, fail = 0;
  try {
   for (let i = 0; i < n; i++) {
    showToast('画像を取り込み中… ' + (i + 1) + ' / ' + n);
    try {
     const url = await fileToCompactDataURL(files[i]);
     makeImageCell(frames[i], url, files[i].name);
     ok++;
    } catch (err) { fail++; }
    await new Promise(r => setTimeout(r, 0)); /* 画面が固まらないよう、1枚ごとに一息入れる */
   }
  } finally {
   batchBusy = false;
   $('batchImage').disabled = false;
  }
  selected = null;
  render();
  syncPanel();
  fitStage();
  let msg = ok + '枚を順番に挿入しました。';
  if (files.length > n) msg += '親が足りないため、残り' + (files.length - n) + '枚は入れていません。';
  if (fail) msg += '読み込めなかった画像：' + fail + '枚。';
  showToast(msg, 6000);
 };

 $('textImageClearBg').onchange = () => { $('textImageBgField').hidden = $('textImageClearBg').checked; };
 $('cancelTextImage').onclick = () => { blurActive(); $('textImageDialog').hidden = true; textImageEditId = null; };
 $('confirmTextImage').onclick = () => {
  const value = get('textImageValue').trim();
  if (!value) { alert('文字を入力してください。'); return; }
  const color = get('textImageColor');
  const size = Math.max(8, Math.min(120, Number(get('textImageSize')) || 22));
  const clearBg = $('textImageClearBg').checked;
  const bg = clearBg ? null : get('textImageBg');
  const data = makeTextImage(value, color, size, clearBg, bg || '#ffffff');
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = `bold ${size}px sans-serif`;
  const imageW = Math.max(20, Math.ceil(measure.measureText(value).width + 24));
  const imageH = Math.max(30, Math.ceil(size * 1.8));

  if (textImageEditId !== null) {
   const c = cells.find(x => x.id === textImageEditId);
   if (c) {
    c.text = value; c.textColor = color; c.fontSize = size;
    c.bg = 'transparent';
    c.textImageBg = bg; c.contentData = data;
   }
   selected = textImageEditId;
  } else {
   const parent = targetParent();
   if (!parent) { alert('配置先の親を選択してください。'); return; }
   const spot = findEmptySpotInParent(parent, Math.max(30, imageW / mm), Math.max(15, imageH / mm));
   const c = {
    id: nextId++, kind: 'image', type: 'textImage', parentId: parent.id,
    x: spot.x, y: spot.y, w: spot.w, h: spot.h,
    text: value, contentData: data, rotation: 0,
    bg: 'transparent', textColor: color, fontSize: size, textImageBg: bg
   };
   cells.push(c);
   selected = c.id;
  }
  textImageEditId = null;
  blurActive();
  $('textImageDialog').hidden = true;
  render();
  syncPanel();
 };

 $('resetZoom').onclick = () => { if (pageNeedsHeal()) resetPageZoom(); fitStage(); };
 $('openSettings').onclick = () => { $('settingsSheet').hidden = false; };
 document.querySelectorAll('.sheet-close').forEach(btn => {
  btn.onclick = () => { blurActive(); $(btn.dataset.close).hidden = true; };
 });
 document.querySelectorAll('.sheet-backdrop').forEach(bg => {
  bg.addEventListener('click', e => { if (e.target === bg) { blurActive(); bg.hidden = true; } });
 });

 $('paperSize').onchange = paperSetup;
 $('orientation').onchange = paperSetup;
 $('gridToggle').onchange = () => {
  $('status').textContent = $('gridToggle').checked ? '5mm単位の吸着を有効にしました。' : '自由配置にしました。';
 };
 $('gridView').onchange = () => { gridBg.hidden = !$('gridView').checked; };

 $('print').onclick = () => {
  const prevSelected = selected;
  selected = null;
  render();
  const [pw, ph] = dims();
  const contentBounds = cells.reduce((b, c) => {
   let x = c.x, y = c.y;
   if (c.parentId) { const p = cells.find(p => p.id === c.parentId); if (p) { x += p.x; y += p.y; } }
   return { x: Math.min(b.x, x), y: Math.min(b.y, y), r: Math.max(b.r, x + c.w), b: Math.max(b.b, y + c.h) };
  }, { x: 0, y: 0, r: 0, b: 0 });
  const scale = Math.min((pw - 16) / (contentBounds.r - contentBounds.x || 1), (ph - 16) / (contentBounds.b - contentBounds.y || 1), 1);
  if ($('fitPrint').checked) {
   stage.style.width = pw * mm + 'px';
   stage.style.height = ph * mm + 'px';
   paper.style.transformOrigin = 'top left';
   paper.style.transform = 'scale(' + scale + ')';
   paper.style.width = pw * mm + 'px';
   paper.style.height = ph * mm + 'px';
  }
  let restored = false;
  const restore = () => {
   if (restored) return;
   restored = true;
   window.removeEventListener('afterprint', restore);
   paper.style.transform = ''; paper.style.width = ''; paper.style.height = '';
   selected = prevSelected;
   render();
   if (focusedParentId) {
    const p = cells.find(x => x.id === focusedParentId);
    if (p) { focusParentCell(p); return; }
   }
   fitStage();
  };
  window.addEventListener('afterprint', restore);
  setTimeout(restore, 15000); /* afterprintが来ない環境の保険 */
  try {
   if (typeof window.print !== 'function') throw new Error('print機能なし');
   window.print();
  } catch (err) {
   showError('印刷画面を開けませんでした（' + (err && err.message ? err.message : err) + '）。Chrome / Safari で直接開き直してみてください。');
   restore();
  }
 };

 stageWrap.addEventListener('scroll', positionPopup, { passive: true });
 window.addEventListener('resize', () => {
  /* キーボードの出し入れ・入力中・入力直後・編集画面表示中は、倍率をいじらない */
  if (isEditing() || Date.now() - lastEditAt < 1000 || document.querySelector('.sheet-backdrop:not([hidden])')) return;
  if (focusedParentId) {
   const p = cells.find(x => x.id === focusedParentId);
   if (p) { focusParentCell(p); return; }
  }
  fitStage();
 });

 if (!$('createdDate').value) {
  const today = new Date();
  $('createdDate').value = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
 }
applyPaperColor();
 try {
  paperSetup();
 } catch (err) {
  showError(err && err.message ? err.message : String(err));
 }
 requestAnimationFrame(() => { if (!focusedParentId) fitStage(); });
 window.addEventListener('load', () => { if (!focusedParentId) fitStage(); });
 window.addEventListener('orientationchange', () => setTimeout(() => { if (!focusedParentId) fitStage(); }, 300));

 /* オフライン対応：Service Worker（https または localhost でのみ動作。それ以外では何もしない） */
 if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
  window.addEventListener('load', () => {
   navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
  navigator.serviceWorker.addEventListener('message', ev => {
   if (ev.data === 'updated') {
    const u = document.getElementById('updateBanner');
    if (u) u.hidden = false;
   }
  });
 }
})();
