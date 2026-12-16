import { ImageEngine, ADJUSTMENT_CONTROLS, DEFAULT_ADJUSTMENTS } from "./engine.js";

const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/webp", "image/bmp", "image/gif"];
const LARGE_IMAGE_PIXELS = 2560 * 1440; // show a warning above 1440p (about 3.7 million pixels)
const MIN_SCALE = 1; // the fitted size when the image first loads
const MAX_SCALE = 8;
const ZOOM_STEP = 1.25;
const SCALE_EPSILON = 1e-6; // tolerance for snapping to the fitted size
const WHEEL_SENSITIVITY = 0.0015; // higher values zoom faster per scroll
const WHEEL_MAX_DELTA = 100; // caps a single wheel event so one large jump cannot overshoot
const MIN_CROP = 16; // smallest crop edge, in preview pixels
const HANDLE_TOLERANCE = 12; // how close (screen pixels) the pointer must be to grab a crop edge
const FILE_EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const UPSCALE_FACTOR = 2; // must match SCALE in app.py
const MAX_UPSCALE_PIXELS = 12_000_000; // largest result the server accepts (MAX_OUTPUT_PIXELS in app.py)
const CROP_CURSORS = {
    n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize",
    ne: "nesw-resize", sw: "nesw-resize", nw: "nwse-resize", se: "nwse-resize",
    move: "move",
};

const input = document.getElementById("image-input");
const uploadButton = document.getElementById("upload-button");
const preview = document.getElementById("preview"); // <canvas>, drawn by the engine
const overlay = document.getElementById("overlay"); // <canvas>, crop frame in screen space
const placeholder = document.getElementById("placeholder");
const statusText = document.getElementById("status");
const canvasArea = document.querySelector(".canvas-area");
const zoomInButton = document.getElementById("zoom-in");
const zoomOutButton = document.getElementById("zoom-out");
const undoButton = document.getElementById("undo");
const redoButton = document.getElementById("redo");
const panelEdit = document.getElementById("panel-edit");
const editControls = document.getElementById("edit-controls");
const exportControls = document.getElementById("export-controls");
const slidersHost = document.getElementById("adjust-sliders");
const aspectRadios = document.querySelectorAll('input[name="crop-aspect"]');
const toolButtons = document.querySelectorAll(".tool-rail [data-tool]");
const toolOptions = document.querySelectorAll(".tool-options");
const markColor = document.getElementById("mark-color");
const markSize = document.getElementById("mark-size");
const formatSelect = document.getElementById("export-format");
const qualityRow = document.getElementById("quality-row");
const qualityInput = document.getElementById("export-quality");
const saveButtons = document.querySelectorAll(".js-save");

const engine = new ImageEngine(preview);

let fileName = "image";
let hasImage = false;
let renderQueued = false;
let busy = false; // true while a server request is running; editing is paused
let mode = "pan"; // "pan" | "crop" | "draw", chosen by the open section in the Edit tab
let spaceHeld = false; // holding Space pans in any mode
let drag = null; // the pointer gesture in progress: { type: "pan" | "crop" | "draw", ... }

// Crop rectangle in preview pixels, plus the locked aspect ratio (null = free)
let crop = { x: 0, y: 0, w: 0, h: 0 };
let cropAspect = null;

// Current view state: zoom level and pan offset in pixels, relative to the canvas center
const view = { scale: MIN_SCALE, x: 0, y: 0 };

// Canvas size, cached and kept up to date by a ResizeObserver
const canvasSize = { width: 0, height: 0 };

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function setStatus(message) {
    statusText.textContent = message;
}

/* ---------- View: fit, zoom, pan ---------- */

// Size of the image fitted inside the canvas at scale 1 (object-fit: contain)
function fitScale() {
    return Math.min(canvasSize.width / preview.width, canvasSize.height / preview.height);
}

