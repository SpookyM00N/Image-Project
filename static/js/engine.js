// Illustra image engine
//
// Pipeline:  base canvas  ->  adjustments  ->  marks
//
// - Crop, rotate and flip create a NEW base canvas (old ones are kept for undo).
// - Adjustments (gamma, temperature, contrast, saturation, sharpness) are plain numbers
//   applied on every render, so they can be changed or reset at any time.
// - Marks (pen, highlighter, box, arrow) are stored as vector strokes in base-image
//   coordinates and drawn last, so filters never tint them.
// - The editor shows a downscaled preview for speed. Saving re-runs the same pipeline
//   at the full resolution of the base image.

const MAX_HISTORY = 20;
const PREVIEW_MAX = 2048; // longest preview edge, in pixels

export const DEFAULT_ADJUSTMENTS = Object.freeze({
    gamma: 1,
    temperature: 0,
    contrast: 0,
    saturation: 0,
    sharpness: 0,
});

// Drives the slider UI, so adding a filter only needs an entry here plus its maths below
export const ADJUSTMENT_CONTROLS = [
    { key: "gamma", label: "Gamma", min: 0.2, max: 3, step: 0.01, decimals: 2 },
    { key: "temperature", label: "Temperature", min: -100, max: 100, step: 1, decimals: 0 },
    { key: "contrast", label: "Contrast", min: -100, max: 100, step: 1, decimals: 0 },
    { key: "saturation", label: "Saturation", min: -100, max: 100, step: 1, decimals: 0 },
    { key: "sharpness", label: "Sharpness", min: 0, max: 100, step: 1, decimals: 0 },
];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const sameAdjustments = (a, b) =>
    Object.keys(DEFAULT_ADJUSTMENTS).every((key) => a[key] === b[key]);

function makeCanvas(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
}

/* ---------- Filters ---------- */

// Temperature, gamma and contrast are per-channel curves, so they are baked into
// 256-entry lookup tables. Saturation needs all three channels, so it runs per pixel.
export function applyAdjustments(imageData, adj) {
    const { data } = imageData;

    const warm = (adj.temperature / 100) * 0.25; // positive = warmer (more red, less blue)
    const gammaExponent = 1 / adj.gamma;         // gamma above 1 brightens midtones
    const contrastFactor = adj.contrast >= 0 ? 1 + adj.contrast / 50 : 1 + adj.contrast / 100;

    const lutR = new Uint8ClampedArray(256);
    const lutG = new Uint8ClampedArray(256);
    const lutB = new Uint8ClampedArray(256);

    const curve = (i, gain) => {
        let v = clamp((i / 255) * gain, 0, 1);
        v = Math.pow(v, gammaExponent);
        v = (v - 0.5) * contrastFactor + 0.5;
        return v * 255; // Uint8ClampedArray rounds and clamps on assignment
    };

    for (let i = 0; i < 256; i++) {
        lutR[i] = curve(i, 1 + warm);
        lutG[i] = curve(i, 1);
        lutB[i] = curve(i, 1 - warm);
    }

    const saturation = 1 + adj.saturation / 100; // -100 = greyscale, +100 = double
    for (let i = 0; i < data.length; i += 4) {
        let r = lutR[data[i]];
        let g = lutG[data[i + 1]];
        let b = lutB[data[i + 2]];

        if (saturation !== 1) {
            const grey = 0.299 * r + 0.587 * g + 0.114 * b;
            r = grey + (r - grey) * saturation;
            g = grey + (g - grey) * saturation;
            b = grey + (b - grey) * saturation;
        }

        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
    }

    if (adj.sharpness > 0) sharpen(imageData, adj.sharpness / 100);
}

// 3x3 sharpen kernel: centre = 1 + 4a, direct neighbours = -a (edges are left as they are)
function sharpen(imageData, amount) {
    const { data, width, height } = imageData;
    const source = new Uint8ClampedArray(data);
    const stride = width * 4;
    const centre = 1 + 4 * amount;

    for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
            const i = y * stride + x * 4;
            for (let c = 0; c < 3; c++) {
                const k = i + c;
                data[k] = centre * source[k]
                    - amount * (source[k - 4] + source[k + 4] + source[k - stride] + source[k + stride]);
            }
        }
    }
}

/* ---------- Marks ---------- */

// scale converts base-image coordinates to the target canvas (preview scale, or 1 for export)
function drawStroke(ctx, stroke, scale) {
    const pts = stroke.points;
    const first = pts[0];
    const last = pts[pts.length - 1];

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.width * scale;
    ctx.globalAlpha = stroke.type === "highlighter" ? 0.35 : 1;
    ctx.beginPath();

    if (stroke.type === "rect") {
        ctx.rect(first.x * scale, first.y * scale, (last.x - first.x) * scale, (last.y - first.y) * scale);
    } else if (stroke.type === "arrow") {
        const ax = first.x * scale, ay = first.y * scale;
        const bx = last.x * scale, by = last.y * scale;
        const angle = Math.atan2(by - ay, bx - ax);
        const head = Math.max(stroke.width * 4, 12) * scale;

        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        for (const side of [-1, 1]) {
            ctx.moveTo(bx, by);
            ctx.lineTo(
                bx - head * Math.cos(angle + (side * Math.PI) / 6),
                by - head * Math.sin(angle + (side * Math.PI) / 6),
            );
        }
    } else {
        // pen and highlighter: freehand path (a single point still draws a dot)
        ctx.moveTo(first.x * scale, first.y * scale);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x * scale, pts[i].y * scale);
        if (pts.length === 1) ctx.lineTo(first.x * scale, first.y * scale);
    }

    ctx.stroke();
    ctx.restore();
}

