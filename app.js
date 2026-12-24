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
  undoBtn: document.getElementById('undoBtn'),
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
  toast: document.getElementById('toast'),
};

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
  state.overlays = JSON.parse(state.history.pop());
  renderOverlays();
  toast('Undone');
}

function overlaysFor(page) {
  if (!state.overlays[page]) state.overlays[page] = [];
  return state.overlays[page];
}

/* ---------- File loading ---------- */
els.openFileBtn.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', (e) => {
  const f = e.target.files[0];
  if (f) loadFile(f);
});
els.dropzone.addEventListener('click', (e) => {
  if (e.target === els.dropzone) els.fileInput.click();
});
document.addEventListener('dragover', (e) => { e.preventDefault(); });
document.addEventListener('drop', (e) => {
  e.preventDefault();
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f && f.type === 'application/pdf') loadFile(f);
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
  state.selected = null;
  hideFormatBar();
  const loadingTask = pdfjsLib.getDocument({ data: buf.slice(0) });
  state.pdfDoc = await loadingTask.promise;
  state.pdfLibDoc = await PDFLib.PDFDocument.load(buf.slice(0));
  state.numPages = state.pdfDoc.numPages;
  state.currentPage = 1;
  els.dropzone.classList.add('hidden');
  els.viewer.classList.remove('hidden');
  await renderPage();
  toast('PDF loaded');
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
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
  // loupe source canvas size
}

function cssPageWidth() { return els.canvas.clientWidth; }
function cssPageHeight() { return els.canvas.clientHeight; }
function ptToCss(pt) { return pt * state.zoom; }
function cssToPt(px) { return px / state.zoom; }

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
      input.style.fontWeight = ov.bold ? 'bold' : 'normal';
      input.style.fontSize = (ov.fontSize * state.zoom) + 'px';
      input.style.color = ov.textColor;
      input.addEventListener('input', (e) => { ov.text = e.target.value; });
      input.addEventListener('focus', () => selectOverlay(state.currentPage, idx));
      div.appendChild(input);
    } else if (ov.type === 'text') {
      div.style.background = 'transparent';
      const input = document.createElement('input');
      input.type = 'text';
      input.value = ov.text || '';
      input.style.fontFamily = cssFontFamily(ov.fontFamily);
      input.style.fontWeight = ov.bold ? 'bold' : 'normal';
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
      else if (e.target.tagName === 'INPUT') { /* allow focus */ if (e.button === 0 && !dragging) { /* still allow drag on container */ } }
      else { dragging = true; }
      // allow drag if not input
      if (e.target.tagName === 'INPUT') {
        // don't drag when typing; but allow if pointer on padding? keep simple: no drag from input
        return;
      }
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
        snapshot();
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
  // show format bar for patch/text/signature (not redact)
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
  ov.fontFamily = e.target.value; renderOverlays();
});
els.boldBtn.addEventListener('click', () => {
  const ov = getSelectedOverlay(); if (!ov) return;
  ov.bold = !ov.bold; els.boldBtn.classList.toggle('active', ov.bold); renderOverlays();
});
els.sizeDown.addEventListener('click', () => {
  const ov = getSelectedOverlay(); if (!ov) return;
  ov.fontSize = Math.max(6, ov.fontSize - 1); els.sizeLabel.textContent = ov.fontSize; renderOverlays();
});
els.sizeUp.addEventListener('click', () => {
  const ov = getSelectedOverlay(); if (!ov) return;
  ov.fontSize += 1; els.sizeLabel.textContent = ov.fontSize; renderOverlays();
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
  snapshot();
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
    snapshot();
    const ov = { type: 'signature', x, y, w: 120, h: 40, dataUrl: state.signatureDataUrl };
    overlaysFor(state.currentPage).push(ov);
    state.placingSignature = false;
    renderOverlays();
    return;
  }
  if (state.tool !== 'patch' && state.tool !== 'redact') {
    if (state.tool === 'text') {
      // tap to place text
      const rect = els.pageWrap.getBoundingClientRect();
      const x = cssToPt(e.clientX - rect.left);
      const y = cssToPt(e.clientY - rect.top);
      snapshot();
      const ov = { type: 'text', x, y, w: 160, h: 24, text: '', fontFamily: 'Helvetica', bold: false, fontSize: 12, textColor: '#000000' };
      overlaysFor(state.currentPage).push(ov);
      renderOverlays();
      // select it
      selectOverlay(state.currentPage, overlaysFor(state.currentPage).length - 1);
      // focus input
      setTimeout(() => {
        const inputs = els.overlayLayer.querySelectorAll('input');
        if (inputs.length) inputs[inputs.length-1].focus();
      }, 50);
    }
    return;
  }
  // start drag box
  creating = true;
  const rect = els.pageWrap.getBoundingClientRect();
  createStart = { x: e.clientX - rect.left, y: e.clientY - rect.top };
  createRectEl = document.createElement('div');
  createRectEl.style.position = 'absolute';
  createRectEl.style.border = '2px dashed #3b82f6';
  createRectEl.style.background = 'rgba(59,130,246,0.15)';
  createRectEl.style.pointerEvents = 'none';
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
    // sample color
    const fillColor = sampleMedianColor(x, y, w, h);
    snapshot();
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
    snapshot();
    const ov = { type: 'redact', x: cssToPt(x), y: cssToPt(y), w: cssToPt(w), h: cssToPt(h) };
    overlaysFor(state.currentPage).push(ov);
    renderOverlays();
    toast('Redact box added — page will be flattened on export');
  }
});

