/* PDF Patcher — zero-upload local PDF editor */
pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const state = {
  pdfDoc: null,
  pdfLibDoc: null,
  originalBytes: null,
  originalName: 'document.pdf',
  numPages: 0,
  currentPage: 1,
  zoom: 1.0,
  tool: 'patch',
  overlays: {}, // pageNum -> array of overlay objects
  history: [], // snapshots
  selected: null, // {page, index}
  signatureDataUrl: null,
  placingSignature: false,
  isDragging: false,
  dragStart: null,
  currentRect: null,
  magnifierActive: false,
};

const els = {
  dropzone: document.getElementById('dropzone'),
  viewer: document.getElementById('viewer'),
  pageWrap: document.getElementById('pageWrap'),
  canvas: document.getElementById('pdfCanvas'),
  overlayLayer: document.getElementById('overlayLayer'),
  loupe: document.getElementById('loupe'),
  fileInput: document.getElementById('fileInput'),
  openFileBtn: document.getElementById('openFileBtn'),
  sampleBtn: document.getElementById('sampleBtn'),
  prevPage: document.getElementById('prevPage'),
  nextPage: document.getElementById('nextPage'),
  pageInfo: document.getElementById('pageInfo'),
  zoomIn: document.getElementById('zoomIn'),
  zoomOut: document.getElementById('zoomOut'),
  zoomLabel: document.getElementById('zoomLabel'),
  fitWidthBtn: document.getElementById('fitWidthBtn'),
  undoBtn: document.getElementById('undoBtn'),
  redoBtn: document.getElementById('redoBtn'),
  themeToggle: document.getElementById('themeToggle'),
  exportBtn: document.getElementById('exportBtn'),
  formatBar: document.getElementById('formatBar'),
  fontFamily: document.getElementById('fontFamily'),
  boldBtn: document.getElementById('boldBtn'),
  sizeDown: document.getElementById('sizeDown'),
  sizeUp: document.getElementById('sizeUp'),
  sizeLabel: document.getElementById('sizeLabel'),
  textColor: document.getElementById('textColor'),
  fillColor: document.getElementById('fillColor'),
  deleteOverlay: document.getElementById('deleteOverlay'),
  sigModal: document.getElementById('sigModal'),
  sigCanvas: document.getElementById('sigCanvas'),
  closeSig: document.getElementById('closeSig'),
  clearSig: document.getElementById('clearSig'),
  saveSig: document.getElementById('saveSig'),
  keepSig: document.getElementById('keepSig'),
  clearSavedSig: document.getElementById('clearSavedSig'),
  stampPopover: document.getElementById('stampPopover'),
  toast: document.getElementById('toast'),
};

const doc = document.documentElement;

const ctx = els.canvas.getContext('2d', { willReadFrequently: true });

function toast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => els.toast.classList.add('hidden'), 2500);
}

function snapshot() {
  state.history.push(JSON.stringify(state.overlays));
  if (state.history.length > 50) state.history.shift();
}

function undo() {
  if (!state.history.length) return;
  state.history.pop();
  if (state.history.length) state.overlays = JSON.parse(state.history[state.history.length - 1]);
  else state.overlays = {};
  renderOverlays();
  updateNavState();
  toast('Undone');
}

function redo() {
  if (!state.history.length) return;
  const last = state.history[state.history.length - 1];
  // We keep a pending redo slot by using the previous snapshot approach:
  // simpler: we store both undo and redo stacks.
  // For brevity, implement as two-stack:
  redoFromStack();
}

let redoStack = [];
function snapshotWithRedo() {
  redoStack = [];
  state.history.push(JSON.stringify(state.overlays));
  if (state.history.length > 50) state.history.shift();
}
function undoWithRedo() {
  if (!state.history.length) return;
  const cur = JSON.stringify(state.overlays);
  redoStack.push(cur);
  state.history.pop();
  if (state.history.length) state.overlays = JSON.parse(state.history[state.history.length - 1]);
  else state.overlays = {};
  renderOverlays();
  updateNavState();
  toast('Undone');
}
function redoWithRedo() {
  if (!redoStack.length) return;
  const next = redoStack.pop();
  state.history.push(JSON.stringify(state.overlays));
  state.overlays = JSON.parse(next);
  renderOverlays();
  updateNavState();
  toast('Redone');
}
function canUndo() { return state.history.length > 0; }
function canRedo() { return redoStack.length > 0; }

function overlaysFor(page) {
  if (!state.overlays[page]) state.overlays[page] = [];
  return state.overlays[page];
}