/* ---------- Engine ---------- */

export class ImageEngine {
    // displayCanvas is the <canvas> that shows the preview
    constructor(displayCanvas) {
        this.display = displayCanvas;
        this.onChange = null; // called after history changes (commit, undo, redo, load)

        this.base = null;                       // full-resolution canvas after crop/rotate/flip
        this.adjustments = { ...DEFAULT_ADJUSTMENTS };
        this.strokes = [];                      // committed marks (always replaced, never mutated)
        this.activeStroke = null;               // mark currently being drawn

        this._src = null;                       // ImageData of the downscaled base
        this._previewScale = 1;
        this._history = [];
        this._index = -1;
        this._dirty = false;
    }

    get hasImage() { return this.base !== null; }
    get width() { return this.base.width; }
    get height() { return this.base.height; }
    get canUndo() { return this._index > 0; }
    get canRedo() { return this._index < this._history.length - 1; }
    get isEdited() { return this._index > 0; }

    load(bitmap) {
        const canvas = makeCanvas(bitmap.width, bitmap.height);
        canvas.getContext("2d").drawImage(bitmap, 0, 0);

        this.adjustments = { ...DEFAULT_ADJUSTMENTS };
        this.strokes = [];
        this.activeStroke = null;
        this._setBase(canvas);
        this._history = [this._snapshot()];
        this._index = 0;
        this.onChange?.();
    }

    // Convert a point in preview pixels to base-image pixels
    toBase(point) {
        return { x: point.x / this._previewScale, y: point.y / this._previewScale };
    }

    /* Adjustments */

    // Call on every slider "input" event; call commit() when the drag ends
    setAdjustment(key, value) {
        this.adjustments = { ...this.adjustments, [key]: value };
        this._dirty = true;
    }

    resetAdjustments() {
        this.adjustments = { ...DEFAULT_ADJUSTMENTS };
        this._dirty = true;
        this.commit();
    }

    /* Geometry */

    rotate(clockwise = true) {
        const { width: w, height: h } = this.base;
        const out = makeCanvas(h, w);
        const ctx = out.getContext("2d");

        if (clockwise) {
            ctx.translate(h, 0);
            ctx.rotate(Math.PI / 2);
        } else {
            ctx.translate(0, w);
            ctx.rotate(-Math.PI / 2);
        }
        ctx.drawImage(this.base, 0, 0);

        this._replaceBase(out, clockwise
            ? (p) => ({ x: h - p.y, y: p.x })
            : (p) => ({ x: p.y, y: w - p.x }));
    }

    flip(horizontal = true) {
        const { width: w, height: h } = this.base;
        const out = makeCanvas(w, h);
        const ctx = out.getContext("2d");

        if (horizontal) {
            ctx.translate(w, 0);
            ctx.scale(-1, 1);
        } else {
            ctx.translate(0, h);
            ctx.scale(1, -1);
        }
        ctx.drawImage(this.base, 0, 0);

        this._replaceBase(out, horizontal
            ? (p) => ({ x: w - p.x, y: p.y })
            : (p) => ({ x: p.x, y: h - p.y }));
    }

    // Rectangle in base-image pixels
    crop({ x, y, width, height }) {
        const cx = clamp(Math.round(x), 0, this.base.width - 1);
        const cy = clamp(Math.round(y), 0, this.base.height - 1);
        const cw = clamp(Math.round(width), 1, this.base.width - cx);
        const ch = clamp(Math.round(height), 1, this.base.height - cy);

        const out = makeCanvas(cw, ch);
        out.getContext("2d").drawImage(this.base, cx, cy, cw, ch, 0, 0, cw, ch);

        this._replaceBase(out, (p) => ({ x: p.x - cx, y: p.y - cy }));
    }

    // The base image only (no adjustments or marks), encoded as PNG, e.g. to send for upscaling
    baseBlob() {
        return new Promise((resolve, reject) => {
            this.base.toBlob(
                (blob) => (blob ? resolve(blob) : reject(new Error("Could not encode the image"))),
                "image/png",
            );
        });
    }

    // Swap in a resized version of the base image. Marks are scaled by the same ratio,
    // so they stay on the same part of the picture. Adjustments are left untouched.
    replaceBase(bitmap) {
        const fx = bitmap.width / this.base.width;
        const fy = bitmap.height / this.base.height;

        const canvas = makeCanvas(bitmap.width, bitmap.height);
        canvas.getContext("2d").drawImage(bitmap, 0, 0);

        this.strokes = this.strokes.map((s) => ({
            ...s,
            width: s.width * fx,
            points: s.points.map((p) => ({ x: p.x * fx, y: p.y * fy })),
        }));
        this._setBase(canvas);
        this.commit();
    }