// Keep the image covering the canvas: it may move only until its edge reaches the canvas border
function clampOffsets() {
    if (!hasImage) {
        view.x = 0;
        view.y = 0;
        return;
    }

    if (canvasSize.width === 0 || canvasSize.height === 0) return; // canvas not laid out yet

    const fit = fitScale();
    const maxX = Math.max(0, (preview.width * fit * view.scale - canvasSize.width) / 2);
    const maxY = Math.max(0, (preview.height * fit * view.scale - canvasSize.height) / 2);

    view.x = clamp(view.x, -maxX, maxX);
    view.y = clamp(view.y, -maxY, maxY);
}

// Pointer position relative to the canvas area's top-left corner (inside the border)
function screenPoint(event) {
    const rect = canvasArea.getBoundingClientRect();
    return {
        x: event.clientX - rect.left - canvasArea.clientLeft,
        y: event.clientY - rect.top - canvasArea.clientTop,
    };
}

// Screen position -> preview pixel (undo the pan, zoom and fit)
function clientToPreview(event) {
    const sp = screenPoint(event);
    const fit = fitScale();
    const qx = (sp.x - canvasSize.width / 2 - view.x) / view.scale;
    const qy = (sp.y - canvasSize.height / 2 - view.y) / view.scale;
    return { x: qx / fit + preview.width / 2, y: qy / fit + preview.height / 2 };
}

// Preview pixel -> screen position (used to draw the crop frame)
function previewToScreen(point) {
    const fit = fitScale();
    return {
        x: (point.x - preview.width / 2) * fit * view.scale + view.x + canvasSize.width / 2,
        y: (point.y - preview.height / 2) * fit * view.scale + view.y + canvasSize.height / 2,
    };
}

// Run the engine and write the transform once per animation frame,
// no matter how many events arrived
function render() {
    renderQueued = false;
    if (hasImage) engine.render();
    clampOffsets();
    preview.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    drawOverlay();
}

function requestRender() {
    if (!renderQueued) {
        renderQueued = true;
        requestAnimationFrame(render);
    }
}

// Update the buttons and the pan cursor state (only changes when the zoom level or mode changes)
function updateControls() {
    const pannable = hasImage && (spaceHeld || (mode === "pan" && view.scale > MIN_SCALE));
    canvasArea.classList.toggle("is-pannable", pannable);
    zoomInButton.disabled = !hasImage || view.scale >= MAX_SCALE;
    zoomOutButton.disabled = !hasImage || view.scale <= MIN_SCALE;
}

function updateHistoryButtons() {
    undoButton.disabled = busy || !hasImage || !engine.canUndo;
    redoButton.disabled = busy || !hasImage || !engine.canRedo;
}

function resetView() {
    view.scale = MIN_SCALE;
    view.x = 0;
    view.y = 0;
    updateControls();
    requestRender();
}

// Zoom by a factor around an anchor point (relative to the canvas center).
// The default anchor is the center, which is used by the zoom buttons.
function zoom(factor, anchorX = 0, anchorY = 0) {
    if (!hasImage) return;

    let scale = clamp(view.scale * factor, MIN_SCALE, MAX_SCALE);
    if (Math.abs(scale - MIN_SCALE) < SCALE_EPSILON) {
        scale = MIN_SCALE; // snap back to exactly the fitted size
    }

    // Keep the image point under the anchor in the same place on screen
    const ratio = scale / view.scale;
    view.x = anchorX - (anchorX - view.x) * ratio;
    view.y = anchorY - (anchorY - view.y) * ratio;
    view.scale = scale;

    updateControls();
    requestRender(); // offsets are re-clamped during render
}

/* ---------- Crop ---------- */

function aspectFromSelect() {
    const value = document.querySelector('input[name="crop-aspect"]:checked').value;
    if (value === "free") return null;
    if (value === "original") return preview.width / preview.height;
    const [a, b] = value.split(":").map(Number);
    return a / b;
}

