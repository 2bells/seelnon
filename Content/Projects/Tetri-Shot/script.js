/**
 * TETRI-SHOT — Streamlined High-Speed Edition
 * Bitmask collision, precomputed rotations, offscreen sprite caching,
 * 7-bag randomizer, smooth smart-hover magnetism & landing preview.
 */

const NOOP_WORLD = {
    open() {},
    close() {},
    isOpen: () => false,
    recordAction() {},
    recordClassicLine() {}
};

const BOARD_WIDTH = 10;
const BOARD_HEIGHT = 20;
const BOARD_CELLS = BOARD_WIDTH * BOARD_HEIGHT;
const BLOCK_SIZE = 28;
const CANVAS_W = BOARD_WIDTH * BLOCK_SIZE;
const CANVAS_H = BOARD_HEIGHT * BLOCK_SIZE;
const FULL_ROW = (1 << BOARD_WIDTH) - 1;
const PANIC_TIME_START = 5.0;
const MAX_PARTICLES = 256;
const MAX_RINGS = 16;

const SCORE_TABLE = new Uint16Array([0, 100, 300, 500, 1000]);
const CLEAR_LABELS = ['', '', 'DOUBLE', 'TRIPLE', 'TETRIS!'];

const PALETTE_RETRO = ['#2ABCFF', '#6A14FF', '#FA6B37', '#FFF019', '#28FC4B', '#F7C138', '#F83882'];
const PALETTE_ALTUS = ['#ffcc00', '#c0c0c0', '#cd7f32', '#b8860b', '#8b4513', '#daa520', '#a0522d'];

// Base matrices ordered I, J, L, O, S, T, Z (ids 0..6)
const BASE_SHAPES = [
    [[1, 1, 1, 1]],
    [[1, 0, 0], [1, 1, 1]],
    [[0, 0, 1], [1, 1, 1]],
    [[1, 1], [1, 1]],
    [[0, 1, 1], [1, 1, 0]],
    [[0, 1, 0], [1, 1, 1]],
    [[1, 1, 0], [0, 1, 1]]
];

function rotateMatrixCW(m) {
    const h = m.length;
    const w = m[0].length;
    const out = new Array(w);
    for (let c = 0; c < w; c++) {
        const row = new Array(h);
        for (let r = 0; r < h; r++) {
            row[r] = m[h - 1 - r][c];
        }
        out[c] = row;
    }
    return out;
}

function compileShape(matrix) {
    const h = matrix.length;
    const w = matrix[0].length;
    const rows = new Uint16Array(h);
    const cellList = [];
    for (let r = 0; r < h; r++) {
        let mask = 0;
        for (let c = 0; c < w; c++) {
            if (matrix[r][c]) {
                mask |= 1 << c;
                cellList.push(c, r);
            }
        }
        rows[r] = mask;
    }
    return { w, h, rows, cells: new Int8Array(cellList) };
}

// Precompute all 4 rotations for all 7 piece types once at startup
const SHAPES = BASE_SHAPES.map((base) => {
    const rots = new Array(4);
    let m = base;
    for (let i = 0; i < 4; i++) {
        rots[i] = compileShape(m);
        m = rotateMatrixCW(m);
    }
    return rots;
});

function isInteractiveTarget(target) {
    return target instanceof Element && Boolean(target.closest('button, input, label, select, textarea, a, .sfx-control'));
}

/**
 * BRUTALIST 8-BIT AUDIO ENGINE
 */
class AudioManager {
    constructor(initialVolume = 1) {
        this.ctx = null;
        this.volume = Math.max(0, Math.min(1, initialVolume));
    }

    setVolume(v) {
        this.volume = Math.max(0, Math.min(1, v));
    }

    init() {
        if (this.ctx) {
            if (this.ctx.state === 'suspended') this.ctx.resume();
            return;
        }
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) this.ctx = new AC();
    }

    playSfx(type) {
        if (!this.ctx || this.volume <= 0) return;
        if (this.ctx.state === 'suspended') this.ctx.resume();

        const now = this.ctx.currentTime;
        switch (type) {
            case 'spawn':
                this.sweep('square', 460, 120, 0.085, 0.045, now, true);
                break;
            case 'panic':
                this.sweep('sawtooth', 220, 110, 0.15, 0.09, now, false);
                break;
            case 'land':
                this.sweep('triangle', 88, 38, 0.12, 0.13, now, true);
                break;
            case 'clear':
                this.tone('square', 130, 0.12, 0.07, now);
                this.tone('square', 175, 0.14, 0.07, now + 0.05);
                break;
            case 'tetris':
                this.tone('square', 110, 0.18, 0.075, now);
                this.tone('square', 147, 0.18, 0.075, now + 0.08);
                this.tone('square', 185, 0.18, 0.075, now + 0.16);
                this.tone('square', 220, 0.28, 0.085, now + 0.24);
                break;
            case 'click':
                this.tone('square', 1180, 0.045, 0.03, now);
                break;
            case 'rotate':
                this.sweep('square', 330, 620, 0.045, 0.026, now, false);
                break;
            case 'hold':
                this.sweep('triangle', 520, 290, 0.06, 0.045, now, false);
                break;
            case 'gameover':
                this.sweep('sawtooth', 220, 52, 0.5, 0.09, now, false);
                break;
        }
    }

    sweep(wave, f0, f1, dur, vol, start, exp) {
        const scaled = vol * this.volume;
        if (scaled <= 0.0005) return;
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = wave;
        osc.frequency.setValueAtTime(f0, start);
        if (exp) osc.frequency.exponentialRampToValueAtTime(f1, start + dur);
        else osc.frequency.linearRampToValueAtTime(f1, start + dur);
        gain.gain.setValueAtTime(scaled, start);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(start);
        osc.stop(start + dur);
    }

    tone(wave, freq, dur, vol, start) {
        const scaled = vol * this.volume;
        if (scaled <= 0.0005) return;
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = wave;
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(scaled, start);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(start);
        osc.stop(start + dur);
    }
}