/* ---------- Color sampling ---------- */
function sampleMedianColor(x, y, w, h) {
  const dpr = window.devicePixelRatio || 1;
  // sample along 2px outer perimeter
  const pad = 2;
  const rx = Math.max(0, Math.round((x - pad) * dpr));
  const ry = Math.max(0, Math.round((y - pad) * dpr));
  const rw = Math.round((w + pad*2) * dpr);
  const rh = Math.round((h + pad*2) * dpr);
  const canvasW = els.canvas.width;
  const canvasH = els.canvas.height;
  const rr = { x: Math.min(canvasW-1, rx), y: Math.min(canvasH-1, ry), w: Math.min(canvasW - rx, rw), h: Math.min(canvasH - ry, rh) };
  if (rr.w <= 0 || rr.h <= 0) return '#ffffff';
  // collect border pixels
  const imgData = ctx.getImageData(rr.x, rr.y, rr.w, rr.h);
  const data = imgData.data;
  const rs = [], gs = [], bs = [];
  // top & bottom rows
  for (let px = 0; px < rr.w; px++) {
    for (let t = 0; t < 2; t++) {
      const i = (t * (rr.h-1) * rr.w + px) * 4;
      rs.push(data[i]); gs.push(data[i+1]); bs.push(data[i+2]);
    }
  }
  // left & right cols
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
  if (!('ontouchstart' in window) && !navigator.maxTouchPoints) {
    // only on touch
  }
  // show for touch devices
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
  // draw magnified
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
// ensure loupe has canvas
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
function updateZoom() { els.zoomLabel.textContent = Math.round(state.zoom*100) + '%'; renderPage(); }

els.undoBtn.addEventListener('click', undo);
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
});

/* ---------- Signature modal ---------- */
function openSigModal() {
  els.sigModal.classList.remove('hidden');
  const c = els.sigCanvas;
  const cctx = c.getContext('2d');
  cctx.clearRect(0,0,c.width,c.height);
  state._sigDrawing = false;
  state._sigPoints = [];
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
  // quadratic smoothing
  const mx = (sigLast.x + x)/2;
  const my = (sigLast.y + y)/2;
  cctx.quadraticCurveTo(sigLast.x, sigLast.y, mx, my);
  cctx.stroke();
  sigLast = { x, y };
});
els.sigCanvas.addEventListener('pointerup', () => { sigDrawing = false; });

els.saveSig.addEventListener('click', () => {
  state.signatureDataUrl = els.sigCanvas.toDataURL('image/png');
  els.sigModal.classList.add('hidden');
  state.placingSignature = true;
  toast('Tap on the page to place signature');
});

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
        // flatten page
        const pdfPage = await state.pdfDoc.getPage(pageNum);
        const scale = 2.5;
        const viewport = pdfPage.getViewport({ scale });
        const offCanvas = document.createElement('canvas');
        offCanvas.width = viewport.width;
        offCanvas.height = viewport.height;
        const octx = offCanvas.getContext('2d');
        await pdfPage.render({ canvasContext: octx, viewport }).promise;

        // draw overlays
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
        // copy page
        const [copied] = await newDoc.copyPages(srcDoc, [i]);
        newDoc.addPage(copied);
        const page = newDoc.getPage(newDoc.getPageCount()-1);

        // embed fonts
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
    a.download = state.originalName.replace(/\.pdf$/i, '') + '-patched.pdf';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Exported');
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