// Largest centered rectangle with the chosen aspect ratio (the whole image when free)
function fullCrop() {
    const pw = preview.width;
    const ph = preview.height;
    if (!cropAspect) return { x: 0, y: 0, w: pw, h: ph };

    let w = pw;
    let h = w / cropAspect;
    if (h > ph) {
        h = ph;
        w = h * cropAspect;
    }
    return { x: (pw - w) / 2, y: (ph - h) / 2, w, h };
}

function resetCrop() {
    cropAspect = aspectFromSelect();
    crop = fullCrop();
    if (mode === "crop" && hasImage) updateCropStatus();
    requestRender();
}

function updateCropStatus() {
    const k = engine.width / preview.width;
    setStatus(`Crop: ${Math.round(crop.w * k)}×${Math.round(crop.h * k)}`);
}

function cropScreenRect() {
    const a = previewToScreen({ x: crop.x, y: crop.y });
    const b = previewToScreen({ x: crop.x + crop.w, y: crop.y + crop.h });
    return { l: a.x, t: a.y, r: b.x, b: b.y };
}

// Which part of the crop frame is under the pointer: a handle ("n", "se", ...), "move", or null
function hitTest(point) {
    const { l, t, r, b } = cropScreenRect();
    const near = (a, c) => Math.abs(a - c) <= HANDLE_TOLERANCE;
    const withinX = point.x >= l - HANDLE_TOLERANCE && point.x <= r + HANDLE_TOLERANCE;
    const withinY = point.y >= t - HANDLE_TOLERANCE && point.y <= b + HANDLE_TOLERANCE;

    let handle = "";
    if (withinX && near(point.y, t)) handle += "n";
    else if (withinX && near(point.y, b)) handle += "s";
    if (withinY && near(point.x, l)) handle += "w";
    else if (withinY && near(point.x, r)) handle += "e";
    if (handle) return handle;

    return point.x > l && point.x < r && point.y > t && point.y < b ? "move" : null;
}

// New crop rectangle while dragging a handle. r0 is the rectangle when the drag started.
function resizeCrop(handle, p, r0) {
    const pw = preview.width;
    const ph = preview.height;
    let left = r0.x;
    let top = r0.y;
    let right = r0.x + r0.w;
    let bottom = r0.y + r0.h;

    if (handle.includes("w")) left = clamp(p.x, 0, right - MIN_CROP);
    if (handle.includes("e")) right = clamp(p.x, left + MIN_CROP, pw);
    if (handle.includes("n")) top = clamp(p.y, 0, bottom - MIN_CROP);
    if (handle.includes("s")) bottom = clamp(p.y, top + MIN_CROP, ph);

    if (cropAspect) {
        const cx = r0.x + r0.w / 2;
        const cy = r0.y + r0.h / 2;
        const vertical = handle === "n" || handle === "s"; // top/bottom edge: height drives, centered in x
        const horizontal = handle === "e" || handle === "w"; // side edge: width drives, centered in y

        let w = right - left;
        let h = bottom - top;
        if (vertical) w = h * cropAspect;
        else h = w / cropAspect;

        // Largest size that keeps the fixed edge or center inside the image
        const maxW = vertical ? 2 * Math.min(cx, pw - cx) : handle.includes("w") ? right : pw - left;
        const maxH = horizontal ? 2 * Math.min(cy, ph - cy) : handle.includes("n") ? bottom : ph - top;
        if (w > maxW) {
            w = maxW;
            h = w / cropAspect;
        }
        if (h > maxH) {
            h = maxH;
            w = h * cropAspect;
        }

        if (vertical) {
            left = cx - w / 2;
            right = left + w;
        } else if (handle.includes("w")) {
            left = right - w;
        } else {
            right = left + w;
        }

        if (horizontal) {
            top = cy - h / 2;
            bottom = top + h;
        } else if (handle.includes("n")) {
            top = bottom - h;
        } else {
            bottom = top + h;
        }
    }

    return { x: left, y: top, w: right - left, h: bottom - top };
}