class Game {
    constructor() {
        const savedVol = localStorage.getItem('tetri-shot-volume');
        const initialVol = savedVol !== null ? Math.max(0, Math.min(100, parseInt(savedVol, 10) || 0)) : 100;
        this.audio = new AudioManager(initialVol / 100);
        this.world = NOOP_WORLD;
        this.hasWorld = false;
        this.worldLoadPromise = this.loadOptionalWorld();

        // Cache all DOM elements once (zero per-frame getElementById calls)
        this.canvas = document.getElementById('game-canvas');
        this.ctx = this.canvas.getContext('2d');
        this.nextCanvas = document.getElementById('next-canvas');
        this.nextCtx = this.nextCanvas.getContext('2d');
        this.holdCanvas = document.getElementById('hold-canvas');
        this.holdCtx = this.holdCanvas.getContext('2d');
        this.controlCanvas = document.getElementById('control-canvas');
        this.controlCtx = this.controlCanvas ? this.controlCanvas.getContext('2d') : null;

        this.elHighscore = document.getElementById('highscore-val');
        this.elScore = document.getElementById('score-val');
        this.elFinalScore = document.getElementById('final-score');
        this.elLines = document.getElementById('lines-val');
        this.elTime = document.getElementById('time-val');
        this.elMult = document.getElementById('multiplier-val');
        this.elTimer = document.getElementById('timer-val');
        this.elClockHand = document.getElementById('clock-hand');
        this.elPanicClock = document.getElementById('panic-clock');
        this.elStartScreen = document.getElementById('start-screen');
        this.elPauseScreen = document.getElementById('pause-screen');
        this.elGameOver = document.getElementById('game-over');
        this.elPauseBtn = document.getElementById('pause-btn');
        this.elThemeBtn = document.getElementById('theme-toggle');
        this.elPracticeBtn = document.getElementById('practice-btn');
        this.elSfxSlider = document.getElementById('sfx-slider');
        this.elSfxVal = document.getElementById('sfx-val');

        if (this.elSfxSlider) this.elSfxSlider.value = String(initialVol);
        if (this.elSfxVal) this.elSfxVal.textContent = `${initialVol}%`;

        // Load theme preference
        this.isAltus = localStorage.getItem('tetri-shot-theme') === 'altus';
        if (this.isAltus) {
            document.body.classList.add('altus');
            if (this.elThemeBtn) this.elThemeBtn.textContent = 'RETRO MODE';
        }
        this.palette = this.isAltus ? PALETTE_ALTUS : PALETTE_RETRO;

        // Load highscore
        this.highscore = parseInt(localStorage.getItem('tetri-shot-highscore'), 10) || 0;
        this.elHighscore.textContent = this.highscore.toLocaleString();

        // Crisp HiDPI canvas setup
        this.dpr = 1;
        this.resizeCanvas();
        this.sprites = new Array(7);
        this.bgCanvas = document.createElement('canvas');
        this.rebuildRenderCache();

        // Cached canvas bounding rect for zero-reflow pointer tracking
        this.canvasRect = this.canvas.getBoundingClientRect();

        // Flat typed board storage + 10-bit row bitmasks
        this.grid = new Uint8Array(BOARD_CELLS); // 0 = empty, 1..7 = typeId + 1
        this.rowMask = new Uint16Array(BOARD_HEIGHT);
        this.activeMask = new Uint16Array(BOARD_HEIGHT);
        this.combinedMask = new Uint16Array(BOARD_HEIGHT);

        // Fixed-size typed particle pool (zero GC / zero splice)
        this.pX = new Float32Array(MAX_PARTICLES);
        this.pY = new Float32Array(MAX_PARTICLES);
        this.pVX = new Float32Array(MAX_PARTICLES);
        this.pVY = new Float32Array(MAX_PARTICLES);
        this.pLife = new Float32Array(MAX_PARTICLES);
        this.pColor = new Uint8Array(MAX_PARTICLES);
        this.pCount = 0;

        // Small spawn-ring FX pool
        this.rings = [];
        this.flashes = [];
        this.popups = [];

        // State & dirty-tracked UI cache
        this.score = 0;
        this.lines = 0;
        this.multiplier = 1.0;
        this.panicTime = PANIC_TIME_START;
        this.gameTime = 0;
        this.state = 'START';
        this.isPracticeMode = false;
        this.wasPracticeUsedInRun = false;
        this.shake = 0;
        this.lastSec = -1;
        this.lastPanicPct = -1;
        this.lastPanicZone = -1;
        this.lastClockDeg = -1;

        // 7-bag randomizer
        this.bag = [];
        this.activePieces = [];
        this.currentPiece = this.nextFromBag();
        this.nextPieces = [this.nextFromBag(), this.nextFromBag(), this.nextFromBag()];
        this.holdType = -1;

        // Pointer & smooth hover state
        this.cursorCellX = BOARD_WIDTH * 0.5;
        this.cursorCellY = 4;
        this.hasPointer = false;
        this.ghostDrawX = 4;
        this.ghostDrawY = 4;
        this.ghostInit = false;
        this.lastWheelTime = 0;
        this.lastTime = 0;

        // Cached smart target for current frame
        this.target = { x: 4, y: 4, snapped: false, landingY: 4 };

        this.initEvents();
        this.updateUI();
        this.loop(0);
    }

    async loadOptionalWorld() {
        try {
            const mod = await import('./tetri-world/index.js');
            if (!mod || typeof mod.createTetriWorld !== 'function') return false;
            const instance = mod.createTetriWorld(this.audio, () => this.refreshRect());
            if (!instance || typeof instance.open !== 'function' || typeof instance.isOpen !== 'function') {
                return false;
            }
            this.world = instance;
            this.hasWorld = true;
            return true;
        } catch {
            this.world = NOOP_WORLD;
            this.hasWorld = false;
            return false;
        }
    }

    async openWorldOrEngage(fromStart = false) {
        this.audio.init();
        this.audio.playSfx('click');
        if (this.worldLoadPromise) await this.worldLoadPromise;

        if (this.hasWorld) {
            try {
                this.world.open('map');
                return;
            } catch {
                this.world = NOOP_WORLD;
                this.hasWorld = false;
            }
        }

        // World module unavailable: engage the main game directly
        if (fromStart || this.state === 'START') {
            this.elStartScreen.classList.add('hidden');
            this.elGameOver.classList.add('hidden');
            this.elPauseScreen.classList.add('hidden');
            this.reset();
            this.state = 'PLAYING';
            if (this.elPauseBtn) this.elPauseBtn.textContent = 'PAUSE';
            this.refreshRect();
        } else if (this.state === 'PAUSED') {
            this.togglePause();
        }
    }

