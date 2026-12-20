// LumaCut — Application orchestration, non-destructive White Mask Layer Stack,
// live Magic Wand anti-aliasing, AE-style CC fx guide layer, and alpha PNG export.

import { initWasm } from './wasm-bridge.js';
import { createDefaultCC, CC_PRESETS, applyCC } from './cc.js';
import { CurvesEditor } from './curves.js';
import {
  WandScratch,
  computeLayerMask,
  compositeMaskStack,
  buildBorderSeeds,
  buildExportCanvas,
  colorDistance,
} from './engine.js';
import { StudioViewport } from './viewport.js';
import { StackHistory } from './history.js';
import { createSampleJpegBlob } from './sample.js';

const OVERLAY_ORDER = ['alpha', 'ruby', 'matteBW', 'dark', 'color'];

const $ = (id) => document.getElementById(id);

let nextLayerId = 1;
const layerMaskCache = new Map(); // id -> { rev, mask: Uint8Array }

const state = {
  hasImage: false,
  fileName: '',
  w: 0,
  h: 0,
  origRgba: null,     // Pristine imported RGBA bytes (never mutated!)
  ccRgba: null,       // Non-destructive CC-adjusted RGBA bytes
  finalAlpha: null,   // Master white mask (255) composited with all enabled layers
  lutR: new Uint8Array(256),
  lutG: new Uint8Array(256),
  lutB: new Uint8Array(256),
  histogram: new Uint32Array(256),

  // Non-destructive White Mask Layer Stack
  layers: [],
  selectedLayerId: null,
  soloLayerId: null,

  // Default tool parameters used when creating a new mask layer
  tool: 'wand',       // 'wand' | 'add' | 'restore' | 'pan'
  defaults: {
    tolerance: 28,
    ramp: 12,
    edgeAA: 75,
    smooth: 1,
    metric: 'redmean',
    contiguous: true,
    useCC: true,
    choke: 0,
    feather: 0,
  },
  defringe: 45,

  // Overlay & preview
  overlay: 'alpha',
  overlayOpacity: 65,
  checkerTone: 'light',
  edgeOutline: false,
  matteColor: [255, 0, 136],
  compareOriginal: false,
  pixelGrid: false,

  // Non-destructive CC guide layer
  cc: createDefaultCC(),
  includeCCOnExport: false,
  trimExport: false,
  trimPadding: 8,
};

const scratch = new WandScratch();
const history = new StackHistory();

let rafRender = 0;
let rafCC = 0;
let rafLayer = 0;
let toastTimer = 0;

// DOM references
const el = {
  fileInput: $('fileInput'),
  openBtn: $('openBtn'),
  sampleBtn: $('sampleBtn'),
  emptyOpenBtn: $('emptyOpenBtn'),
  emptySampleBtn: $('emptySampleBtn'),
  emptyState: $('emptyState'),
  dragOverlay: $('dragOverlay'),
  docName: $('docName'),
  docSep: $('docSep'),
  docDims: $('docDims'),
  undoBtn: $('undoBtn'),
  redoBtn: $('redoBtn'),
  exportBtn: $('exportBtn'),
  exportSideBtn: $('exportSideBtn'),
  copyPngBtn: $('copyPngBtn'),
  autoWhiteBtn: $('autoWhiteBtn'),
  resetMaskBtn: $('resetMaskBtn'),
  fitBtn: $('fitBtn'),
  wandHeading: $('wandHeading'),
  deselectLayerBtn: $('deselectLayerBtn'),
  maskList: $('maskList'),
  maskCountLabel: $('maskCountLabel'),
  clearLayersBtn: $('clearLayersBtn'),
  stage: $('stage'),
  canvas: $('viewportCanvas'),
  readoutText: $('readoutText'),
  compareBtn: $('compareBtn'),
  pixelGridBtn: $('pixelGridBtn'),
  zoomOutBtn: $('zoomOutBtn'),
  zoomInBtn: $('zoomInBtn'),
  zoomResetBtn: $('zoomResetBtn'),
  ccFxToggle: $('ccFxToggle'),
  ccQuickToggle: $('ccQuickToggle'),
  ccSection: $('ccSection'),
  ccHint: $('ccHint'),
  resetCCBtn: $('resetCCBtn'),
  resetCurveBtn: $('resetCurveBtn'),
  curvesCanvas: $('curvesCanvas'),
  tolSlider: $('tolSlider'),
  tolVal: $('tolVal'),
  rampSlider: $('rampSlider'),
  rampVal: $('rampVal'),
  edgeAASlider: $('edgeAASlider'),
  edgeAAVal: $('edgeAAVal'),
  smoothSlider: $('smoothSlider'),
  smoothVal: $('smoothVal'),
  metricSelect: $('metricSelect'),
  contiguousToggle: $('contiguousToggle'),
  wandUseCC: $('wandUseCC'),
  chokeSlider: $('chokeSlider'),
  chokeVal: $('chokeVal'),
  featherSlider: $('featherSlider'),
  featherVal: $('featherVal'),
  defringeSlider: $('defringeSlider'),
  defringeVal: $('defringeVal'),
  overlayOpacity: $('overlayOpacity'),
  overlayOpacityVal: $('overlayOpacityVal'),
  checkerToneBtn: $('checkerToneBtn'),
  edgeOutlineToggle: $('edgeOutlineToggle'),
  matteColorPicker: $('matteColorPicker'),
  ccWhite: $('ccWhite'),
  ccWhiteVal: $('ccWhiteVal'),
  ccBlack: $('ccBlack'),
  ccBlackVal: $('ccBlackVal'),
  ccExposure: $('ccExposure'),
  ccExposureVal: $('ccExposureVal'),
  ccContrast: $('ccContrast'),
  ccContrastVal: $('ccContrastVal'),
  ccHighlights: $('ccHighlights'),
  ccHighlightsVal: $('ccHighlightsVal'),
  ccShadows: $('ccShadows'),
  ccShadowsVal: $('ccShadowsVal'),
  ccGamma: $('ccGamma'),
  ccGammaVal: $('ccGammaVal'),
  ccSat: $('ccSat'),
  ccSatVal: $('ccSatVal'),
  exportIncludeCC: $('exportIncludeCC'),
  exportTrim: $('exportTrim'),
  trimPadRow: $('trimPadRow'),
  trimPadSlider: $('trimPadSlider'),
  trimPadVal: $('trimPadVal'),
  toast: $('toast'),
};