/* ---------- Theme ---------- */
function setTheme(dark) {
  if (dark) {
    doc.setAttribute('data-theme', 'dark');
  } else {
    doc.removeAttribute('data-theme');
  }
  const btn = els.themeToggle;
  if (btn) btn.setAttribute('aria-pressed', dark ? 'true' : 'false');
}
function toggleTheme() {
  const dark = doc.getAttribute('data-theme') === 'dark';
  setTheme(!dark);
}

/* ---------- File loading ---------- */
els.openFileBtn.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', (e) => {
  const f = e.target.files[0];
  if (f) loadFile(f);
});
els.dropzone.addEventListener('click', (e) => {
  if (e.target === els.dropzone || e.target.closest('.drop-card')) els.fileInput.click();
});
document.addEventListener('dragover', (e) => { e.preventDefault(); });
document.addEventListener('drop', (e) => {
  e.preventDefault();
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f && (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'))) loadFile(f);
});

document.addEventListener('paste', (e) => {
  const items = e.clipboardData && e.clipboardData.items;
  if (!items) return;
  for (const it of items) {
    if (it.type === 'application/pdf' || it.type === 'application/octet-stream') {
      const file = it.getAsFile();
      if (file) { loadFile(file); toast('PDF pasted from clipboard'); }
      return;
    }
  }
});

els.sampleBtn.addEventListener('click', async () => {
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('Sample PDF — try fixing the date below:', { x: 50, y: 780, size: 16, font, color: rgb(0,0,0) });
  page.drawText('Date: 2023-01-01', { x: 50, y: 740, size: 14, font, color: rgb(0,0,0) });
  page.drawText('Name: John Doo', { x: 50, y: 710, size: 14, font, color: rgb(0,0,0) });
  page.drawText('This is some sensitive info to redact.', { x: 50, y: 680, size: 14, font, color: rgb(0,0,0) });
  const bytes = await doc.save();
  const blob = new Blob([bytes], { type: 'application/pdf' });
  loadFile(new File([blob], 'sample.pdf', { type: 'application/pdf' }));
});

async function loadFile(file) {
  state.originalName = file.name;
  const buf = await file.arrayBuffer();
  state.originalBytes = buf.slice(0);
  state.overlays = {};
  state.history = [];
  state.redoStack = [];
  state.selected = null;
  hideFormatBar();
  hideStampPopover();
  const loadingTask = pdfjsLib.getDocument({ data: buf.slice(0) });
  state.pdfDoc = await loadingTask.promise;
  state.pdfLibDoc = await PDFLib.PDFDocument.load(buf.slice(0));
  state.numPages = state.pdfDoc.numPages;
  state.currentPage = 1;
  els.dropzone.classList.add('hidden');
  els.viewer.classList.remove('hidden');
  updateNavState();
  await renderPage();
  toast('PDF loaded');
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

function updateNavState() {
  const loaded = !!state.pdfDoc;
  els.exportBtn.disabled = !loaded;
  els.undoBtn.disabled = !loaded || !canUndo();
  els.redoBtn.disabled = !loaded || !canRedo();
  els.prevPage.disabled = !loaded || state.currentPage <= 1;
  els.nextPage.disabled = !loaded || state.currentPage >= state.numPages;
  els.pageInfo.textContent = loaded ? `${state.currentPage} / ${state.numPages}` : '0 / 0';
  els.fontFamily.disabled = !loaded;
  els.boldBtn.disabled = !loaded;
  els.sizeDown.disabled = !loaded;
  els.sizeUp.disabled = !loaded;
  els.textColor.disabled = !loaded;
  els.fillColor.disabled = !loaded;
  els.deleteOverlay.disabled = !loaded;
  els.fitWidthBtn.disabled = !loaded;
  document.querySelectorAll('.tool-btn').forEach((b) => b.disabled = !loaded);
}

/* ---------- Rendering ---------- */
async function renderPage() {
  if (!state.pdfDoc) return;
  const page = await state.pdfDoc.getPage(state.currentPage);
  const dpr = window.devicePixelRatio || 1;
  const viewport = page.getViewport({ scale: state.zoom * dpr });
  els.canvas.width = viewport.width;
  els.canvas.height = viewport.height;
  els.canvas.style.width = (viewport.width / dpr) + 'px';
  els.canvas.style.height = (viewport.height / dpr) + 'px';
  const rvp = page.getViewport({ scale: state.zoom * dpr });
  await page.render({ canvasContext: ctx, viewport: rvp }).promise;
  els.pageInfo.textContent = `${state.currentPage} / ${state.numPages}`;
  renderOverlays();
}

function cssPageWidth() { return els.canvas.clientWidth; }
function cssPageHeight() { return els.canvas.clientHeight; }
function ptToCss(pt) { return pt * state.zoom; }
function cssToPt(px) { return px / state.zoom; }

function fitWidth() {
  if (!state.pdfDoc) return;
  const page = state.pdfDoc.getPage(state.currentPage);
  const dpr = window.devicePixelRatio || 1;
  const wrapperW = els.pageWrap.clientWidth - 40;
  const vp = page.getViewport({ scale: 1 });
  const scale = wrapperW / vp.width;
  state.zoom = Math.min(3, Math.max(0.5, scale));
  updateZoom();
}

/* ---------- Overlays ---------- */
function renderOverlays() {
  els.overlayLayer.innerHTML = '';
  els.overlayLayer.style.width = els.canvas.style.width;
  els.overlayLayer.style.height = els.canvas.style.height;
  const list = overlaysFor(state.currentPage);
  list.forEach((ov, idx) => {
    const div = document.createElement('div');
    div.className = 'overlay' + (state.selected && state.selected.page === state.currentPage && state.selected.index === idx ? ' selected' : '');
    div.dataset.index = idx;
    const left = ov.x * state.zoom;
    const top = ov.y * state.zoom;
    const w = ov.w * state.zoom;
    const h = ov.h * state.zoom;
    div.style.left = left + 'px';
    div.style.top = top + 'px';
    div.style.width = w + 'px';
    div.style.height = h + 'px';

    if (ov.type === 'patch') {
      div.style.background = ov.fillColor;
      const input = document.createElement('input');
      input.type = 'text';
      input.value = ov.text || '';
      input.style.fontFamily = cssFontFamily(ov.fontFamily);
      input.style.fontWeight = ov.bold ? '700' : '400';
      input.style.fontSize = (ov.fontSize * state.zoom) + 'px';
      input.style.color = ov.textColor;
      input.addEventListener('input', (e) => { ov.text = e.target.value; });
      input.addEventListener('focus', () => selectOverlay(state.currentPage, idx));
      div.appendChild(input);
    } else if (ov.type === 'text') {
      div.style.background = 'transparent';
      div.style.border = '1px dashed rgba(11,105,255,0.25)';
      const input = document.createElement('input');
      input.type = 'text';
      input.value = ov.text || '';
      input.style.fontFamily = cssFontFamily(ov.fontFamily);
      input.style.fontWeight = ov.bold ? '700' : '400';
      input.style.fontSize = (ov.fontSize * state.zoom) + 'px';
      input.style.color = ov.textColor;
      input.addEventListener('input', (e) => { ov.text = e.target.value; });
      input.addEventListener('focus', () => selectOverlay(state.currentPage, idx));
      div.appendChild(input);
    } else if (ov.type === 'redact') {
      div.className += ' redact-box';
    } else if (ov.type === 'signature') {
      div.className += ' sig-box';
      const img = document.createElement('img');
      img.src = ov.dataUrl;
      div.appendChild(img);
    }

    // resize handle
    const handle = document.createElement('div');
    handle.className = 'resize-handle';
    div.appendChild(handle);

    // pointer drag
    let dragging = false, resizing = false;
    let startX, startY, origX, origY, origW, origH;
    div.addEventListener('pointerdown', (e) => {
      if (e.target === handle) { resizing = true; }
      else if (e.target.tagName === 'INPUT') { return; }
      else { dragging = true; }
      if (e.target.tagName === 'INPUT') { return; }
      selectOverlay(state.currentPage, idx);
      startX = e.clientX; startY = e.clientY;
      origX = ov.x; origY = ov.y; origW = ov.w; origH = ov.h;
      div.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    div.addEventListener('pointermove', (e) => {
      if (!dragging && !resizing) return;
      const dx = cssToPt(e.clientX - startX);
      const dy = cssToPt(e.clientY - startY);
      if (resizing) {
        ov.w = Math.max(10, origW + dx);
        ov.h = Math.max(10, origH + dy);
      } else {
        ov.x = origX + dx;
        ov.y = origY + dy;
      }
      renderOverlays();
    });
    div.addEventListener('pointerup', (e) => {
      if (dragging || resizing) {
        dragging = false; resizing = false;
        snapshotWithRedo();
      }
    });

    els.overlayLayer.appendChild(div);
  });
}

function cssFontFamily(name) {
  if (name === 'Times-Roman') return 'Times New Roman, serif';
  if (name === 'Courier') return 'Courier New, monospace';
  return 'Helvetica, Arial, sans-serif';
}

function selectOverlay(page, idx) {
  state.selected = { page, index: idx };
  const ov = overlaysFor(page)[idx];
  if (ov.type === 'patch' || ov.type === 'text') {
    els.formatBar.classList.remove('hidden');
    els.fontFamily.value = ov.fontFamily;
    els.boldBtn.classList.toggle('active', ov.bold);
    els.sizeLabel.textContent = ov.fontSize;
    els.textColor.value = ov.textColor;
    els.fillColor.value = ov.fillColor || '#ffffff';
    els.fillColor.style.display = ov.type === 'patch' ? '' : 'none';
  } else {
    hideFormatBar();
  }
  renderOverlays();
}

function hideFormatBar() { els.formatBar.classList.add('hidden'); }

/* format bar events */
els.fontFamily.addEventListener('change', (e) => {
  const ov = getSelectedOverlay(); if (!ov) return;
  ov.fontFamily = e.target.value; snapshotWithRedo(); renderOverlays();
});
els.boldBtn.addEventListener('click', () => {
  const ov = getSelectedOverlay(); if (!ov) return;
  ov.bold = !ov.bold; els.boldBtn.classList.toggle('active', ov.bold); snapshotWithRedo(); renderOverlays();
});
els.sizeDown.addEventListener('click', () => {
  const ov = getSelectedOverlay(); if (!ov) return;
  ov.fontSize = Math.max(6, ov.fontSize - 1); els.sizeLabel.textContent = ov.fontSize; snapshotWithRedo(); renderOverlays();
});
els.sizeUp.addEventListener('click', () => {
  const ov = getSelectedOverlay(); if (!ov) return;
  ov.fontSize += 1; els.sizeLabel.textContent = ov.fontSize; snapshotWithRedo(); renderOverlays();
});
els.textColor.addEventListener('input', (e) => {
  const ov = getSelectedOverlay(); if (!ov) return;
  ov.textColor = e.target.value; renderOverlays();
});
els.fillColor.addEventListener('input', (e) => {
  const ov = getSelectedOverlay(); if (!ov) return;
  ov.fillColor = e.target.value; renderOverlays();
});
els.deleteOverlay.addEventListener('click', () => {
  const sel = state.selected; if (!sel) return;
  snapshotWithRedo();
  const arr = overlaysFor(sel.page);
  arr.splice(sel.index, 1);
  state.selected = null;
  hideFormatBar();
  renderOverlays();
});

function getSelectedOverlay() {
  if (!state.selected) return null;
  if (state.selected.page !== state.currentPage) return null;
  return overlaysFor(state.currentPage)[state.selected.index];
}

/* ---------- Tool dock ---------- */
document.querySelectorAll('.tool-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tool-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.tool = btn.dataset.tool;
    if (state.tool === 'sign') {
      openSigModal();
    }
  });
});

/* ---------- Page interactions for creating overlays ---------- */
let creating = false;
let createStart = null;
let createRectEl = null;

els.pageWrap.addEventListener('pointerdown', (e) => {
  if (e.target !== els.canvas && e.target !== els.overlayLayer) return;
  // signature placement mode
  if (state.placingSignature && state.signatureDataUrl) {
    const rect = els.pageWrap.getBoundingClientRect();
    const x = cssToPt(e.clientX - rect.left);
    const y = cssToPt(e.clientY - rect.top);
    snapshotWithRedo();
    const ov = { type: 'signature', x, y, w: 120, h: 40, dataUrl: state.signatureDataUrl };
    overlaysFor(state.currentPage).push(ov);
    state.placingSignature = false;
    renderOverlays();
    return;
  }
  if (state.tool === 'stamp') {
    // handled via stamp popover buttons
    return;
  }
  if (state.tool === 'text') {
    // tap to place text
    const rect = els.pageWrap.getBoundingClientRect();
    const x = cssToPt(e.clientX - rect.left);
    const y = cssToPt(e.clientY - rect.top);
    snapshotWithRedo();
    const ov = { type: 'text', x, y, w: 160, h: 24, text: '', fontFamily: 'Helvetica', bold: false, fontSize: 12, textColor: '#000000' };
    overlaysFor(state.currentPage).push(ov);
    renderOverlays();
    selectOverlay(state.currentPage, overlaysFor(state.currentPage).length - 1);
    setTimeout(() => {
      const inputs = els.overlayLayer.querySelectorAll('input');
      if (inputs.length) inputs[inputs.length-1].focus();
    }, 50);
    return;
  }
  if (state.tool !== 'patch' && state.tool !== 'redact') return;
  // start drag box
  creating = true;
  const rect = els.pageWrap.getBoundingClientRect();
  createStart = { x: e.clientX - rect.left, y: e.clientY - rect.top };
  createRectEl = document.createElement('div');
  createRectEl.style.position = 'absolute';
  createRectEl.style.border = '2px dashed var(--accent)';
  createRectEl.style.background = 'rgba(11,105,255,0.12)';
  createRectEl.style.pointerEvents = 'none';
  createRectEl.style.borderRadius = '2px';
  els.overlayLayer.appendChild(createRectEl);
  els.pageWrap.setPointerCapture(e.pointerId);
  showLoupe(e);
});

els.pageWrap.addEventListener('pointermove', (e) => {
  if (!creating) return;
  const rect = els.pageWrap.getBoundingClientRect();
  const cx = e.clientX - rect.left;
  const cy = e.clientY - rect.top;
  const x = Math.min(createStart.x, cx);
  const y = Math.min(createStart.y, cy);
  const w = Math.abs(cx - createStart.x);
  const h = Math.abs(cy - createStart.y);
  createRectEl.style.left = x + 'px';
  createRectEl.style.top = y + 'px';
  createRectEl.style.width = w + 'px';
  createRectEl.style.height = h + 'px';
  updateLoupe(e, rect);
});

els.pageWrap.addEventListener('pointerup', async (e) => {
  if (!creating) return;
  creating = false;
  hideLoupe();
  const rect = els.pageWrap.getBoundingClientRect();
  const cx = e.clientX - rect.left;
  const cy = e.clientY - rect.top;
  const x = Math.min(createStart.x, cx);
  const y = Math.min(createStart.y, cy);
  const w = Math.abs(cx - createStart.x);
  const h = Math.abs(cy - createStart.y);
  if (createRectEl && createRectEl.parentNode) createRectEl.parentNode.removeChild(createRectEl);
  createRectEl = null;
  if (w < 4 || h < 4) return;

  if (state.tool === 'patch') {
    const fillColor = sampleMedianColor(x, y, w, h);
    snapshotWithRedo();
    const fontSize = Math.max(8, Math.round(h * 0.7));
    const ov = {
      type: 'patch', x: cssToPt(x), y: cssToPt(y), w: cssToPt(w), h: cssToPt(h),
      text: '', fontFamily: 'Helvetica', bold: false, fontSize, textColor: '#000000', fillColor
    };
    const arr = overlaysFor(state.currentPage);
    arr.push(ov);
    renderOverlays();
    selectOverlay(state.currentPage, arr.length - 1);
    setTimeout(() => {
      const inputs = els.overlayLayer.querySelectorAll('input');
      if (inputs.length) inputs[inputs.length-1].focus();
    }, 50);
  } else if (state.tool === 'redact') {
    snapshotWithRedo();
    const ov = { type: 'redact', x: cssToPt(x), y: cssToPt(y), w: cssToPt(w), h: cssToPt(h) };
    overlaysFor(state.currentPage).push(ov);
    renderOverlays();
    toast('Redact box added — page will be flattened on export');
  }
});

/* ---------- Color sampling ---------- */
function sampleMedianColor(x, y, w, h) {
  const dpr = window.devicePixelRatio || 1;
  const pad = 2;
  const rx = Math.max(0, Math.round((x - pad) * dpr));
  const ry = Math.max(0, Math.round((y - pad) * dpr));
  const rw = Math.round((w + pad*2) * dpr);
  const rh = Math.round((h + pad*2) * dpr);
  const canvasW = els.canvas.width;
  const canvasH = els.canvas.height;
  const rr = { x: Math.min(canvasW-1, rx), y: Math.min(canvasH-1, ry), w: Math.min(canvasW - rx, rw), h: Math.min(canvasH - ry, rh) };
  if (rr.w <= 0 || rr.h <= 0) return '#ffffff';
  const imgData = ctx.getImageData(rr.x, rr.y, rr.w, rr.h);
  const data = imgData.data;
  const rs = [], gs = [], bs = [];
  for (let px = 0; px < rr.w; px++) {
    for (let t = 0; t < 2; t++) {
      const i = (t * (rr.h-1) * rr.w + px) * 4;
      rs.push(data[i]); gs.push(data[i+1]); bs.push(data[i+2]);
    }
  }
  for (let py = 0; py < rr.h; py++) {
    for (let t = 0; t < 2; t++) {
      const px = t === 0 ? 0 : rr.w - 1;
      const i = (py * rr.w + px) * 4;
      rs.push(data[i]); gs.push(data[i+1]); bs.push(data[i+2]);
    }
  }
  const medR = median(rs), medG = median(gs), medB = median(bs);
  return rgbToHex(medR, medG, medB);
}

function median(arr) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a,b)=>a-b);
  const m = Math.floor(s.length/2);
  return s.length % 2 ? s[m] : Math.round((s[m-1]+s[m])/2);
}
function rgbToHex(r,g,b) {
  return '#' + [r,g,b].map((v) => v.toString(16).padStart(2,'0')).join('');
}