    resizeCanvas() {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        this.dpr = dpr;
        this.canvas.width = CANVAS_W * dpr;
        this.canvas.height = CANVAS_H * dpr;
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.ctx.imageSmoothingEnabled = false;
    }

    rebuildRenderCache() {
        this.palette = this.isAltus ? PALETTE_ALTUS : PALETTE_RETRO;

        // Pre-render the 7 beveled block sprites
        for (let t = 0; t < 7; t++) {
            const c = document.createElement('canvas');
            c.width = BLOCK_SIZE;
            c.height = BLOCK_SIZE;
            const g = c.getContext('2d');
            g.fillStyle = this.palette[t];
            g.fillRect(0, 0, BLOCK_SIZE, BLOCK_SIZE);

            // Crisp retro pixel bevel
            g.fillStyle = 'rgba(255,255,255,0.32)';
            g.fillRect(0, 0, BLOCK_SIZE, 3);
            g.fillRect(0, 0, 3, BLOCK_SIZE);

            g.fillStyle = 'rgba(0,0,0,0.32)';
            g.fillRect(0, BLOCK_SIZE - 3, BLOCK_SIZE, 3);
            g.fillRect(BLOCK_SIZE - 3, 0, 3, BLOCK_SIZE);

            g.strokeStyle = '#000';
            g.lineWidth = 1;
            g.strokeRect(0.5, 0.5, BLOCK_SIZE - 1, BLOCK_SIZE - 1);
            this.sprites[t] = c;
        }

        // Pre-render static grid lines into one blitted offscreen canvas
        this.bgCanvas.width = CANVAS_W;
        this.bgCanvas.height = CANVAS_H;
        const bg = this.bgCanvas.getContext('2d');
        bg.clearRect(0, 0, CANVAS_W, CANVAS_H);
        bg.strokeStyle = this.isAltus ? 'rgba(218,165,32,0.06)' : 'rgba(255,255,255,0.04)';
        bg.lineWidth = 1;
        bg.beginPath();
        for (let c = 0; c <= BOARD_WIDTH; c++) {
            const x = c * BLOCK_SIZE + 0.5;
            bg.moveTo(x, 0);
            bg.lineTo(x, CANVAS_H);
        }
        for (let r = 0; r <= BOARD_HEIGHT; r++) {
            const y = r * BLOCK_SIZE + 0.5;
            bg.moveTo(0, y);
            bg.lineTo(CANVAS_W, y);
        }
        bg.stroke();
    }

    refreshRect() {
        this.canvasRect = this.canvas.getBoundingClientRect();
    }

    // Modern 7-bag randomizer (never starves you of I-pieces or floods Z/S)
    nextFromBag() {
        if (this.bag.length === 0) {
            this.bag = [0, 1, 2, 3, 4, 5, 6];
            for (let i = 6; i > 0; i--) {
                const j = (Math.random() * (i + 1)) | 0;
                const tmp = this.bag[i];
                this.bag[i] = this.bag[j];
                this.bag[j] = tmp;
            }
        }
        return { type: this.bag.pop(), rot: 0 };
    }

    getRot(piece) {
        return SHAPES[piece.type][piece.rot];
    }

    rotateCurrent(clockwise = true) {
        if (this.state !== 'PLAYING') return;
        this.currentPiece.rot = (this.currentPiece.rot + (clockwise ? 1 : 3)) & 3;
        this.audio.playSfx('rotate');
        this.updateSmartTarget();
        this.drawControl();
    }

    holdAction() {
        if (this.state !== 'PLAYING') return;
        this.audio.playSfx('hold');

        const curType = this.currentPiece.type;
        if (this.holdType === -1) {
            this.holdType = curType;
            this.currentPiece = this.nextPieces.shift();
            this.nextPieces.push(this.nextFromBag());
        } else {
            this.currentPiece = { type: this.holdType, rot: 0 };
            this.holdType = curType;
        }
        this.updateSmartTarget();
        this.drawNext();
        this.drawHold();
        this.drawControl();
    }