function showToast(msg) {
  el.toast.textContent = msg;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.hidden = true;
  }, 2200);
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16) || 0,
    parseInt(clean.slice(2, 4), 16) || 0,
    parseInt(clean.slice(4, 6), 16) || 0,
  ];
}

function getSelectedLayer() {
  if (state.selectedLayerId == null) return null;
  return state.layers.find((l) => l.id === state.selectedLayerId) || null;
}

function getActiveParams() {
  return getSelectedLayer() || state.defaults;
}

// Viewport
const viewport = new StudioViewport(el.stage, el.canvas, {
  getTool: () => state.tool,
  getCheckerTone: () => state.checkerTone,
  onCanvasClick: (x, y, e) => handleWandClick(x, y, e),
  onHover: (x, y) => updateReadout(x, y),
  onZoomChange: (s) => {
    el.zoomResetBtn.textContent = `${Math.round(s * 100)}%`;
  },
});

// Curves Editor
const curvesEditor = new CurvesEditor(el.curvesCanvas, {
  getCurves: () => state.cc.curves,
  getHistogram: () => (state.hasImage ? state.histogram : null),
  onChange: () => {
    if (!state.cc.enabled) setCCEnabled(true);
    scheduleCCUpdate();
  },
});

function setImageControlsEnabled(on) {
  el.exportBtn.disabled = !on;
  el.exportSideBtn.disabled = !on;
  el.copyPngBtn.disabled = !on;
  el.autoWhiteBtn.disabled = !on;
  el.resetMaskBtn.disabled = !on;
  el.fitBtn.disabled = !on;
  updateHistoryButtons();
}

function updateHistoryButtons() {
  el.undoBtn.disabled = !state.hasImage || !history.canUndo();
  el.redoBtn.disabled = !state.hasImage || !history.canRedo();
  el.clearLayersBtn.hidden = state.layers.length === 0;
}

function setTool(tool) {
  state.tool = tool;
  document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.tool === tool);
  });
  el.stage.classList.toggle('tool-pan', tool === 'pan');
}

function setOverlay(mode) {
  state.overlay = mode;
  document.querySelectorAll('.seg-btn[data-overlay]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.overlay === mode);
  });
  scheduleRender();
}

function setCCEnabled(enabled) {
  state.cc.enabled = enabled;
  el.ccFxToggle.classList.toggle('is-on', enabled);
  el.ccQuickToggle.classList.toggle('is-on', enabled);
  el.ccSection.classList.toggle('is-bypassed', !enabled);
  el.ccHint.textContent = enabled
    ? 'Guide layer active for wand precision. Toggle fx off before export to keep original pixels.'
    : 'CC bypassed — viewing pristine original pixels. All mask layers stay intact.';
  if (state.hasImage) {
    // Re-apply CC buffer for display ONLY — do NOT wipe cached mask layers when toggling fx!
    applyCC(
      state.origRgba,
      state.ccRgba,
      state.cc,
      state.lutR,
      state.lutG,
      state.lutB,
      state.histogram
    );
    curvesEditor.render();
    renderViewportNow();
  }
}