function applyCrop() {
    const k = engine.width / preview.width;
    engine.crop({ x: crop.x * k, y: crop.y * k, width: crop.w * k, height: crop.h * k });
    afterGeometryChange();
}

// Crop, rotate and flip change the image size, so the crop frame and view start over
function afterGeometryChange() {
    resetCrop();
    resetView();
    setStatus(`Image is now ${engine.width}×${engine.height}.`);
}

// Dim everything outside the crop frame, then draw the frame, thirds grid and handles
function drawOverlay() {
    const dpr = window.devicePixelRatio || 1;
    const ctx = overlay.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvasSize.width, canvasSize.height);
    if (!hasImage || mode !== "crop") return;

    const { l, t, r, b } = cropScreenRect();

    ctx.fillStyle = "rgba(17, 17, 27, 0.6)";
    ctx.fillRect(0, 0, canvasSize.width, canvasSize.height);
    ctx.clearRect(l, t, r - l, b - t);

    ctx.strokeStyle = "#cba6f7";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(l, t, r - l, b - t);

    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 3; i++) {
        const x = l + ((r - l) * i) / 3;
        const y = t + ((b - t) * i) / 3;
        ctx.moveTo(x, t);
        ctx.lineTo(x, b);
        ctx.moveTo(l, y);
        ctx.lineTo(r, y);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;

    ctx.fillStyle = "#cba6f7";
    const mx = (l + r) / 2;
    const my = (t + b) / 2;
    for (const [x, y] of [[l, t], [r, t], [l, b], [r, b], [mx, t], [mx, b], [l, my], [r, my]]) {
        ctx.fillRect(x - 4, y - 4, 8, 8);
    }
}

/* ---------- Modes ---------- */

function setMode(next) {
    mode = next;
    canvasArea.dataset.mode = next;
    canvasArea.style.cursor = "";
    if (next === "crop" && hasImage) updateCropStatus();
    updateControls();
    requestRender();
}

// Show the options of one tool (or none) and switch the canvas mode to match:
// Crop -> crop, Mark -> draw, every other tool -> pan
function openTool(name) {
    let active = null;

    toolButtons.forEach((button) => {
        const isActive = button.dataset.tool === name;
        if (isActive) active = button;
        button.classList.toggle("is-active", isActive);
        button.setAttribute("aria-expanded", String(isActive));
    });

    toolOptions.forEach((section) => {
        section.hidden = section.dataset.tool !== name;
    });

    setMode(active ? active.dataset.mode : "pan");
}

// Clicking the open tool again closes its options
toolButtons.forEach((button) => {
    button.addEventListener("click", () => {
        openTool(button.classList.contains("is-active") ? null : button.dataset.tool);
    });
});

/* ---------- Adjust sliders ---------- */

const sliderInputs = new Map();

for (const control of ADJUSTMENT_CONTROLS) {
    const row = document.createElement("label");
    row.className = "slider-row";
    row.innerHTML = `<span>${control.label}</span><output></output>`
        + `<input type="range" min="${control.min}" max="${control.max}" step="${control.step}">`;

    const range = row.querySelector("input");
    const output = row.querySelector("output");
    const show = () => { output.textContent = Number(range.value).toFixed(control.decimals); };

    // Live preview while dragging, one history entry when the drag ends
    range.addEventListener("input", () => {
        engine.setAdjustment(control.key, Number(range.value));
        show();
        requestRender();
    });
    range.addEventListener("change", () => engine.commit());

    // Double-click resets a single slider
    range.addEventListener("dblclick", () => {
        range.value = DEFAULT_ADJUSTMENTS[control.key];
        engine.setAdjustment(control.key, DEFAULT_ADJUSTMENTS[control.key]);
        show();
        engine.commit();
        requestRender();
    });

    sliderInputs.set(control.key, { range, show });
    slidersHost.append(row);
}

function syncSliders() {
    for (const [key, { range, show }] of sliderInputs) {
        range.value = engine.adjustments[key];
        show();
    }
}