    initEvents() {
        const updatePointer = (e) => {
            const rect = this.canvasRect;
            if (!rect.width || !rect.height) return;
            const cx = ((e.clientX - rect.left) / rect.width) * BOARD_WIDTH;
            const cy = ((e.clientY - rect.top) / rect.height) * BOARD_HEIGHT;
            this.cursorCellX = cx;
            this.cursorCellY = cy;
            this.hasPointer = true;
            if (!this.ghostInit && this.state === 'PLAYING') {
                const rot = this.getRot(this.currentPiece);
                this.ghostDrawX = Math.max(0, Math.min(BOARD_WIDTH - rot.w, Math.round(cx - rot.w * 0.5)));
                this.ghostDrawY = Math.max(0, Math.min(BOARD_HEIGHT - rot.h, Math.round(cy - rot.h * 0.5)));
                this.ghostInit = true;
            }
        };

        window.addEventListener('pointermove', updatePointer, { passive: true });
        window.addEventListener('resize', () => {
            this.resizeCanvas();
            this.refreshRect();
        }, { passive: true });
        window.addEventListener('scroll', () => this.refreshRect(), { passive: true });

        // Click anywhere outside UI controls to launch/rotate/hold
        window.addEventListener('pointerdown', (e) => {
            if (this.world.isOpen() || isInteractiveTarget(e.target)) return;
            this.audio.init();
            this.refreshRect();
            updatePointer(e);
            if (this.state !== 'PLAYING') return;

            if (e.button === 2) {
                this.rotateCurrent(true);
            } else if (e.button === 1) {
                e.preventDefault();
                this.holdAction();
            } else if (e.button === 0) {
                this.shoot();
            }
        });

        window.addEventListener('contextmenu', (e) => {
            if (!this.world.isOpen() && this.state === 'PLAYING' && !isInteractiveTarget(e.target)) {
                e.preventDefault();
            }
        });

        // Scroll wheel rotates cleanly with light trackpad debounce
        window.addEventListener('wheel', (e) => {
            if (this.world.isOpen() || this.state !== 'PLAYING' || isInteractiveTarget(e.target)) return;
            e.preventDefault();
            const now = performance.now();
            if (now - this.lastWheelTime < 75) return;
            this.lastWheelTime = now;
            this.audio.init();
            this.rotateCurrent(e.deltaY > 0);
        }, { passive: false });

        if (this.elSfxSlider) {
            this.elSfxSlider.addEventListener('input', () => {
                const v = Math.max(0, Math.min(100, parseInt(this.elSfxSlider.value, 10) || 0));
                this.audio.setVolume(v / 100);
                if (this.elSfxVal) this.elSfxVal.textContent = `${v}%`;
                localStorage.setItem('tetri-shot-volume', String(v));
            });
            this.elSfxSlider.addEventListener('change', () => {
                this.audio.init();
                this.audio.playSfx('click');
            });
        }

        window.addEventListener('keydown', (e) => {
            if (e.repeat || this.world.isOpen()) return;
            this.audio.init();
            const k = e.key;
            if (e.code === 'Space' || k === 'e' || k === 'E' || k === 'ArrowUp') {
                if (this.state === 'PLAYING') e.preventDefault();
                this.rotateCurrent(true);
            } else if (k === 'w' || k === 'W') {
                this.rotateCurrent(false);
            } else if (k === 'c' || k === 'C' || k === 'Shift') {
                this.holdAction();
            } else if (k === 'Escape' || k === 'p' || k === 'P') {
                this.togglePause();
            }
        });

        document.getElementById('start-btn').onclick = () => {
            this.audio.init();
            this.audio.playSfx('click');
            this.elStartScreen.classList.add('hidden');
            this.reset();
            this.state = 'PLAYING';
            this.refreshRect();
        };

        document.getElementById('restart-btn').onclick = () => {
            this.audio.playSfx('click');
            this.elGameOver.classList.add('hidden');
            this.reset();
            this.state = 'PLAYING';
            this.refreshRect();
        };

        if (this.elPauseBtn) this.elPauseBtn.onclick = () => this.togglePause();
        const resumeBtn = document.getElementById('resume-btn');
        if (resumeBtn) resumeBtn.onclick = () => this.togglePause();

        const worldBtn = document.getElementById('world-btn');
        if (worldBtn) {
            worldBtn.onclick = () => this.openWorldOrEngage(false);
        }

        const startWorldBtn = document.getElementById('start-world-btn');
        if (startWorldBtn) {
            startWorldBtn.onclick = () => this.openWorldOrEngage(true);
        }

        const pauseRestartBtn = document.getElementById('pause-restart-btn');
        if (pauseRestartBtn) {
            pauseRestartBtn.onclick = () => {
                this.audio.playSfx('click');
                this.elPauseScreen.classList.add('hidden');
                this.reset();
                this.state = 'PLAYING';
                if (this.elPauseBtn) this.elPauseBtn.textContent = 'PAUSE';
                this.refreshRect();
            };
        }

        if (this.elThemeBtn) {
            this.elThemeBtn.onclick = () => {
                this.audio.playSfx('click');
                this.isAltus = document.body.classList.toggle('altus');
                this.elThemeBtn.textContent = this.isAltus ? 'RETRO MODE' : 'NIGHT MODE';
                localStorage.setItem('tetri-shot-theme', this.isAltus ? 'altus' : 'retro');
                this.lastPanicZone = -1;
                this.rebuildRenderCache();
                this.updateUI();
            };
        }

        const rotCw = document.getElementById('rot-cw');
        const rotCcw = document.getElementById('rot-ccw');
        if (rotCw) rotCw.onclick = () => this.rotateCurrent(true);
        if (rotCcw) rotCcw.onclick = () => this.rotateCurrent(false);

        if (this.elPracticeBtn) {
            this.elPracticeBtn.onclick = () => {
                this.audio.playSfx('click');
                this.isPracticeMode = !this.isPracticeMode;
                if (this.isPracticeMode) {
                    this.wasPracticeUsedInRun = true;
                    document.body.classList.add('practice-mode');
                } else {
                    document.body.classList.remove('practice-mode');
                }
                this.elPracticeBtn.textContent = this.isPracticeMode ? 'PRACTICE: ON' : 'PRACTICE: OFF';
                this.updateUI();
            };
        }
    }

    togglePause() {
        if (this.state === 'START' || this.state === 'GAMEOVER') return;
        this.audio.playSfx('click');
        if (this.state === 'PAUSED') {
            this.state = 'PLAYING';
            if (this.elPauseBtn) this.elPauseBtn.textContent = 'PAUSE';
            this.elPauseScreen.classList.add('hidden');
            this.refreshRect();
        } else {
            this.state = 'PAUSED';
            if (this.elPauseBtn) this.elPauseBtn.textContent = 'RESUME';
            this.elPauseScreen.classList.remove('hidden');
        }
    }

    reset() {
        this.grid.fill(0);
        this.rowMask.fill(0);
        this.activeMask.fill(0);
        this.combinedMask.fill(0);

        this.pCount = 0;
        this.rings.length = 0;
        this.flashes.length = 0;
        this.popups.length = 0;
        this.shake = 0;

        this.score = 0;
        this.lines = 0;
        this.multiplier = 1.0;
        this.gameTime = 0;
        this.panicTime = PANIC_TIME_START;
        this.wasPracticeUsedInRun = this.isPracticeMode;

        this.lastSec = -1;
        this.lastPanicPct = -1;
        this.lastPanicZone = -1;
        this.lastClockDeg = -1;

        this.bag.length = 0;
        this.activePieces.length = 0;
        this.currentPiece = this.nextFromBag();
        this.nextPieces = [this.nextFromBag(), this.nextFromBag(), this.nextFromBag()];
        this.holdType = -1;
        this.ghostInit = false;

        this.updateClockDOM(0);
        this.elTime.textContent = '0:00';
        this.updateSmartTarget();
        this.updateUI();
    }

    // Rebuilds 10-bit occupancy bitmasks for active pieces + combined board
    rebuildCombinedMask() {
        const am = this.activeMask;
        am.fill(0);
        const list = this.activePieces;
        for (let i = 0; i < list.length; i++) {
            const p = list[i];
            const rows = SHAPES[p.type][p.rot].rows;
            const py = p.y;
            const px = p.x;
            for (let r = 0; r < rows.length; r++) {
                const ny = py + r;
                if (ny >= 0 && ny < BOARD_HEIGHT) {
                    am[ny] |= rows[r] << px;
                }
            }
        }
        const rm = this.rowMask;
        const cm = this.combinedMask;
        for (let r = 0; r < BOARD_HEIGHT; r++) {
            cm[r] = rm[r] | am[r];
        }
    }

