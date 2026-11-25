const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/webp", "image/bmp", "image/gif"];
const LARGE_IMAGE_PIXELS = 2560 * 1440; // show a warning above 1440p (about 3.7 million pixels)
const MIN_SCALE = 1; // the fitted size when the image first loads
const MAX_SCALE = 8;
const ZOOM_STEP = 1.25;

const input = document.getElementById("image-input");
const preview = document.getElementById("preview");
const placeholder = document.getElementById("placeholder");
const statusText = document.getElementById("status");
const canvasArea = document.querySelector(".canvas-area");
const zoomInButton = document.getElementById("zoom-in");
const zoomOutButton = document.getElementById("zoom-out");

let currentObjectUrl = null;
let hasImage = false;

// Current view state: zoom level and pan offset in pixels
const view = { scale: 1, x: 0, y: 0 };

// Pan drag state
let isPanning = false;
let lastX = 0;
let lastY = 0;

function setStatus(message) {
    statusText.textContent = message;
}

// Keep the image covering the canvas: it may move only until its edge reaches the canvas border
function clampView() {
    const canvasW = canvasArea.clientWidth;
    const canvasH = canvasArea.clientHeight;
    const nw = preview.naturalWidth;
    const nh = preview.naturalHeight;

    if (!hasImage || !nw || !nh) {
        view.x = 0;
        view.y = 0;
        return;
    }

    // Size of the image as it is fitted inside the canvas at scale 1 (object-fit: contain)
    const fit = Math.min(canvasW / nw, canvasH / nh);
    const displayedW = nw * fit * view.scale;
    const displayedH = nh * fit * view.scale;

    // Maximum distance the image can move from center in each direction
    const maxX = Math.max(0, (displayedW - canvasW) / 2);
    const maxY = Math.max(0, (displayedH - canvasH) / 2);

    view.x = Math.min(maxX, Math.max(-maxX, view.x));
    view.y = Math.min(maxY, Math.max(-maxY, view.y));
}

function applyView() {
    clampView();
    preview.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    canvasArea.classList.toggle("is-pannable", hasImage && view.scale > MIN_SCALE);
    zoomInButton.disabled = !hasImage || view.scale >= MAX_SCALE;
    zoomOutButton.disabled = !hasImage || view.scale <= MIN_SCALE;
}

function resetView() {
    view.scale = MIN_SCALE;
    view.x = 0;
    view.y = 0;
    applyView();
}

function zoom(factor) {
    if (!hasImage) return;

    view.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale * factor));

    // At the fitted size, re-center so the image never drifts off-canvas
    if (view.scale <= MIN_SCALE) {
        view.x = 0;
        view.y = 0;
    }

    applyView();
}

function clearPreview() {
    if (currentObjectUrl) {
        URL.revokeObjectURL(currentObjectUrl);
        currentObjectUrl = null;
    }
    preview.removeAttribute("src");
    placeholder.hidden = false;
    hasImage = false;
    resetView();
}

zoomInButton.addEventListener("click", () => zoom(ZOOM_STEP));
zoomOutButton.addEventListener("click", () => zoom(1 / ZOOM_STEP));

// Start a pan drag only when zoomed in and not clicking the zoom buttons
canvasArea.addEventListener("pointerdown", (event) => {
    if (!hasImage || event.button !== 0 || view.scale <= MIN_SCALE) return;
    if (event.target.closest(".zoom-controls")) return;

    event.preventDefault();
    isPanning = true;
    lastX = event.clientX;
    lastY = event.clientY;
    canvasArea.setPointerCapture(event.pointerId);
    canvasArea.classList.add("is-panning");
});

canvasArea.addEventListener("pointermove", (event) => {
    if (!isPanning) return;

    view.x += event.clientX - lastX;
    view.y += event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    applyView();
});

function endPan() {
    isPanning = false;
    canvasArea.classList.remove("is-panning");
}

canvasArea.addEventListener("pointerup", endPan);
canvasArea.addEventListener("pointercancel", endPan);

// Block the browser's native image drag as a safeguard
canvasArea.addEventListener("dragstart", (event) => event.preventDefault());

// The user selects a file: load it into the preview
input.addEventListener("change", () => {
    clearPreview();

    const file = input.files[0];
    if (!file) {
        setStatus("");
        return;
    }

    if (!ALLOWED_TYPES.includes(file.type)) {
        setStatus("Unsupported file type.");
        input.value = "";
        return;
    }

    currentObjectUrl = URL.createObjectURL(file);
    preview.src = currentObjectUrl;
    setStatus(`Loading ${file.name}...`);
});

// The image has decoded: hide the placeholder, enable zoom, report its size, and warn if it is large
preview.addEventListener("load", () => {
    if (!currentObjectUrl) return;

    const w = preview.naturalWidth;
    const h = preview.naturalHeight;

    placeholder.hidden = true;
    hasImage = true;
    resetView();
    setStatus(`Loaded image (${w}×${h}).`);

    if (w * h > LARGE_IMAGE_PIXELS) {
        alert(`This image is ${w}×${h}. Editing may be slow.`);
    }
});

preview.addEventListener("error", () => {
    if (!currentObjectUrl) return;

    clearPreview();
    input.value = "";
    setStatus("Could not read this image.");
});

// Keep the view within bounds if the window is resized
window.addEventListener("resize", applyView);

// Set the initial state of the zoom buttons
applyView();