/* ---------- Magnifier loupe ---------- */
function showLoupe(e) {
  if (!window.matchMedia('(pointer: coarse)').matches) return;
  state.magnifierActive = true;
  els.loupe.classList.remove('hidden');
  updateLoupe(e, els.pageWrap.getBoundingClientRect());
}
function hideLoupe() {
  state.magnifierActive = false;
  els.loupe.classList.add('hidden');
}
function updateLoupe(e, rect) {
  if (!state.magnifierActive) return;
  const loupeSize = 90;
  const offset = 60;
  const cx = e.clientX - rect.left;
  const cy = e.clientY - rect.top;
  const lx = cx - loupeSize/2;
  const ly = cy - offset - loupeSize;
  els.loupe.style.left = (lx) + 'px';
  els.loupe.style.top = (ly) + 'px';
  const canvas = els.loupe.querySelector('canvas') || createLoupeCanvas();
  const lctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const srcX = (cx - loupeSize/4) * dpr;
  const srcY = (cy - loupeSize/4) * dpr;
  const srcW = (loupeSize/2) * dpr;
  const srcH = (loupeSize/2) * dpr;
  canvas.width = loupeSize * dpr;
  canvas.height = loupeSize * dpr;
  lctx.drawImage(els.canvas, srcX, srcY, srcW, srcH, 0, 0, loupeSize*dpr, loupeSize*dpr);
}
function createLoupeCanvas() {
  const c = document.createElement('canvas');
  els.loupe.appendChild(c);
  return c;
}
createLoupeCanvas();