    // Pure bitwise collision check against any 10-bit row mask array
    collidesMask(maskArr, x, y, rot) {
        if (x < 0 || x + rot.w > BOARD_WIDTH || y + rot.h > BOARD_HEIGHT) return true;
        const rows = rot.rows;
        const len = rows.length;
        for (let r = 0; r < len; r++) {
            const ny = y + r;
            if (ny < 0) continue;
            if (maskArr[ny] & (rows[r] << x)) return true;
        }
        return false;
    }

    // Counts how many block edges touch walls/floor/static stack (for snug tuck feel)
    countContactEdges(x, y, rot) {
        const rm = this.rowMask;
        const cells = rot.cells;
        let touches = 0;
        for (let i = 0; i < cells.length; i += 2) {
            const nx = x + cells[i];
            const ny = y + cells[i + 1];
            if (ny >= BOARD_HEIGHT - 1 || (ny + 1 >= 0 && (rm[ny + 1] & (1 << nx)))) touches++;
            if (nx === 0 || (ny >= 0 && (rm[ny] & (1 << (nx - 1))))) touches++;
            if (nx === BOARD_WIDTH - 1 || (ny >= 0 && (rm[ny] & (1 << (nx + 1))))) touches++;
        }
        return touches;
    }

    /**
     * SMART HOVER RESOLVER
     * Uses continuous sub-cell cursor distance + pure bitwise collision over all
     * 200 board slots (< 0.005ms). Pushes upward when aiming into a block and
     * gently magnetizes into tight 1-cell gaps touching existing walls/blocks.
     */
    updateSmartTarget() {
        this.rebuildCombinedMask();
        const rot = this.getRot(this.currentPiece);
        const pw = rot.w;
        const ph = rot.h;
        const maxX = BOARD_WIDTH - pw;
        const maxY = BOARD_HEIGHT - ph;

        // Floating-point top-left so cursor sits cleanly at the piece center
        const rawFX = this.cursorCellX - pw * 0.5;
        const rawFY = this.cursorCellY - ph * 0.5;
        const floatX = rawFX < 0 ? 0 : rawFX > maxX ? maxX : rawFX;
        const floatY = rawFY < 0 ? 0 : rawFY > maxY ? maxY : rawFY;
        const anchorX = Math.round(floatX);
        const anchorY = Math.round(floatY);

        const cm = this.combinedMask;

        // Fast path: cursor anchor itself is valid
        if (!this.collidesMask(cm, anchorX, anchorY, rot)) {
            this.target = { x: anchorX, y: anchorY };
            return;
        }

        let bestX = -1;
        let bestY = -1;
        let bestScore = Infinity;

        for (let cy = 0; cy <= maxY; cy++) {
            const dyF = cy - floatY;
            const dyF2 = dyF * dyF;
            const dyI = cy - anchorY;
            // Quick lower-bound reject before inner loop
            if (dyF2 - 0.12 > bestScore) continue;

            for (let cx = 0; cx <= maxX; cx++) {
                const dxF = cx - floatX;
                const distSq = dxF * dxF + dyF2;
                if (distSq - 0.12 > bestScore) continue;

                // Small directional bias: prefer pushing straight up above blocks,
                // then diagonally up, sideways, and downward last.
                let bias;
                if (dyI < 0 && cx === anchorX) bias = -0.06;
                else if (dyI < 0) bias = -0.02;
                else if (dyI === 0) bias = 0.03;
                else bias = 0.14;

                let score = distSq + bias;
                if (score >= bestScore && score - 0.08 >= bestScore) continue;

                if (this.collidesMask(cm, cx, cy, rot)) continue;

                // Gentle magnetism toward snug gaps close to the pointer
                if (distSq <= 2.25) {
                    const touches = this.countContactEdges(cx, cy, rot);
                    if (touches >= 3) score -= 0.07;
                }

                if (score < bestScore) {
                    bestScore = score;
                    bestX = cx;
                    bestY = cy;
                }
            }
        }

        this.target = bestX === -1 ? null : { x: bestX, y: bestY };
    }

    shoot() {
        if (!this.currentPiece) return;
        this.updateSmartTarget();
        if (!this.target) return;

        const { x: targetX, y: targetY } = this.target;
        const piece = this.currentPiece;
        const rot = SHAPES[piece.type][piece.rot];

        this.audio.playSfx('spawn');
        this.world.recordAction();
        this.spawnRing(targetX, targetY, rot.w, rot.h, piece.type);

        // Settle immediately ONLY if resting on static grid/floor
        if (this.collidesMask(this.rowMask, targetX, targetY + 1, rot)) {
            this.placePiece(targetX, targetY, piece.type, piece.rot);
        } else {
            this.activePieces.push({
                type: piece.type,
                rot: piece.rot,
                x: targetX,
                y: targetY,
                drawY: targetY,
                fallTimer: 0
            });
            this.shake = Math.max(this.shake, 1.8);
        }

        this.currentPiece = this.nextPieces.shift();
        this.nextPieces.push(this.nextFromBag());
        this.panicTime = this.getPanicDuration();
        this.updateSmartTarget();
        this.drawNext();
        this.drawControl();
    }

    getPanicDuration() {
        return Math.max(1.0, PANIC_TIME_START / (1 + (this.multiplier - 1) * 0.5));
    }

    autoDump() {
        if (this.nextPieces.length === 0) return;
        this.audio.playSfx('panic');

        const dump = this.nextPieces.shift();
        this.nextPieces.push(this.nextFromBag());
        const rot = SHAPES[dump.type][dump.rot];

        this.rebuildCombinedMask();
        const maxX = BOARD_WIDTH - rot.w;
        const randomX = Math.floor(Math.random() * (maxX + 1));

        if (this.collidesMask(this.combinedMask, randomX, 0, rot)) {
            this.gameOver();
            return;
        }

        this.activePieces.push({
            type: dump.type,
            rot: dump.rot,
            x: randomX,
            y: 0,
            drawY: -0.6,
            fallTimer: 0
        });
        this.panicTime = this.getPanicDuration();
        this.drawNext();
    }

