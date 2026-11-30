const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/webp", "image/bmp", "image/gif"];
const LARGE_IMAGE_PIXELS = 2560 * 1440; // show a warning above 1440p (about 3.7 million pixels)
const MIN_SCALE = 1; // the fitted size when the image first loads
const MAX_SCALE = 8;
const ZOOM_STEP = 1.25;
const SCALE_EPSILON = 1e-6; // tolerance for snapping to the fitted size
const WHEEL_SENSITIVITY = 0.0015; // higher values zoom faster per scroll
const WHEEL_MAX_DELTA = 100; // caps a single wheel event so one large jump cannot overshoot

const input = document.getElementById("image-input");
const preview = document.getElementById("preview");
const placeholder = document.getElementById("placeholder");
const statusText = document.getElementById("status");
const canvasArea = document.querySelector(".canvas-area");
const zoomInButton = document.getElementById("zoom-in");
const zoomOutButton = document.getElementById("zoom-out");

let currentObjectUrl = null;
let hasImage = false;
let renderQueued = false;

// Current view state: zoom level and pan offset in pixels, relative to the canvas center
const view = { scale: MIN_SCALE, x: 0, y: 0 };

// Canvas size, cached and kept up to date by a ResizeObserver
const canvasSize = { width: 0, height: 0 };

// Pan drag state
const pan = { active: false, lastX: 0, lastY: 0 };

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function setStatus(message) {
    statusText.textContent = message;
}

// Keep the image covering the canvas: it may move only until its edge reaches the canvas border
function clampOffsets() {
    if (!hasImage) {
        view.x = 0;
        view.y = 0;
        return;
    }

    const nw = preview.naturalWidth;
    const nh = preview.naturalHeight;

    // Size of the image fitted inside the canvas at scale 1 (object-fit: contain)
    const fit = Math.min(canvasSize.width / nw, canvasSize.height / nh);
    const maxX = Math.max(0, (nw * fit * view.scale - canvasSize.width) / 2);
    const maxY = Math.max(0, (nh * fit * view.scale - canvasSize.height) / 2);

    view.x = clamp(view.x, -maxX, maxX);
    view.y = clamp(view.y, -maxY, maxY);
}

// Write the transform once per animation frame, no matter how many events arrived
function render() {
    renderQueued = false;
    clampOffsets();
    preview.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
}

function requestRender() {
    if (!renderQueued) {
        renderQueued = true;
        requestAnimationFrame(render);
    }
}

// Update the buttons and the pan cursor state (only changes when the zoom level changes)
function updateControls() {
    canvasArea.classList.toggle("is-pannable", hasImage && view.scale > MIN_SCALE);
    zoomInButton.disabled = !hasImage || view.scale >= MAX_SCALE;
    zoomOutButton.disabled = !hasImage || view.scale <= MIN_SCALE;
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

// Scroll wheel zoom around the cursor
canvasArea.addEventListener("wheel", (event) => {
    if (!hasImage) return; // let the page scroll normally when there is no image

    event.preventDefault();

    // Cursor position relative to the canvas center (the padding box excludes the border)
    const rect = canvasArea.getBoundingClientRect();
    const anchorX = event.clientX - rect.left - canvasArea.clientLeft - canvasSize.width / 2;
    const anchorY = event.clientY - rect.top - canvasArea.clientTop - canvasSize.height / 2;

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

// Start a pan drag only when zoomed in and not clicking the zoom buttons
canvasArea.addEventListener("pointerdown", (event) => {
    if (!hasImage || event.button !== 0 || view.scale <= MIN_SCALE) return;
    if (event.target.closest(".zoom-controls")) return;

    event.preventDefault();
    pan.active = true;
    pan.lastX = event.clientX;
    pan.lastY = event.clientY;
    canvasArea.setPointerCapture(event.pointerId);
    canvasArea.classList.add("is-panning");
});

canvasArea.addEventListener("pointermove", (event) => {
    if (!pan.active) return;

    view.x += event.clientX - pan.lastX;
    view.y += event.clientY - pan.lastY;
    pan.lastX = event.clientX;
    pan.lastY = event.clientY;
    requestRender();
});

function endPan() {
    pan.active = false;
    canvasArea.classList.remove("is-panning");
}

canvasArea.addEventListener("pointerup", endPan);
canvasArea.addEventListener("pointercancel", endPan);

// Block the browser's native image drag as a safeguard
canvasArea.addEventListener("dragstart", (event) => event.preventDefault());

// Track the canvas size, including changes from window resizing or layout changes
const resizeObserver = new ResizeObserver(() => {
    canvasSize.width = canvasArea.clientWidth;
    canvasSize.height = canvasArea.clientHeight;
    requestRender();
});
resizeObserver.observe(canvasArea);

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
        setStatus(`This image is ${w}×${h}. Editing may be slow.`);
    }
});

preview.addEventListener("error", () => {
    if (!currentObjectUrl) return;

    clearPreview();
    input.value = "";
    setStatus("Could not read this image.");
});

// Set the initial state of the zoom buttons
updateControls();

// Tools panel tabs
const tabs = document.querySelectorAll(".tab-bar .tab");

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