/* ---------- Navigation / zoom ---------- */
els.prevPage.addEventListener('click', () => {
  if (state.currentPage > 1) { state.currentPage--; renderPage(); }
});
els.nextPage.addEventListener('click', () => {
  if (state.currentPage < state.numPages) { state.currentPage++; renderPage(); }
});
els.zoomIn.addEventListener('click', () => { state.zoom = Math.min(3, state.zoom + 0.25); updateZoom(); });
els.zoomOut.addEventListener('click', () => { state.zoom = Math.max(0.5, state.zoom - 0.25); updateZoom(); });
els.fitWidthBtn.addEventListener('click', fitWidth);
function updateZoom() { els.zoomLabel.textContent = Math.round(state.zoom*100) + '%'; renderPage(); }

els.undoBtn.addEventListener('click', undoWithRedo);
els.redoBtn.addEventListener('click', redoWithRedo);
document.addEventListener('keydown', (e) => {
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undoWithRedo(); return; }
  if (ctrl && e.key.toLowerCase() === 'y') { e.preventDefault(); redoWithRedo(); return; }
  if (e.key === 'Escape') {
    els.sigModal.classList.add('hidden');
    hideStampPopover();
    els.formatBar.classList.add('hidden');
    state.placingSignature = false;
  }
});

/* ---------- Keyboard nudge ---------- */
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey) return;
  if (e.target.tagName === 'INPUT') return;
  const sel = state.selected;
  if (!sel) return;
  const ov = overlaysFor(sel.page)[sel.index];
  if (!ov) return;
  const step = e.shiftKey ? 5 : 1;
  let dx = 0, dy = 0;
  if (e.key === 'ArrowUp') dy = -step;
  else if (e.key === 'ArrowDown') dy = step;
  else if (e.key === 'ArrowLeft') dx = -step;
  else if (e.key === 'ArrowRight') dx = step;
  else return;
  e.preventDefault();
  ov.x += dx; ov.y += dy;
  snapshotWithRedo();
  renderOverlays();
});