    placePiece(x, y, type, rotIdx) {
        this.audio.playSfx('land');
        const rot = SHAPES[type][rotIdx];

        let finalY = y;
        const maxY = BOARD_HEIGHT - rot.h;
        while (finalY < maxY && !this.collidesMask(this.rowMask, x, finalY + 1, rot)) {
            finalY++;
        }

        const cells = rot.cells;
        const val = type + 1;
        for (let i = 0; i < cells.length; i += 2) {
            const nx = x + cells[i];
            const ny = finalY + cells[i + 1];
            if (ny >= 0 && ny < BOARD_HEIGHT) {
                this.grid[ny * BOARD_WIDTH + nx] = val;
                this.rowMask[ny] |= 1 << nx;
                this.spawnParticles(
                    nx * BLOCK_SIZE + BLOCK_SIZE * 0.5,
                    ny * BLOCK_SIZE + BLOCK_SIZE,
                    type,
                    3
                );
            }
        }

        this.shake = Math.max(this.shake, 4.5);
        this.clearLines();
        if (this.rowMask[0] !== 0) this.gameOver();
    }

    spawnParticles(x, y, colorIdx, count) {
        for (let i = 0; i < count; i++) {
            const idx = this.pCount;
            if (idx >= MAX_PARTICLES) return;
            this.pX[idx] = x;
            this.pY[idx] = y;
            this.pVX[idx] = (Math.random() - 0.5) * 260;
            this.pVY[idx] = (Math.random() - 0.5) * 240 - 65;
            this.pLife[idx] = 0.75 + Math.random() * 0.35;
            this.pColor[idx] = colorIdx;
            this.pCount = idx + 1;
        }
    }

    spawnRing(x, y, w, h, colorIdx) {
        if (this.rings.length >= MAX_RINGS) this.rings.shift();
        this.rings.push({ x, y, w, h, colorIdx, life: 1.0 });
    }

    clearLines() {
        let cleared = 0;
        const rm = this.rowMask;
        const grid = this.grid;

        // Compact non-full rows in-place with zero array allocations
        let writeRow = BOARD_HEIGHT - 1;
        for (let readRow = BOARD_HEIGHT - 1; readRow >= 0; readRow--) {
            if (rm[readRow] === FULL_ROW) {
                const rowOffset = readRow * BOARD_WIDTH;
                const py = readRow * BLOCK_SIZE + BLOCK_SIZE * 0.5;
                for (let c = 0; c < BOARD_WIDTH; c++) {
                    const colorIdx = grid[rowOffset + c] - 1;
                    if (colorIdx >= 0) {
                        this.spawnParticles(c * BLOCK_SIZE + BLOCK_SIZE * 0.5, py, colorIdx, 7);
                    }
                }
                this.flashes.push({ y: readRow, life: 1.0 });
                cleared++;
            } else {
                if (writeRow !== readRow) {
                    rm[writeRow] = rm[readRow];
                    grid.copyWithin(writeRow * BOARD_WIDTH, readRow * BOARD_WIDTH, (readRow + 1) * BOARD_WIDTH);
                }
                writeRow--;
            }
        }

        if (cleared > 0) {
            for (let r = writeRow; r >= 0; r--) {
                rm[r] = 0;
                grid.fill(0, r * BOARD_WIDTH, (r + 1) * BOARD_WIDTH);
            }

            if (cleared === 4) {
                this.audio.playSfx('tetris');
                this.shake = 26;
            } else {
                this.audio.playSfx('clear');
                this.shake = Math.max(this.shake, 7 + cleared * 3);
            }

            const label = CLEAR_LABELS[cleared];
            if (label) {
                this.popups.push({
                    x: CANVAS_W * 0.5,
                    y: CANVAS_H * 0.48,
                    text: label,
                    life: 1.0,
                    color: cleared === 4 ? (this.isAltus ? '#ffd700' : '#f82d97') : this.palette[0]
                });
            }

            this.lines += cleared;
            const gained = Math.floor(SCORE_TABLE[cleared] * this.multiplier);
            this.score += gained;
            this.world.recordClassicLine(cleared, gained);
            if (!this.isPracticeMode) {
                this.multiplier += cleared * 0.1;
            }
            this.updateStatsDOM();
        }
    }

    gameOver() {
        this.audio.playSfx('gameover');
        this.state = 'GAMEOVER';
        this.elGameOver.classList.remove('hidden');
        this.elFinalScore.textContent = this.wasPracticeUsedInRun ? 'N/A' : this.score.toLocaleString();

        if (this.score > this.highscore && !this.wasPracticeUsedInRun) {
            this.highscore = this.score;
            localStorage.setItem('tetri-shot-highscore', String(this.highscore));
            this.elHighscore.textContent = this.highscore.toLocaleString();
        }
    }

    updateStatsDOM() {
        this.elScore.textContent = this.wasPracticeUsedInRun ? 'N/A' : this.score.toLocaleString();
        this.elLines.textContent = String(this.lines);
        this.elMult.textContent = `X${this.multiplier.toFixed(1)}`;
    }

    updateUI() {
        this.updateStatsDOM();
        this.drawNext();
        this.drawHold();
        this.drawControl();
    }

    updateClockDOM(panicPercent) {
        const pct = (panicPercent * 100) | 0;
        const deg = Math.round(panicPercent * 360);

        if (pct !== this.lastPanicPct) {
            this.lastPanicPct = pct;
            this.elTimer.textContent = `${pct}%`;
        }
        if (deg !== this.lastClockDeg) {
            this.lastClockDeg = deg;
            this.elClockHand.style.transform = `translateX(-50%) rotate(${deg}deg)`;
        }

        const zone = panicPercent > 0.8 ? 2 : panicPercent > 0.6 ? 1 : 0;
        if (zone !== this.lastPanicZone) {
            this.lastPanicZone = zone;
            const color = zone === 2 ? '#ff3333' : zone === 1 ? (this.isAltus ? '#cc7722' : '#ff9900') : '';
            this.elTimer.style.color = color;
            this.elClockHand.style.backgroundColor = color;
            this.elPanicClock.style.borderColor = color;
        }
    }

    drawPreviewPiece(ctx, type, x, y, size) {
        const cells = SHAPES[type][0].cells;
        ctx.fillStyle = this.palette[type];
        ctx.strokeStyle = 'rgba(0,0,0,0.35)';
        ctx.lineWidth = 1;
        for (let i = 0; i < cells.length; i += 2) {
            const px = x + cells[i] * size;
            const py = y + cells[i + 1] * size;
            ctx.fillRect(px, py, size, size);
            ctx.strokeRect(px + 0.5, py + 0.5, size - 1, size - 1);
        }
    }