/* ---------- History ---------- */

engine.onChange = () => {
    updateHistoryButtons();
    syncSliders();
    requestRender();
};

function undo() {
    if (busy || !hasImage || !engine.canUndo) return;
    engine.undo();
    resetCrop();
}

function redo() {
    if (busy || !hasImage || !engine.canRedo) return;
    engine.redo();
    resetCrop();
}

undoButton.addEventListener("click", undo);
redoButton.addEventListener("click", redo);

/* ---------- Edit panel buttons ---------- */

aspectRadios.forEach((radio) => radio.addEventListener("change", resetCrop));

panelEdit.addEventListener("click", (event) => {
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (!action || !hasImage) return;

    switch (action) {
        case "rotate-left":
            engine.rotate(false);
            afterGeometryChange();
            break;
        case "rotate-right":
            engine.rotate(true);
            afterGeometryChange();
            break;
        case "flip-h":
            engine.flip(true);
            afterGeometryChange();
            break;
        case "flip-v":
            engine.flip(false);
            afterGeometryChange();
            break;
        case "crop-apply":
            applyCrop();
            break;
        case "crop-reset":
            resetCrop();
            break;
        case "clear-marks":
            engine.clearStrokes();
            break;
        case "reset-adjustments":
            engine.resetAdjustments();
            break;
        case "upscale":
            upscaleImage();
            break;
    }
});

/* ---------- Save ---------- */

formatSelect.addEventListener("change", () => {
    qualityRow.hidden = formatSelect.value === "image/png"; // PNG is lossless
});

async function saveImage() {
    if (!hasImage || busy) return;

    setStatus("Preparing image...");
    // Let the status text paint before the full-resolution render blocks the page
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));

    try {
        const blob = await engine.exportBlob(formatSelect.value, Number(qualityInput.value) / 100);
        // Some browsers cannot encode WebP and fall back to PNG, so trust the blob's type
        const extension = FILE_EXTENSIONS[blob.type] ?? "png";
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = `${fileName}-edited.${extension}`;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 10000);
        setStatus(`Saved ${link.download} (${engine.width}×${engine.height}).`);
    } catch {
        setStatus("Could not save the image.");
    }
}

saveButtons.forEach((button) => button.addEventListener("click", saveImage));

/* ---------- Upscale (done by Pillow on the server) ---------- */

// Pause editing while a request runs, so the image cannot change underneath it
function setBusy(on) {
    busy = on;
    editControls.disabled = on || !hasImage;
    exportControls.disabled = on || !hasImage;
    uploadButton.disabled = on;
    saveButtons.forEach((button) => { button.disabled = on || !hasImage; });
    updateHistoryButtons();
}

async function upscaleImage() {
    if (!hasImage || busy) return;

    if (engine.width * engine.height * UPSCALE_FACTOR ** 2 > MAX_UPSCALE_PIXELS) {
        setStatus(`Too large to upscale: the result would pass ${MAX_UPSCALE_PIXELS / 1e6} megapixels.`);
        return;
    }

    setBusy(true);
    setStatus("Upscaling on the server...");

    try {
        const body = new FormData();
        body.append("image", await engine.baseBlob(), "image.png");

        const response = await fetch("/api/upscale", { method: "POST", body });
        if (!response.ok) {
            const { error } = await response.json().catch(() => ({}));
            throw new Error(error || `server error ${response.status}`);
        }

        const bitmap = await createImageBitmap(await response.blob());
        engine.replaceBase(bitmap);
        bitmap.close();

        afterGeometryChange();
        setStatus(`Upscaled to ${engine.width}×${engine.height}.`);
    } catch (error) {
        setStatus(`Upscale failed: ${error.message}`);
    } finally {
        setBusy(false);
    }
}

/* ---------- Canvas input: zoom, pan, crop, draw ---------- */