/* ---------- Signature modal ---------- */
function openSigModal() {
  els.sigModal.classList.remove('hidden');
  const c = els.sigCanvas;
  const cctx = c.getContext('2d');
  cctx.clearRect(0,0,c.width,c.height);
  state._sigDrawing = false;
  state._sigPoints = [];
  // restore saved signature
  const saved = localStorage.getItem('pdfpatcher.sig');
  if (saved) {
    cctx.clearRect(0,0,c.width,c.height);
    const img = new Image();
    img.onload = () => {
      cctx.drawImage(img, 0, 0, c.width, c.height);
    };
    img.src = saved;
  }
  els.keepSig.checked = !!saved;
}

els.closeSig.addEventListener('click', () => els.sigModal.classList.add('hidden'));
els.clearSig.addEventListener('click', () => {
  const c = els.sigCanvas; c.getContext('2d').clearRect(0,0,c.width,c.height);
});

let sigDrawing = false;
let sigLast = null;
els.sigCanvas.addEventListener('pointerdown', (e) => {
  sigDrawing = true;
  const r = els.sigCanvas.getBoundingClientRect();
  sigLast = { x: e.clientX - r.left, y: e.clientY - r.top };
  els.sigCanvas.setPointerCapture(e.pointerId);
});
els.sigCanvas.addEventListener('pointermove', (e) => {
  if (!sigDrawing) return;
  const r = els.sigCanvas.getBoundingClientRect();
  const x = e.clientX - r.left;
  const y = e.clientY - r.top;
  const cctx = els.sigCanvas.getContext('2d');
  cctx.strokeStyle = '#000';
  cctx.lineWidth = 2.5;
  cctx.lineCap = 'round';
  cctx.beginPath();
  cctx.moveTo(sigLast.x, sigLast.y);
  const mx = (sigLast.x + x)/2;
  const my = (sigLast.y + y)/2;
  cctx.quadraticCurveTo(sigLast.x, sigLast.y, mx, my);
  cctx.stroke();
  sigLast = { x, y };
});
els.sigCanvas.addEventListener('pointerup', () => { sigDrawing = false; });