    drawNext() {
        const ctx = this.nextCtx;
        ctx.clearRect(0, 0, this.nextCanvas.width, this.nextCanvas.height);
        const size = 15;
        for (let i = 0; i < this.nextPieces.length; i++) {
            const type = this.nextPieces[i].type;
            const rot = SHAPES[type][0];
            const px = (this.nextCanvas.width - rot.w * size) * 0.5;
            const py = 10 + i * 40;
            this.drawPreviewPiece(ctx, type, px, py, size);
        }
    }

    drawHold() {
        const ctx = this.holdCtx;
        ctx.clearRect(0, 0, this.holdCanvas.width, this.holdCanvas.height);
        if (this.holdType === -1) return;
        const size = 15;
        const rot = SHAPES[this.holdType][0];
        const px = (this.holdCanvas.width - rot.w * size) * 0.5;
        const py = (this.holdCanvas.height - rot.h * size) * 0.5;
        this.drawPreviewPiece(ctx, this.holdType, px, py, size);
    }

    drawControl() {
        if (!this.controlCtx) return;
        const ctx = this.controlCtx;
        ctx.clearRect(0, 0, this.controlCanvas.width, this.controlCanvas.height);
        if (!this.currentPiece) return;
        const size = 12;
        const rot = this.getRot(this.currentPiece);
        const cells = rot.cells;
        const px = (this.controlCanvas.width - rot.w * size) * 0.5;
        const py = (this.controlCanvas.height - rot.h * size) * 0.5;
        ctx.fillStyle = this.palette[this.currentPiece.type];
        ctx.strokeStyle = 'rgba(0,0,0,0.35)';
        ctx.lineWidth = 1;
        for (let i = 0; i < cells.length; i += 2) {
            const bx = px + cells[i] * size;
            const by = py + cells[i + 1] * size;
            ctx.fillRect(bx, by, size, size);
            ctx.strokeRect(bx + 0.5, by + 0.5, size - 1, size - 1);
        }
    }

    update(dt) {
        if (this.state !== 'PLAYING' && this.state !== 'GAMEOVER') return;

        const dtSec = dt * 0.001;

        // Frame-rate independent screen shake decay
        if (this.shake > 0.08) {
            this.shake *= Math.exp(-14 * dtSec);
        } else {
            this.shake = 0;
        }

        // Update pooled particles in O(1) swap-remove
        const gravity = 980 * dtSec;
        for (let i = this.pCount - 1; i >= 0; i--) {
            this.pLife[i] -= dtSec * 1.15;
            if (this.pLife[i] <= 0) {
                const last = this.pCount - 1;
                if (i !== last) {
                    this.pX[i] = this.pX[last];
                    this.pY[i] = this.pY[last];
                    this.pVX[i] = this.pVX[last];
                    this.pVY[i] = this.pVY[last];
                    this.pLife[i] = this.pLife[last];
                    this.pColor[i] = this.pColor[last];
                }
                this.pCount = last;
                continue;
            }
            this.pVY[i] += gravity;
            this.pX[i] += this.pVX[i] * dtSec;
            this.pY[i] += this.pVY[i] * dtSec;
        }

        // Update line flashes
        for (let i = this.flashes.length - 1; i >= 0; i--) {
            this.flashes[i].life -= dtSec * 2.4;
            if (this.flashes[i].life <= 0) {
                this.flashes[i] = this.flashes[this.flashes.length - 1];
                this.flashes.pop();
            }
        }

        // Update spawn rings
        for (let i = this.rings.length - 1; i >= 0; i--) {
            this.rings[i].life -= dtSec * 4.5;
            if (this.rings[i].life <= 0) {
                this.rings[i] = this.rings[this.rings.length - 1];
                this.rings.pop();
            }
        }

        // Update popups
        for (let i = this.popups.length - 1; i >= 0; i--) {
            const p = this.popups[i];
            p.life -= dtSec;
            p.y -= 55 * dtSec;
            if (p.life <= 0) {
                this.popups[i] = this.popups[this.popups.length - 1];
                this.popups.pop();
            }
        }

        if (this.state !== 'PLAYING') return;

        // Dirty-checked elapsed clock
        this.gameTime += dt;
        const sec = (this.gameTime * 0.001) | 0;
        if (sec !== this.lastSec) {
            this.lastSec = sec;
            const min = (sec / 60) | 0;
            const s = sec % 60;
            this.elTime.textContent = `${min}:${s < 10 ? '0' : ''}${s}`;
        }

        if (!this.isPracticeMode) {
            this.panicTime -= dtSec;
            if (this.panicTime <= 0) this.autoDump();
        }

        const currentMax = this.getPanicDuration();
        const panicPercent = Math.max(0, Math.min(1, 1 - this.panicTime / currentMax));
        this.updateClockDOM(panicPercent);

        // Update active falling pieces bottom-to-top using fast bitmasks
        const fallSpeed = Math.max(50, 400 / this.multiplier);
        const list = this.activePieces;
        if (list.length > 0) {
            if (list.length > 1) list.sort((a, b) => a.y - b.y);

            const fallLerp = 1 - Math.exp(-24 * dtSec);
            this.rebuildCombinedMask();

            for (let i = list.length - 1; i >= 0; i--) {
                const p = list[i];
                const rot = SHAPES[p.type][p.rot];
                const rows = rot.rows;

                // Remove this piece's own bits before collision test
                for (let r = 0; r < rows.length; r++) {
                    const ny = p.y + r;
                    if (ny >= 0 && ny < BOARD_HEIGHT) {
                        this.combinedMask[ny] &= ~(rows[r] << p.x);
                    }
                }

                let removed = false;
                if (this.collidesMask(this.rowMask, p.x, p.y + 1, rot)) {
                    this.placePiece(p.x, p.y, p.type, p.rot);
                    list.splice(i, 1);
                    this.rebuildCombinedMask();
                    removed = true;
                } else {
                    p.fallTimer += dt;
                    if (p.fallTimer >= fallSpeed) {
                        p.fallTimer -= fallSpeed;
                        if (!this.collidesMask(this.combinedMask, p.x, p.y + 1, rot)) {
                            p.y += 1;
                            if (this.collidesMask(this.rowMask, p.x, p.y + 1, rot)) {
                                this.placePiece(p.x, p.y, p.type, p.rot);
                                list.splice(i, 1);
                                this.rebuildCombinedMask();
                                removed = true;
                            }
                        }
                    }
                }

                if (!removed) {
                    // Re-insert bits at (possibly updated) position
                    for (let r = 0; r < rows.length; r++) {
                        const ny = p.y + r;
                        if (ny >= 0 && ny < BOARD_HEIGHT) {
                            this.combinedMask[ny] |= rows[r] << p.x;
                        }
                    }
                    // Buttery visual drop glide
                    p.drawY += (p.y - p.drawY) * fallLerp;
                    if (Math.abs(p.y - p.drawY) < 0.01) p.drawY = p.y;
                }
            }
        }

        // Update smart target every frame so falling pieces smoothly push the ghost
        this.updateSmartTarget();
        if (this.target) {
            if (!this.ghostInit) {
                this.ghostDrawX = this.target.x;
                this.ghostDrawY = this.target.y;
                this.ghostInit = true;
            } else {
                const k = 1 - Math.exp(-34 * dtSec);
                this.ghostDrawX += (this.target.x - this.ghostDrawX) * k;
                this.ghostDrawY += (this.target.y - this.ghostDrawY) * k;
                if (Math.abs(this.target.x - this.ghostDrawX) < 0.005) this.ghostDrawX = this.target.x;
                if (Math.abs(this.target.y - this.ghostDrawY) < 0.005) this.ghostDrawY = this.target.y;
            }
        }
    }