function syncWandControlsUI() {
  const layer = getSelectedLayer();
  const p = layer || state.defaults;

  el.wandHeading.textContent = layer ? layer.name : 'Magic Wand';
  el.deselectLayerBtn.hidden = !layer;

  el.tolSlider.value = String(p.tolerance);
  el.tolVal.textContent = String(p.tolerance);
  el.rampSlider.value = String(p.ramp);
  el.rampVal.textContent = String(p.ramp);
  el.edgeAASlider.value = String(p.edgeAA);
  el.edgeAAVal.textContent = `${p.edgeAA}%`;
  el.smoothSlider.value = String(p.smooth);
  el.smoothVal.textContent = String(p.smooth);
  el.metricSelect.value = p.metric;
  el.contiguousToggle.checked = Boolean(p.contiguous);
  el.wandUseCC.checked = Boolean(p.useCC);
  el.chokeSlider.value = String(p.choke);
  el.chokeVal.textContent = `${p.choke > 0 ? '+' : ''}${p.choke} px`;
  el.featherSlider.value = String(p.feather);
  el.featherVal.textContent = `${p.feather} px`;
}

function syncCCControlsUI() {
  const c = state.cc;
  el.ccWhite.value = String(c.whitePoint);
  el.ccWhiteVal.textContent = String(c.whitePoint);
  el.ccBlack.value = String(c.blackPoint);
  el.ccBlackVal.textContent = String(c.blackPoint);
  el.ccExposure.value = String(c.exposure);
  el.ccExposureVal.textContent = c.exposure > 0 ? `+${c.exposure}` : String(c.exposure);
  el.ccContrast.value = String(c.contrast);
  el.ccContrastVal.textContent = c.contrast > 0 ? `+${c.contrast}` : String(c.contrast);
  el.ccHighlights.value = String(c.highlights);
  el.ccHighlightsVal.textContent = c.highlights > 0 ? `+${c.highlights}` : String(c.highlights);
  el.ccShadows.value = String(c.shadows);
  el.ccShadowsVal.textContent = c.shadows > 0 ? `+${c.shadows}` : String(c.shadows);
  el.ccGamma.value = c.gamma.toFixed(2);
  el.ccGammaVal.textContent = c.gamma.toFixed(2);
  el.ccSat.value = String(c.saturation);
  el.ccSatVal.textContent = c.saturation > 0 ? `+${c.saturation}` : String(c.saturation);
  curvesEditor.render();
}

function getDisplayRgb() {
  return state.cc.enabled ? state.ccRgba : state.origRgba;
}

function getExportRgb() {
  return state.includeCCOnExport && state.cc.enabled ? state.ccRgba : state.origRgba;
}

/**
 * Ensures a layer's cached pixel mask matches its current rev and returns it.
 */
function ensureLayerMask(layer) {
  const n = state.w * state.h;
  const cached = layerMaskCache.get(layer.id);
  if (cached && cached.rev === layer.rev && cached.mask.length === n) {
    layer.cachedMask = cached.mask;
    return cached.mask;
  }

  const src = layer.useCC && state.cc.enabled ? state.ccRgba : state.origRgba;
  // Refresh seed RGB values from active source
  for (const sd of layer.seeds) {
    const off = (sd.y * state.w + sd.x) << 2;
    sd.r = src[off];
    sd.g = src[off + 1];
    sd.b = src[off + 2];
  }

  const buf = cached && cached.mask.length === n ? cached.mask : new Uint8Array(n);
  computeLayerMask(src, state.w, state.h, layer, scratch, buf);
  layerMaskCache.set(layer.id, { rev: layer.rev, mask: buf });
  layer.cachedMask = buf;
  return buf;
}

function recomputeStackAndRender() {
  if (!state.hasImage) return;
  for (const layer of state.layers) {
    if (!layer.cachedMask || !layerMaskCache.has(layer.id) || layerMaskCache.get(layer.id).rev !== layer.rev) {
      ensureLayerMask(layer);
    }
  }
  compositeMaskStack(state.layers, state.finalAlpha);
  renderViewportNow();
  updateHistoryButtons();
}