els.saveSig.addEventListener('click', () => {
  const dataUrl = els.sigCanvas.toDataURL('image/png');
  if (els.keepSig.checked) {
    try { localStorage.setItem('pdfpatcher.sig', dataUrl); } catch (e) { /* ignore private mode */ }
    toast('Signature saved on this device');
  }
  state.signatureDataUrl = dataUrl;
  els.sigModal.classList.add('hidden');
  state.placingSignature = true;
  toast('Tap on the page to place signature');
});

els.clearSavedSig.addEventListener('click', () => {
  localStorage.removeItem('pdfpatcher.sig');
  const c = els.sigCanvas; c.getContext('2d').clearRect(0,0,c.width,c.height);
  els.keepSig.checked = false;
  toast('Saved signature cleared');
});

/* ---------- Stamp popover ---------- */
function openStampPopover(e) {
  if (!state.pdfDoc) return;
  els.stampPopover.classList.toggle('hidden');
  const rect = els.stampPopover.getBoundingClientRect();
  let top = els.stampBtn.getBoundingClientRect().bottom + 6;
  let left = els.stampBtn.getBoundingClientRect().left;
  if (top + rect.height > window.innerHeight) top = els.stampBtn.getBoundingClientRect().top - rect.height - 6;
  els.stampPopover.style.top = top + 'px';
  els.stampPopover.style.left = left + 'px';
  els.stampPopover.style.position = 'fixed';
}
function hideStampPopover() { els.stampPopover.classList.add('hidden'); }
els.stampBtn.addEventListener('click', (e) => { e.stopPropagation(); openStampPopover(e); });
document.addEventListener('click', (e) => {
  if (!els.stampPopover.contains(e.target) && e.target !== els.stampBtn) hideStampPopover();
});