    draw() {
        const ctx = this.ctx;
        ctx.save();
        ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

        if (this.shake > 0.1) {
            const sx = ((Math.random() - 0.5) * this.shake) | 0;
            const sy = ((Math.random() - 0.5) * this.shake) | 0;
            ctx.translate(sx, sy);
        }

        // 1. Pre-rendered grid lines (single blit)
        ctx.drawImage(this.bgCanvas, 0, 0);

        // 2. Static settled grid blocks via pre-rendered sprites
        const grid = this.grid;
        const sprites = this.sprites;
        for (let r = 0; r < BOARD_HEIGHT; r++) {
            if (this.rowMask[r] === 0) continue; // skip empty rows instantly
            const off = r * BOARD_WIDTH;
            const py = r * BLOCK_SIZE;
            for (let c = 0; c < BOARD_WIDTH; c++) {
                const v = grid[off + c];
                if (v) ctx.drawImage(sprites[v - 1], c * BLOCK_SIZE, py);
            }
        }

        // 3. Active falling pieces with smooth drop glide
        const active = this.activePieces;
        for (let i = 0; i < active.length; i++) {
            const p = active[i];
            const cells = SHAPES[p.type][p.rot].cells;
            const sprite = sprites[p.type];
            const bx = p.x * BLOCK_SIZE;
            const by = Math.round(p.drawY * BLOCK_SIZE);
            for (let j = 0; j < cells.length; j += 2) {
                ctx.drawImage(sprite, bx + cells[j] * BLOCK_SIZE, by + cells[j + 1] * BLOCK_SIZE);
            }
        }

        // 4. Clean classic monochrome smart ghost preview (no rays, no dashes, no color)
        if (this.state === 'PLAYING' && this.target) {
            const type = this.currentPiece.type;
            const cells = this.getRot(this.currentPiece).cells;
            const gx = Math.round(this.ghostDrawX * BLOCK_SIZE);
            const gy = Math.round(this.ghostDrawY * BLOCK_SIZE);

            ctx.fillStyle = this.isAltus ? 'rgba(218, 165, 32, 0.15)' : 'rgba(255, 255, 255, 0.1)';
            for (let i = 0; i < cells.length; i += 2) {
                ctx.fillRect(gx + cells[i] * BLOCK_SIZE, gy + cells[i + 1] * BLOCK_SIZE, BLOCK_SIZE, BLOCK_SIZE);
            }

            // Loaded piece indicator at top rail synced with smooth column
            const sprite = sprites[type];
            for (let i = 0; i < cells.length; i += 2) {
                ctx.drawImage(sprite, gx + cells[i] * BLOCK_SIZE, (cells[i + 1] - 1) * BLOCK_SIZE);
            }
        }

        // 6. Spawn recoil rings
        for (let i = 0; i < this.rings.length; i++) {
            const r = this.rings[i];
            const pad = (1 - r.life) * 10;
            ctx.globalAlpha = r.life * 0.7;
            ctx.strokeStyle = this.palette[r.colorIdx];
            ctx.lineWidth = 2;
            ctx.strokeRect(
                r.x * BLOCK_SIZE - pad,
                r.y * BLOCK_SIZE - pad,
                r.w * BLOCK_SIZE + pad * 2,
                r.h * BLOCK_SIZE + pad * 2
            );
        }

        // 7. Line clear flashes
        if (this.flashes.length > 0) {
            const rgb = this.isAltus ? '218,165,32' : '255,255,255';
            ctx.globalAlpha = 1;
            for (let i = 0; i < this.flashes.length; i++) {
                const f = this.flashes[i];
                ctx.fillStyle = `rgba(${rgb},${(f.life * 0.55).toFixed(3)})`;
                ctx.fillRect(0, f.y * BLOCK_SIZE, CANVAS_W, BLOCK_SIZE);
            }
        }

        // 8. Pooled particles
        for (let i = 0; i < this.pCount; i++) {
            ctx.globalAlpha = Math.max(0, Math.min(1, this.pLife[i]));
            ctx.fillStyle = this.palette[this.pColor[i]];
            ctx.fillRect((this.pX[i] - 2) | 0, (this.pY[i] - 2) | 0, 4, 4);
        }
        ctx.globalAlpha = 1;

        // 9. Crisp popups (pixel drop shadow instead of expensive shadowBlur)
        if (this.popups.length > 0) {
            ctx.font = 'bold 34px monospace';
            ctx.textAlign = 'center';
            for (let i = 0; i < this.popups.length; i++) {
                const p = this.popups[i];
                ctx.globalAlpha = Math.min(1, p.life * 2);
                const tx = p.x | 0;
                const ty = p.y | 0;
                ctx.fillStyle = '#000';
                ctx.fillText(p.text, tx + 3, ty + 3);
                ctx.fillStyle = p.color;
                ctx.fillText(p.text, tx, ty);
            }
            ctx.globalAlpha = 1;
        }

        ctx.restore();
    }

    loop(time) {
        const dt = this.lastTime ? Math.min(time - this.lastTime, 50) : 0;
        this.lastTime = time;
        this.update(dt);
        this.draw();
        requestAnimationFrame((t) => this.loop(t));
    }
}

new Game();