function renderMaskListUI() {
  const count = state.layers.length;
  el.maskCountLabel.textContent = `${count} ${count === 1 ? 'step' : 'steps'}`;
  el.clearLayersBtn.hidden = count === 0;

  if (count === 0) {
    el.maskList.innerHTML = '<div class="mask-empty">Click on the image with Magic Wand to add a non-destructive mask step.</div>';
    return;
  }

  // Render top-down (newest step at top, matching Photoshop/AE layer convention)
  const frag = document.createDocumentFragment();
  for (let idx = count - 1; idx >= 0; idx--) {
    const layer = state.layers[idx];
    const row = document.createElement('div');
    row.className = 'mask-item';
    if (layer.id === state.selectedLayerId) row.classList.add('is-selected');
    if (!layer.enabled) row.classList.add('is-disabled');
    row.setAttribute('role', 'listitem');

    // Eye toggle
    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = `mask-eye${layer.enabled ? '' : ' is-off'}`;
    eye.title = layer.enabled ? 'Hide mask layer' : 'Show mask layer';
    eye.innerHTML = layer.enabled
      ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>'
      : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';
    eye.addEventListener('click', (e) => {
      e.stopPropagation();
      layer.enabled = !layer.enabled;
      history.push(state.layers);
      renderMaskListUI();
      recomputeStackAndRender();
    });

    // Name + summary metadata
    const info = document.createElement('div');
    info.className = 'mask-info';
    const nameEl = document.createElement('span');
    nameEl.className = 'mask-name';
    nameEl.textContent = layer.name;
    const subEl = document.createElement('span');
    subEl.className = 'mask-sub mono';
    const scope = layer.contiguous ? 'Local' : 'Global';
    subEl.textContent = `Tol ${layer.tolerance} · AA ${layer.edgeAA}% · ${scope}`;
    info.appendChild(nameEl);
    info.appendChild(subEl);

    // Per-layer quick actions
    const actions = document.createElement('div');
    actions.className = 'mask-actions';

    const modeBtn = document.createElement('button');
    modeBtn.type = 'button';
    modeBtn.className = `mask-mini ${layer.mode === 'restore' ? 'mode-restore' : 'mode-cut'}`;
    modeBtn.title = layer.mode === 'restore' ? 'Restore pixels (click to switch to Cut)' : 'Cut background (click to switch to Restore)';
    modeBtn.textContent = layer.mode === 'restore' ? '+' : '−';
    modeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      layer.mode = layer.mode === 'restore' ? 'cut' : 'restore';
      history.push(state.layers);
      renderMaskListUI();
      recomputeStackAndRender();
    });

    const soloBtn = document.createElement('button');
    soloBtn.type = 'button';
    soloBtn.className = `mask-mini${state.soloLayerId === layer.id ? ' is-active' : ''}`;
    soloBtn.title = 'Solo this mask layer as B&W matte';
    soloBtn.textContent = 'S';
    soloBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.soloLayerId = state.soloLayerId === layer.id ? null : layer.id;
      renderMaskListUI();
      renderViewportNow();
    });

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'mask-mini';
    upBtn.title = 'Move step up';
    upBtn.textContent = '↑';
    upBtn.disabled = idx === count - 1;
    upBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (idx < state.layers.length - 1) {
        const tmp = state.layers[idx + 1];
        state.layers[idx + 1] = state.layers[idx];
        state.layers[idx] = tmp;
        history.push(state.layers);
        renderMaskListUI();
        recomputeStackAndRender();
      }
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'mask-mini del';
    delBtn.title = 'Delete mask layer';
    delBtn.textContent = '×';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.layers.splice(idx, 1);
      layerMaskCache.delete(layer.id);
      if (state.selectedLayerId === layer.id) {
        state.selectedLayerId = state.layers.length > 0 ? state.layers[state.layers.length - 1].id : null;
      }
      if (state.soloLayerId === layer.id) state.soloLayerId = null;
      history.push(state.layers);
      syncWandControlsUI();
      renderMaskListUI();
      recomputeStackAndRender();
    });

    actions.appendChild(modeBtn);
    actions.appendChild(soloBtn);
    actions.appendChild(upBtn);
    actions.appendChild(delBtn);

    row.appendChild(eye);
    row.appendChild(info);
    row.appendChild(actions);

    row.addEventListener('click', () => {
      state.selectedLayerId = layer.id;
      syncWandControlsUI();
      renderMaskListUI();
    });

    frag.appendChild(row);
  }
  el.maskList.innerHTML = '';
  el.maskList.appendChild(frag);
}

/**
 * Loads an image Blob/File into memory and initializes buffers cleanly.
 */
