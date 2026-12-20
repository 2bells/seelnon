// Lightweight non-destructive mask stack history (Undo / Redo).
// Stores immutable snapshots of mask layer definitions (tiny JSON objects).
// Cached pixel masks are recomputed lazily or preserved by layer id + revision.

const MAX_SNAPSHOTS = 40;

function cloneLayers(layers) {
  return layers.map((l) => ({
    id: l.id,
    name: l.name,
    enabled: l.enabled,
    mode: l.mode,
    useCC: l.useCC,
    seeds: l.seeds.map((s) => ({ x: s.x, y: s.y, r: s.r, g: s.g, b: s.b })),
    tolerance: l.tolerance,
    ramp: l.ramp,
    metric: l.metric,
    contiguous: l.contiguous,
    choke: l.choke,
    feather: l.feather,
    edgeAA: l.edgeAA,
    smooth: l.smooth,
    rev: l.rev,
  }));
}

export class StackHistory {
  constructor() {
    this.past = [];
    this.future = [];
  }

  reset(layers) {
    this.past = [cloneLayers(layers)];
    this.future = [];
  }

  push(layers) {
    this.past.push(cloneLayers(layers));
    if (this.past.length > MAX_SNAPSHOTS) {
      this.past.shift();
    }
    this.future.length = 0;
  }

  canUndo() {
    return this.past.length > 1;
  }

  canRedo() {
    return this.future.length > 0;
  }

  undo() {
    if (!this.canUndo()) return null;
    this.future.push(this.past.pop());
    return cloneLayers(this.past[this.past.length - 1]);
  }

  redo() {
    if (!this.canRedo()) return null;
    const next = this.future.pop();
    this.past.push(next);
    return cloneLayers(next);
  }

  clear() {
    this.past = [];
    this.future = [];
  }
}
