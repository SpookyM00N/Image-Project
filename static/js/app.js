const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/webp", "image/bmp", "image/gif"];
const LARGE_IMAGE_PIXELS = 2560 * 1440; // show a warning above 1440p (about 3.7 million pixels)

const input = document.getElementById("image-input");
const preview = document.getElementById("preview");
const placeholder = document.getElementById("placeholder");
const statusText = document.getElementById("status");

let currentObjectUrl = null;

function setStatus(message) {
    statusText.textContent = message;
}

function clearPreview() {
    if (currentObjectUrl) {
        URL.revokeObjectURL(currentObjectUrl);
        currentObjectUrl = null;
    }
    preview.removeAttribute("src");
    placeholder.hidden = false;
}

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

// The image has decoded: hide the placeholder, report its size, and warn if it is large
preview.addEventListener("load", () => {
    if (!currentObjectUrl) return;

    const w = preview.naturalWidth;
    const h = preview.naturalHeight;

    placeholder.hidden = true;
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