async function loadImageBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = url;
    });

    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) throw new Error('Invalid image dimensions');

    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const ctx = off.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;

    state.hasImage = true;
    state.fileName = fileName || 'image.jpg';
    state.w = w;
    state.h = h;
    state.origRgba = new Uint8ClampedArray(data);
    state.ccRgba = new Uint8ClampedArray(data.length);
    state.finalAlpha = new Uint8Array(w * h);
    state.finalAlpha.fill(255);
    state.layers = [];
    state.selectedLayerId = null;
    state.soloLayerId = null;
    layerMaskCache.clear();
    nextLayerId = 1;

    history.reset(state.layers);

    el.emptyState.hidden = true;
    el.docName.textContent = state.fileName;
    el.docSep.hidden = false;
    el.docDims.hidden = false;
    el.docDims.textContent = `${w} × ${h}`;

    viewport.setImageSize(w, h);
    applyCC(
      state.origRgba,
      state.ccRgba,
      state.cc,
      state.lutR,
      state.lutG,
      state.lutB,
      state.histogram
    );
    curvesEditor.resize();
    syncWandControlsUI();
    renderMaskListUI();
    renderViewportNow();
    setImageControlsEnabled(true);
    showToast(`Loaded ${w}×${h} image`);
  } catch {
    showToast('Could not read image file');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function recomputeCCNow() {
  if (!state.hasImage) return;
  applyCC(
    state.origRgba,
    state.ccRgba,
    state.cc,
    state.lutR,
    state.lutG,
    state.lutB,
    state.histogram
  );
  curvesEditor.render();

  // Live-update selected layer if it tracks CC while FX is ON
  const sel = getSelectedLayer();
  if (sel && sel.useCC && state.cc.enabled) {
    sel.rev++;
    ensureLayerMask(sel);
    compositeMaskStack(state.layers, state.finalAlpha);
  }
  renderViewportNow();
}

function scheduleCCUpdate() {
  if (!state.hasImage) return;
  if (rafCC) return;
  rafCC = requestAnimationFrame(() => {
    rafCC = 0;
    recomputeCCNow();
  });
}

function scheduleActiveLayerRecompute() {
  const layer = getSelectedLayer();
  if (!state.hasImage || !layer) return;
  if (rafLayer) return;
  rafLayer = requestAnimationFrame(() => {
    rafLayer = 0;
    ensureLayerMask(layer);
    compositeMaskStack(state.layers, state.finalAlpha);
    renderMaskListUI();
    renderViewportNow();
  });
}

function handleWandClick(x, y, e) {
  if (!state.hasImage) return;

  const mode = e.altKey || state.tool === 'restore' ? 'restore' : 'cut';
  const useCC = state.defaults.useCC && state.cc.enabled;
  const src = useCC ? state.ccRgba : state.origRgba;
  const off = (y * state.w + x) << 2;
  const seed = { x, y, r: src[off], g: src[off + 1], b: src[off + 2] };

  // Create a new non-destructive mask layer inheriting current defaults (or active layer's tuned settings)
  const base = state.defaults;
  const id = nextLayerId++;
  const label = mode === 'restore' ? `Mask ${id} · Restore` : `Mask ${id} · Cut`;
  const layer = {
    id,
    name: label,
    enabled: true,
    mode,
    useCC,
    seeds: [seed],
    tolerance: base.tolerance,
    ramp: base.ramp,
    edgeAA: base.edgeAA,
    smooth: base.smooth,
    metric: base.metric,
    contiguous: base.contiguous,
    choke: base.choke,
    feather: base.feather,
    rev: 1,
    cachedMask: null,
  };

  state.layers.push(layer);
  state.selectedLayerId = id;
  state.soloLayerId = null;
  ensureLayerMask(layer);
  compositeMaskStack(state.layers, state.finalAlpha);
  history.push(state.layers);

  syncWandControlsUI();
  renderMaskListUI();
  renderViewportNow();
  updateHistoryButtons();
}

function runAutoWhiteCorners() {
  if (!state.hasImage) return;
  const base = state.defaults;
  const useCC = base.useCC && state.cc.enabled;
  const src = useCC ? state.ccRgba : state.origRgba;
  const seeds = buildBorderSeeds(src, state.w, state.h, base.tolerance);

  const id = nextLayerId++;
  const layer = {
    id,
    name: `Mask ${id} · Corners`,
    enabled: true,
    mode: 'cut',
    useCC,
    seeds,
    tolerance: base.tolerance,
    ramp: base.ramp,
    edgeAA: base.edgeAA,
    smooth: base.smooth,
    metric: base.metric,
    contiguous: base.contiguous,
    choke: base.choke,
    feather: base.feather,
    rev: 1,
    cachedMask: null,
  };

  state.layers.push(layer);
  state.selectedLayerId = id;
  state.soloLayerId = null;
  ensureLayerMask(layer);
  compositeMaskStack(state.layers, state.finalAlpha);
  history.push(state.layers);

  syncWandControlsUI();
  renderMaskListUI();
  renderViewportNow();
  updateHistoryButtons();
  showToast(`Added corner mask (${seeds.length} seed${seeds.length === 1 ? '' : 's'})`);
}

function renderViewportNow() {
  if (!state.hasImage) return;
  const soloLayer = state.soloLayerId != null
    ? state.layers.find((l) => l.id === state.soloLayerId)
    : null;
  const soloMask = soloLayer ? ensureLayerMask(soloLayer) : null;

  viewport.renderFrame({
    rgb: getDisplayRgb(),
    alpha: state.finalAlpha,
    mode: state.overlay,
    overlayOpacity: state.overlayOpacity,
    matteColor: state.matteColor,
    showEdges: state.edgeOutline,
    defringe: state.defringe,
    compareOriginal: state.compareOriginal,
    soloMask,
  });
}

function scheduleRender() {
  if (!state.hasImage) return;
  if (rafRender) return;
  rafRender = requestAnimationFrame(() => {
    rafRender = 0;
    renderViewportNow();
  });
}

function updateReadout(x, y) {
  if (!state.hasImage || x < 0 || y < 0) {
    el.readoutText.textContent = state.hasImage ? `${state.w} × ${state.h}` : 'Ready';
    return;
  }
  const i = y * state.w + x;
  const off = i << 2;
  const rgb = getDisplayRgb();
  const r = rgb[off];
  const g = rgb[off + 1];
  const b = rgb[off + 2];
  const a = state.finalAlpha[i];

  let extra = '';
  const sel = getSelectedLayer();
  if (sel && sel.seeds.length > 0) {
    const sd = sel.seeds[0];
    const d = Math.round(colorDistance(r, g, b, sd.r, sd.g, sd.b, sel.metric));
    extra = `  ·  Δ ${d}`;
  }
  el.readoutText.textContent = `${x}, ${y}  ·  rgb(${r}, ${g}, ${b})  ·  α ${a}${extra}`;
}

function applyHistorySnapshot(snap) {
  if (!snap) return;
  state.layers = snap;
  if (state.selectedLayerId != null && !state.layers.some((l) => l.id === state.selectedLayerId)) {
    state.selectedLayerId = state.layers.length > 0 ? state.layers[state.layers.length - 1].id : null;
  }
  if (state.soloLayerId != null && !state.layers.some((l) => l.id === state.soloLayerId)) {
    state.soloLayerId = null;
  }
  for (const l of state.layers) {
    ensureLayerMask(l);
  }
  compositeMaskStack(state.layers, state.finalAlpha);
  syncWandControlsUI();
  renderMaskListUI();
  renderViewportNow();
  updateHistoryButtons();
}

function undoAction() {
  if (!state.hasImage) return;
  applyHistorySnapshot(history.undo());
}

function redoAction() {
  if (!state.hasImage) return;
  applyHistorySnapshot(history.redo());
}

function resetMask() {
  if (!state.hasImage || state.layers.length === 0) return;
  state.layers = [];
  state.selectedLayerId = null;
  state.soloLayerId = null;
  layerMaskCache.clear();
  state.finalAlpha.fill(255);
  history.push(state.layers);
  syncWandControlsUI();
  renderMaskListUI();
  renderViewportNow();
  updateHistoryButtons();
  showToast('Cleared all mask layers');
}

function getExportBlob() {
  return new Promise((resolve) => {
    const outCanvas = buildExportCanvas(
      getExportRgb(),
      state.finalAlpha,
      state.w,
      state.h,
      {
        defringe: state.defringe,
        trim: state.trimExport,
        trimPadding: state.trimPadding,
      }
    );
    outCanvas.toBlob((blob) => resolve({ blob, w: outCanvas.width, h: outCanvas.height }), 'image/png');
  });
}

async function downloadPng() {
  if (!state.hasImage) return;
  const { blob, w, h } = await getExportBlob();
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const baseName = state.fileName.replace(/\.[^.]+$/, '') || 'cutout';
  a.href = url;
  a.download = `${baseName}-alpha.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  const ccNote = state.includeCCOnExport && state.cc.enabled ? 'with CC baked' : 'original pixels';
  showToast(`Exported ${w}×${h} PNG (${ccNote})`);
}

async function copyPngToClipboard() {
  if (!state.hasImage) return;
  try {
    const { blob } = await getExportBlob();
    if (!blob) return;
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    showToast('Copied PNG to clipboard');
  } catch {
    showToast('Clipboard copy unavailable — use Download PNG');
  }
}

function bindSlider(inputEl, valEl, format, onValue) {
  inputEl.addEventListener('input', () => {
    const v = parseFloat(inputEl.value);
    valEl.textContent = format(v);
    onValue(v);
  });
}

function updateWandParam(key, value) {
  const layer = getSelectedLayer();
  if (layer) {
    layer[key] = value;
    layer.rev++;
    state.defaults[key] = value;
    scheduleActiveLayerRecompute();
  } else {
    state.defaults[key] = value;
  }
}

function bindUI() {
  // File import buttons
  const triggerOpen = () => el.fileInput.click();
  el.openBtn.addEventListener('click', triggerOpen);
  el.emptyOpenBtn.addEventListener('click', triggerOpen);
  el.fileInput.addEventListener('change', () => {
    const file = el.fileInput.files?.[0];
    if (file) loadImageBlob(file, file.name);
    el.fileInput.value = '';
  });

  const loadSample = async () => {
    const blob = await createSampleJpegBlob();
    if (blob) await loadImageBlob(blob, 'studio-vase-sample.jpg');
  };
  el.sampleBtn.addEventListener('click', loadSample);
  el.emptySampleBtn.addEventListener('click', loadSample);

  // Drag & Drop anywhere on window
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    el.dragOverlay.hidden = false;
  });
  window.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
  });
  window.addEventListener('dragleave', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) el.dragOverlay.hidden = true;
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    el.dragOverlay.hidden = true;
    const file = e.dataTransfer?.files?.[0];
    if (file && file.type.startsWith('image/')) {
      loadImageBlob(file, file.name);
    }
  });

  // Clipboard paste (Ctrl+V)
  window.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          loadImageBlob(file, 'pasted-image.png');
          break;
        }
      }
    }
  });

  // History & top actions
  el.undoBtn.addEventListener('click', undoAction);
  el.redoBtn.addEventListener('click', redoAction);
  el.resetMaskBtn.addEventListener('click', resetMask);
  el.clearLayersBtn.addEventListener('click', resetMask);
  el.autoWhiteBtn.addEventListener('click', runAutoWhiteCorners);
  el.fitBtn.addEventListener('click', () => viewport.fitToView());
  el.deselectLayerBtn.addEventListener('click', () => {
    state.selectedLayerId = null;
    syncWandControlsUI();
    renderMaskListUI();
  });

  el.exportBtn.addEventListener('click', downloadPng);
  el.exportSideBtn.addEventListener('click', downloadPng);
  el.copyPngBtn.addEventListener('click', copyPngToClipboard);

  // Left tools
  document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  });

  // Overlay mode tabs
  document.querySelectorAll('.seg-btn[data-overlay]').forEach((btn) => {
    btn.addEventListener('click', () => setOverlay(btn.dataset.overlay));
  });

  // Zoom controls
  el.zoomInBtn.addEventListener('click', () => viewport.setZoomCentered(viewport.scale * 1.25));
  el.zoomOutBtn.addEventListener('click', () => viewport.setZoomCentered(viewport.scale / 1.25));
  el.zoomResetBtn.addEventListener('click', () => viewport.setZoomCentered(1));

  el.pixelGridBtn.addEventListener('click', () => {
    state.pixelGrid = !state.pixelGrid;
    el.pixelGridBtn.classList.toggle('is-active', state.pixelGrid);
    viewport.setPixelGrid(state.pixelGrid);
  });

  // Compare original hold button
  const setCompare = (on) => {
    state.compareOriginal = on;
    el.compareBtn.classList.toggle('is-active', on);
    scheduleRender();
  };
  el.compareBtn.addEventListener('pointerdown', () => setCompare(true));
  window.addEventListener('pointerup', () => {
    if (state.compareOriginal) setCompare(false);
  });

  // Magic wand controls (non-destructive live editing of selected mask layer!)
  bindSlider(el.tolSlider, el.tolVal, (v) => String(v), (v) => updateWandParam('tolerance', v));
  bindSlider(el.rampSlider, el.rampVal, (v) => String(v), (v) => updateWandParam('ramp', v));
  bindSlider(el.edgeAASlider, el.edgeAAVal, (v) => `${v}%`, (v) => updateWandParam('edgeAA', v));
  bindSlider(el.smoothSlider, el.smoothVal, (v) => String(v), (v) => updateWandParam('smooth', v));
  el.metricSelect.addEventListener('change', () => updateWandParam('metric', el.metricSelect.value));
  el.contiguousToggle.addEventListener('change', () => updateWandParam('contiguous', el.contiguousToggle.checked));
  el.wandUseCC.addEventListener('change', () => updateWandParam('useCC', el.wandUseCC.checked));
  bindSlider(el.chokeSlider, el.chokeVal, (v) => `${v > 0 ? '+' : ''}${v} px`, (v) => updateWandParam('choke', v));
  bindSlider(el.featherSlider, el.featherVal, (v) => `${v} px`, (v) => updateWandParam('feather', v));
  bindSlider(el.defringeSlider, el.defringeVal, (v) => `${v}%`, (v) => {
    state.defringe = v;
    scheduleRender();
  });

  // Overlay controls
  bindSlider(el.overlayOpacity, el.overlayOpacityVal, (v) => `${v}%`, (v) => {
    state.overlayOpacity = v;
    scheduleRender();
  });
  el.checkerToneBtn.addEventListener('click', () => {
    state.checkerTone = state.checkerTone === 'light' ? 'dark' : 'light';
    el.checkerToneBtn.textContent = state.checkerTone === 'light' ? 'Light Grid' : 'Dark Grid';
    scheduleRender();
  });
  el.edgeOutlineToggle.addEventListener('change', () => {
    state.edgeOutline = el.edgeOutlineToggle.checked;
    scheduleRender();
  });
  el.matteColorPicker.addEventListener('input', () => {
    state.matteColor = hexToRgb(el.matteColorPicker.value);
    if (state.overlay !== 'color') setOverlay('color');
    else scheduleRender();
  });

  // CC FX toggles (AE-style)
  const toggleCC = () => setCCEnabled(!state.cc.enabled);
  el.ccFxToggle.addEventListener('click', toggleCC);
  el.ccQuickToggle.addEventListener('click', toggleCC);

  el.resetCCBtn.addEventListener('click', () => {
    const keepOn = state.cc.enabled;
    state.cc = createDefaultCC();
    state.cc.enabled = keepOn;
    syncCCControlsUI();
    scheduleCCUpdate();
  });

  // Curve tabs & reset
  document.querySelectorAll('.curve-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.curve-tab').forEach((b) => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      curvesEditor.setChannel(btn.dataset.channel);
    });
  });

  el.resetCurveBtn.addEventListener('click', () => {
    state.cc.curves[curvesEditor.channel] = [[0, 0], [255, 255]];
    curvesEditor.render();
    scheduleCCUpdate();
  });

  // CC Presets
  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fn = CC_PRESETS[btn.dataset.preset];
      if (!fn) return;
      const preset = fn();
      Object.assign(state.cc, preset);
      if (!state.cc.enabled) setCCEnabled(true);
      syncCCControlsUI();
      scheduleCCUpdate();
    });
  });

  // CC Sliders
  const bindCCSlider = (inputEl, valEl, key, fmt) => {
    bindSlider(inputEl, valEl, fmt, (v) => {
      state.cc[key] = v;
      if (!state.cc.enabled) setCCEnabled(true);
      scheduleCCUpdate();
    });
  };
  const signedFmt = (v) => (v > 0 ? `+${v}` : String(v));
  bindCCSlider(el.ccWhite, el.ccWhiteVal, 'whitePoint', (v) => String(v));
  bindCCSlider(el.ccBlack, el.ccBlackVal, 'blackPoint', (v) => String(v));
  bindCCSlider(el.ccExposure, el.ccExposureVal, 'exposure', signedFmt);
  bindCCSlider(el.ccContrast, el.ccContrastVal, 'contrast', signedFmt);
  bindCCSlider(el.ccHighlights, el.ccHighlightsVal, 'highlights', signedFmt);
  bindCCSlider(el.ccShadows, el.ccShadowsVal, 'shadows', signedFmt);
  bindCCSlider(el.ccGamma, el.ccGammaVal, 'gamma', (v) => v.toFixed(2));
  bindCCSlider(el.ccSat, el.ccSatVal, 'saturation', signedFmt);

  // Export options
  el.exportIncludeCC.addEventListener('change', () => {
    state.includeCCOnExport = el.exportIncludeCC.checked;
  });
  el.exportTrim.addEventListener('change', () => {
    state.trimExport = el.exportTrim.checked;
    el.trimPadRow.hidden = !state.trimExport;
    el.trimPadSlider.hidden = !state.trimExport;
  });
  bindSlider(el.trimPadSlider, el.trimPadVal, (v) => `${v} px`, (v) => {
    state.trimPadding = v;
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' && e.target.type === 'text') return;
    if (tag === 'SELECT') return;

    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redoAction();
      else undoAction();
      return;
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redoAction();
      return;
    }
    if (mod && e.key === '0') {
      e.preventDefault();
      viewport.fitToView();
      return;
    }
    if (mod && e.key === '1') {
      e.preventDefault();
      viewport.setZoomCentered(1);
      return;
    }
    if (mod && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      el.fileInput.click();
      return;
    }
    if (mod && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      downloadPng();
      return;
    }

    if (e.code === 'Space' && !e.repeat) {
      e.preventDefault();
      viewport.setSpacePan(true);
      return;
    }

    if (mod || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'w') setTool('wand');
    else if (k === 'h') setTool('pan');
    else if (k === 'c') setCCEnabled(!state.cc.enabled);
    else if (k === 'm') {
      const next = OVERLAY_ORDER[(OVERLAY_ORDER.indexOf(state.overlay) + 1) % OVERLAY_ORDER.length];
      setOverlay(next);
    } else if (k === 'o' && !e.repeat) {
      state.compareOriginal = true;
      el.compareBtn.classList.add('is-active');
      scheduleRender();
    } else if (k === 'escape' && state.soloLayerId != null) {
      state.soloLayerId = null;
      renderMaskListUI();
      renderViewportNow();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') viewport.setSpacePan(false);
    if (e.key.toLowerCase() === 'o' && state.compareOriginal) {
      state.compareOriginal = false;
      el.compareBtn.classList.remove('is-active');
      scheduleRender();
    }
  });

  window.addEventListener('resize', () => {
    curvesEditor.resize();
    if (state.hasImage) viewport.fitToView();
  });
}

// Boot
initWasm();
bindUI();
syncWandControlsUI();
syncCCControlsUI();