uploadButton.addEventListener("click", () => input.click());
zoomInButton.addEventListener("click", () => zoom(ZOOM_STEP));
zoomOutButton.addEventListener("click", () => zoom(1 / ZOOM_STEP));

// Scroll wheel zoom around the cursor
canvasArea.addEventListener("wheel", (event) => {
    if (!hasImage) return; // let the page scroll normally when there is no image

    event.preventDefault();

    const sp = screenPoint(event);
    const anchorX = sp.x - canvasSize.width / 2;
    const anchorY = sp.y - canvasSize.height / 2;

    // Normalize the delta: some mice report lines or pages instead of pixels
    let delta = event.deltaY;
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
        delta *= 16;
    } else if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
        delta *= canvasSize.height;
    }
    delta = clamp(delta, -WHEEL_MAX_DELTA, WHEEL_MAX_DELTA);

    // Exponential scaling feels consistent and works for both mouse wheels and trackpads
    zoom(Math.exp(-delta * WHEEL_SENSITIVITY), anchorX, anchorY);
}, { passive: false });

canvasArea.addEventListener("pointerdown", (event) => {
    if (!hasImage || busy || event.target.closest(".zoom-controls, .history-controls")) return;

    // Middle button, or Space held, pans in any mode. In pan mode a plain drag pans once zoomed in.
    const panning = event.button === 1
        || (event.button === 0 && (spaceHeld || (mode === "pan" && view.scale > MIN_SCALE)));

    if (panning) {
        canvasArea.style.cursor = "";
        drag = { type: "pan", lastX: event.clientX, lastY: event.clientY };
    } else if (event.button !== 0) {
        return;
    } else if (mode === "crop") {
        const handle = hitTest(screenPoint(event));
        if (!handle) return;
        drag = { type: "crop", handle, start: clientToPreview(event), rect: { ...crop } };
    } else if (mode === "draw") {
        const tool = document.querySelector('input[name="mark-tool"]:checked').value;
        // Size is relative to the image, so marks look the same on small and large photos
        const width = (Number(markSize.value) * Math.max(engine.width, engine.height)) / 1000
            * (tool === "highlighter" ? 3 : 1);
        engine.beginStroke(tool, markColor.value, width, engine.toBase(clientToPreview(event)));
        drag = { type: "draw" };
    } else {
        return;
    }

    event.preventDefault();
    canvasArea.setPointerCapture(event.pointerId);
    canvasArea.classList.toggle("is-panning", drag.type === "pan");
    requestRender();
});

canvasArea.addEventListener("pointermove", (event) => {
    if (!drag) {
        if (mode === "crop" && hasImage && !spaceHeld) {
            canvasArea.style.cursor = CROP_CURSORS[hitTest(screenPoint(event))] ?? "";
        }
        return;
    }

    if (drag.type === "pan") {
        view.x += event.clientX - drag.lastX;
        view.y += event.clientY - drag.lastY;
        drag.lastX = event.clientX;
        drag.lastY = event.clientY;
    } else if (drag.type === "crop") {
        const p = clientToPreview(event);
        if (drag.handle === "move") {
            crop.x = clamp(drag.rect.x + p.x - drag.start.x, 0, preview.width - drag.rect.w);
            crop.y = clamp(drag.rect.y + p.y - drag.start.y, 0, preview.height - drag.rect.h);
        } else {
            crop = resizeCrop(drag.handle, p, drag.rect);
        }
        updateCropStatus();
    } else if (drag.type === "draw") {
        engine.extendStroke(engine.toBase(clientToPreview(event)));
    }

    requestRender();
});

function endDrag() {
    if (!drag) return;
    if (drag.type === "draw") engine.endStroke();
    drag = null;
    canvasArea.classList.remove("is-panning");
    requestRender();
}

canvasArea.addEventListener("pointerup", endDrag);
canvasArea.addEventListener("pointercancel", endDrag);

// Block the browser's native image drag as a safeguard
canvasArea.addEventListener("dragstart", (event) => event.preventDefault());