    // Marks move with the pixels they were drawn on
    _replaceBase(canvas, mapPoint) {
        this.strokes = this.strokes.map((s) => ({ ...s, points: s.points.map(mapPoint) }));
        this._setBase(canvas);
        this.commit();
    }

    /* Marks: points are in base-image pixels, width is in base-image pixels */

    beginStroke(type, color, width, point) {
        this.activeStroke = { type, color, width, points: [point] };
        this._dirty = true;
    }

    extendStroke(point) {
        const stroke = this.activeStroke;
        if (!stroke) return;

        if (stroke.type === "pen" || stroke.type === "highlighter") {
            stroke.points.push(point);
        } else {
            stroke.points = [stroke.points[0], point]; // box and arrow only need two points
        }
        this._dirty = true;
    }

    endStroke() {
        if (!this.activeStroke) return;
        this.strokes = [...this.strokes, this.activeStroke];
        this.activeStroke = null;
        this._dirty = true;
        this.commit();
    }

    clearStrokes() {
        if (this.strokes.length === 0) return;
        this.strokes = [];
        this._dirty = true;
        this.commit();
    }

    /* History */

    commit() {
        const snapshot = this._snapshot();
        const current = this._history[this._index];

        const unchanged = current
            && snapshot.base === current.base
            && snapshot.strokes === current.strokes
            && sameAdjustments(snapshot.adjustments, current.adjustments);
        if (unchanged) return;

        this._history.length = this._index + 1; // drop the redo branch
        this._history.push(snapshot);
        if (this._history.length > MAX_HISTORY) this._history.shift();
        this._index = this._history.length - 1;
        this.onChange?.();
    }

    undo() {
        if (this.canUndo) this._restore(this._index - 1);
    }

    redo() {
        if (this.canRedo) this._restore(this._index + 1);
    }

    _snapshot() {
        return { base: this.base, strokes: this.strokes, adjustments: { ...this.adjustments } };
    }

    _restore(index) {
        const snapshot = this._history[index];
        this._index = index;
        this.strokes = snapshot.strokes;
        this.adjustments = { ...snapshot.adjustments };
        this.activeStroke = null;
        if (snapshot.base !== this.base) this._setBase(snapshot.base);
        this._dirty = true;
        this.onChange?.();
    }

    /* Rendering */

    // Rebuild the downscaled copy that the preview is filtered from
    _setBase(canvas) {
        this.base = canvas;

        const scale = Math.min(1, PREVIEW_MAX / Math.max(canvas.width, canvas.height));
        const w = Math.max(1, Math.round(canvas.width * scale));
        const h = Math.max(1, Math.round(canvas.height * scale));

        const small = makeCanvas(w, h);
        const ctx = small.getContext("2d");
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(canvas, 0, 0, w, h);

        this._src = ctx.getImageData(0, 0, w, h);
        this._previewScale = w / canvas.width;
        this.display.width = w; // also clears the display canvas
        this.display.height = h;
        this._dirty = true;
    }

    // Cheap to call every frame: it only does work when something changed
    render() {
        if (!this._dirty || !this._src) return;
        this._dirty = false;

        const src = this._src;
        const ctx = this.display.getContext("2d");

        if (sameAdjustments(this.adjustments, DEFAULT_ADJUSTMENTS)) {
            ctx.putImageData(src, 0, 0);
        } else {
            const out = new ImageData(new Uint8ClampedArray(src.data), src.width, src.height);
            applyAdjustments(out, this.adjustments);
            ctx.putImageData(out, 0, 0);
        }

        for (const stroke of this.strokes) drawStroke(ctx, stroke, this._previewScale);
        if (this.activeStroke) drawStroke(ctx, this.activeStroke, this._previewScale);
    }

    /* Export */

    // Full-resolution result as a Blob. type: "image/png" | "image/jpeg" | "image/webp"
    async exportBlob(type = "image/png", quality = 0.92) {
        const { width, height } = this.base;
        const out = makeCanvas(width, height);
        const ctx = out.getContext("2d");

        if (type === "image/jpeg") {
            ctx.fillStyle = "#ffffff"; // JPEG has no transparency
            ctx.fillRect(0, 0, width, height);
        }
        ctx.drawImage(this.base, 0, 0);

        if (!sameAdjustments(this.adjustments, DEFAULT_ADJUSTMENTS)) {
            const data = ctx.getImageData(0, 0, width, height);
            applyAdjustments(data, this.adjustments);
            ctx.putImageData(data, 0, 0);
        }

        for (const stroke of this.strokes) drawStroke(ctx, stroke, 1);

        return new Promise((resolve, reject) => {
            out.toBlob(
                (blob) => (blob ? resolve(blob) : reject(new Error("Export failed"))),
                type,
                quality,
            );
        });
    }
}