function placeStamp(name) {
  if (!state.pdfDoc) return;
  const rect = els.pageWrap.getBoundingClientRect();
  const cx = rect.left + rect.width/2;
  const cy = rect.top + rect.height/2;
  const x = cssToPt(cx - rect.left);
  const y = cssToPt(cy - rect.top);
  snapshotWithRedo();
  let text, fontSize = 16;
  if (name === 'date') {
    const d = new Date();
    text = d.toLocaleDateString(undefined, { day:'2-digit', month:'short', year:'numeric' });
    fontSize = 14;
  } else {
    text = name === 'check' ? '✓' : '✗';
    fontSize = 22;
  }
  const ov = { type: 'text', x, y, w: 160, h: 24, text, fontFamily: 'Helvetica', bold: true, fontSize, textColor: '#000000' };
  overlaysFor(state.currentPage).push(ov);
  renderOverlays();
  selectOverlay(state.currentPage, overlaysFor(state.currentPage).length - 1);
  toast('Stamp placed');
}

/* ---------- Export ---------- */
els.exportBtn.addEventListener('click', exportPdf);

async function exportPdf() {
  if (!state.pdfLibDoc) return;
  toast('Exporting...');
  try {
    const { PDFDocument } = PDFLib;
    const srcDoc = await PDFLib.PDFDocument.load(state.originalBytes.slice(0));
    const newDoc = await PDFDocument.create();

    for (let i = 0; i < state.numPages; i++) {
      const pageNum = i + 1;
      const pageOverlays = state.overlays[pageNum] || [];
      const hasRedact = pageOverlays.some((o) => o.type === 'redact');

      const origPage = srcDoc.getPage(i);
      const { width, height } = origPage.getSize();

      if (hasRedact) {
        const pdfPage = await state.pdfDoc.getPage(pageNum);
        const scale = 2.5;
        const viewport = pdfPage.getViewport({ scale });
        const offCanvas = document.createElement('canvas');
        offCanvas.width = viewport.width;
        offCanvas.height = viewport.height;
        const octx = offCanvas.getContext('2d');
        await pdfPage.render({ canvasContext: octx, viewport }).promise;

        for (const ov of pageOverlays) {
          if (ov.type === 'patch') {
            octx.fillStyle = ov.fillColor;
            octx.fillRect(ov.x*scale, ov.y*scale, ov.w*scale, ov.h*scale);
            octx.fillStyle = ov.textColor;
            octx.font = `${ov.bold?'bold ':''}${ov.fontSize*scale}px ${cssFontFamily(ov.fontFamily)}`;
            octx.textBaseline = 'top';
            octx.fillText(ov.text || '', ov.x*scale + 2*scale, ov.y*scale + 2*scale);
          } else if (ov.type === 'text') {
            octx.fillStyle = ov.textColor;
            octx.font = `${ov.bold?'bold ':''}${ov.fontSize*scale}px ${cssFontFamily(ov.fontFamily)}`;
            octx.textBaseline = 'top';
            octx.fillText(ov.text || '', ov.x*scale, ov.y*scale);
          } else if (ov.type === 'signature') {
            const img = await loadImage(ov.dataUrl);
            octx.drawImage(img, ov.x*scale, ov.y*scale, ov.w*scale, ov.h*scale);
          } else if (ov.type === 'redact') {
            octx.fillStyle = '#000';
            octx.fillRect(ov.x*scale, ov.y*scale, ov.w*scale, ov.h*scale);
          }
        }

        const pngDataUrl = offCanvas.toDataURL('image/png');
        const pngBytes = dataUrlToBytes(pngDataUrl);
        const img = await newDoc.embedPng(pngBytes);
        const newPage = newDoc.addPage([width, height]);
        newPage.drawImage(img, { x: 0, y: 0, width, height });
      } else {
        const [copied] = await newDoc.copyPages(srcDoc, [i]);
        newDoc.addPage(copied);
        const page = newDoc.getPage(newDoc.getPageCount()-1);

        const fontMap = {};
        async function getFont(name, bold) {
          const keyName = name + (bold ? '-Bold' : '');
          if (fontMap[keyName]) return fontMap[keyName];
          const { StandardFonts } = PDFLib;
          let key;
          if (name === 'Times-Roman') key = bold ? StandardFonts.TimesRomanBold : StandardFonts.TimesRoman;
          else if (name === 'Courier') key = bold ? StandardFonts.CourierBold : StandardFonts.Courier;
          else key = bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica;
          const f = await newDoc.embedFont(key);
          fontMap[keyName] = f;
          return f;
        }

        for (const ov of pageOverlays) {
          if (ov.type === 'patch') {
            page.drawRectangle({
              x: ov.x, y: height - ov.y - ov.h, width: ov.w, height: ov.h,
              color: hexToPdfColor(ov.fillColor), borderWidth: 0,
            });
            const font = await getFont(ov.fontFamily, ov.bold);
            page.drawText(ov.text || '', {
              x: ov.x + 2, y: height - ov.y - ov.fontSize - 2,
              size: ov.fontSize, font, color: hexToPdfColor(ov.textColor),
            });
          } else if (ov.type === 'text') {
            const font = await getFont(ov.fontFamily, ov.bold);
            page.drawText(ov.text || '', {
              x: ov.x, y: height - ov.y - ov.fontSize,
              size: ov.fontSize, font, color: hexToPdfColor(ov.textColor),
            });
          } else if (ov.type === 'signature') {
            const pngBytes = dataUrlToBytes(ov.dataUrl);
            const img = await newDoc.embedPng(pngBytes);
            page.drawImage(img, { x: ov.x, y: height - ov.y - ov.h, width: ov.w, height: ov.h });
          }
        }
      }
    }

    const outBytes = await newDoc.save();
    const blob = new Blob([outBytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = state.originalName.replace(/\\.pdf$/i, '') + '-patched.pdf';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Exported — 0 bytes uploaded');
  } catch (err) {
    console.error(err);
    toast('Export failed: ' + err.message);
  }
}

function hexToPdfColor(hex) {
  const { rgb } = PDFLib;
  const h = hex.replace('#','');
  const r = parseInt(h.slice(0,2),16)/255;
  const g = parseInt(h.slice(2,4),16)/255;
  const b = parseInt(h.slice(4,6),16)/255;
  return rgb(r,g,b);
}

function dataUrlToBytes(dataUrl) {
  const base64 = dataUrl.split(',')[1];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/* register service worker */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