document.addEventListener("keydown", (event) => {
    const modifier = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();

    if (modifier && key === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
    } else if (modifier && key === "y") {
        event.preventDefault();
        redo();
    } else if (event.key === " " && !event.target.closest("button, input, select, summary")) {
        event.preventDefault();
        spaceHeld = true;
        updateControls();
    } else if (mode === "crop" && hasImage && event.target === document.body) {
        if (event.key === "Enter") applyCrop();
        else if (event.key === "Escape") resetCrop();
    }
});

document.addEventListener("keyup", (event) => {
    if (event.key === " ") {
        spaceHeld = false;
        updateControls();
    }
});

// Track the canvas size, including changes from window resizing or layout changes
const resizeObserver = new ResizeObserver(() => {
    canvasSize.width = canvasArea.clientWidth;
    canvasSize.height = canvasArea.clientHeight;

    const dpr = window.devicePixelRatio || 1;
    overlay.width = Math.round(canvasSize.width * dpr);
    overlay.height = Math.round(canvasSize.height * dpr);

    requestRender();
});
resizeObserver.observe(canvasArea);

/* ---------- Loading an image ---------- */

// The user selects a file: decode it into the engine
input.addEventListener("change", async () => {
    const file = input.files[0];
    input.value = ""; // allows selecting the same file again later
    if (!file || busy) return;

    if (!ALLOWED_TYPES.includes(file.type)) {
        setStatus("Unsupported file type.");
        return;
    }

    if (engine.isEdited && !confirm("Opening a new image discards your unsaved edits. Continue?")) {
        return;
    }

    setStatus(`Loading ${file.name}...`);

    try {
        const bitmap = await createImageBitmap(file); // applies EXIF orientation
        engine.load(bitmap);
        bitmap.close();
    } catch {
        setStatus("Could not read this image.");
        return;
    }

    fileName = file.name.replace(/\.[^.]+$/, "") || "image";
    hasImage = true;
    placeholder.hidden = true;
    preview.hidden = false;
    editControls.disabled = false;
    exportControls.disabled = false;
    saveButtons.forEach((button) => { button.disabled = false; });

    resetView();
    resetCrop();
    syncSliders();
    updateHistoryButtons();

    const w = engine.width;
    const h = engine.height;
    const sizeMessage = `Loaded image (${w}×${h}).`;
    setStatus(w * h > LARGE_IMAGE_PIXELS
        ? `${sizeMessage} Large images may edit slowly.`
        : sizeMessage);
});

// Set the initial state
setMode("pan");
updateControls();
updateHistoryButtons();

// Tools panel tabs
const tabBar = document.querySelector(".tab-bar");
const tabs = Array.from(tabBar.querySelectorAll(".tab"));

function activateTab(selectedTab) {
    tabs.forEach((tab) => {
        const isSelected = tab === selectedTab;
        const panel = document.getElementById(tab.getAttribute("aria-controls"));

        tab.classList.toggle("is-active", isSelected);
        tab.setAttribute("aria-selected", String(isSelected));
        tab.tabIndex = isSelected ? 0 : -1;
        panel.hidden = !isSelected;
    });
    selectedTab.focus();
}

tabs.forEach((tab) => {
    tab.addEventListener("click", () => activateTab(tab));
});

// Arrow keys, Home, and End move between tabs (the Tab key moves into the panel)
tabBar.addEventListener("keydown", (event) => {
    const currentIndex = tabs.indexOf(event.target);
    if (currentIndex === -1) return;

    let nextIndex;
    switch (event.key) {
        case "ArrowRight":
            nextIndex = (currentIndex + 1) % tabs.length;
            break;
        case "ArrowLeft":
            nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
            break;
        case "Home":
            nextIndex = 0;
            break;
        case "End":
            nextIndex = tabs.length - 1;
            break;
        default:
            return;
    }

    event.preventDefault();
    activateTab(tabs[nextIndex]);
});
