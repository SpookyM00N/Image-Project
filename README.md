# Open-Editz

A browser-based image editor built with Flask and vanilla JavaScript. Open an image, adjust it, crop, rotate, annotate, upscale it 2×, and save the result, with undo/redo and zoom/pan along the way.

**Live demo:** [https://open-editz.onrender.com/](https://open-editz.onrender.com/)

> The demo runs on a free hosting tier, so the first load after a period of inactivity can take about a minute while the server wakes up.

![Open-Editz overview](docs/screenshots/overview.png)

## Features

| Tool | What it does |
|---|---|
| **Adjust** | Gamma, temperature, contrast, saturation and sharpness sliders with live preview. Double-click a slider to reset it. |
| **Rotate and flip** | Rotate 90° left or right, flip horizontally or vertically. |
| **Crop** | Draggable crop frame with aspect-ratio presets (Free, Original, 1:1, 4:3, 3:2, 16:9). |
| **Upscale** | 2× upscaling on the server with Pillow (Lanczos resampling and a light unsharp mask). |
| **Mark** | Pen, highlighter, box and arrow annotations with adjustable color and size. |
| **History** | Undo and redo (last 20 steps). |
| **Canvas** | Scroll-wheel zoom, drag to pan, EXIF orientation respected on load. |
| **Save** | Export as PNG, JPEG or WebP at the full resolution of the image, with all edits applied. |

### Keyboard and mouse

| Action | Control |
|---|---|
| Undo / redo | `Ctrl+Z` / `Ctrl+Shift+Z` (or `Ctrl+Y`) |
| Zoom | Scroll wheel, or the zoom buttons |
| Pan | Drag when zoomed in, hold `Space` and drag, or use the middle mouse button |
| Apply / reset crop frame | `Enter` / `Esc` while the Crop tool is open |
| Reset one slider | Double-click it |

## Screenshots

| Crop | Mark | Upscale |
|---|---|---|
| ![Crop with aspect ratios](docs/screenshots/crop.png) | ![Annotations](docs/screenshots/mark.png) | ![Upscaled image size shown in the status line](docs/screenshots/upscale.png) |

*Upscale example: a 1200×800 image enlarged to 2400×1600, as shown in the status line under the canvas.*

## Tech stack

- **Back end:** Python, Flask, Pillow, Gunicorn (production)
- **Front end:** HTML, CSS and JavaScript (ES modules), Canvas API, no framework
- **UI:** Catppuccin Mocha color theme, Material Symbols icons
- **Hosting:** Render, deployed automatically from GitHub

## How it works

Most of the editing happens in the browser, in `static/js/engine.js`. The engine keeps the image as a pipeline:

```
base image  ->  adjustments  ->  marks
```

- **Crop, rotate and flip** produce a new base image. The previous one is kept so the step can be undone.
- **Adjustments** are plain numbers applied on every render, so they stay editable. Gamma, temperature and contrast are baked into per-channel lookup tables; saturation is applied per pixel; sharpness uses a 3×3 kernel.
- **Marks** are stored as vector strokes in image coordinates, drawn after the filters, and move with the image when it is cropped or rotated.
- **History** is a list of snapshots with an index. Snapshots share the same objects instead of copying the image, because base images and mark lists are never modified after they are created.
- **Preview vs. export:** the editor filters a downscaled preview (up to 2048 px) to stay responsive. Saving re-runs the same pipeline at full resolution.
- **Upscaling** is the only server-side step. The browser sends the current base image to `POST /api/upscale`, and Pillow returns a 2× PNG.

`static/js/app.js` handles the interface: zoom and pan, converting pointer positions between screen and image coordinates, the crop frame, drawing, and the tool panels.

### API

`POST /api/upscale`: multipart form with an `image` field. Returns the upscaled PNG, or a JSON error (`400` for a missing or unreadable image, `413` when the image is too large).

## Project structure

```
.
├── app.py                 # Flask app and the /api/upscale endpoint
├── requirements.txt
├── templates/
│   └── index.html
├── static/
│   ├── css/
│   │   ├── style.css      # base layout and theme
│   │   └── editor.css     # editing tools UI
│   ├── fonts/             # Nerd Font used for the tab and zoom icons
│   └── js/
│       ├── app.js         # interface and input handling
│       └── engine.js      # editing engine: filters, geometry, marks, history, export
└── docs/                  # images used in this README
```

## Run it locally

You need Python 3.10 or newer.

```bash
git clone https://github.com/<your-username>/<your-repo>.git
cd <your-repo>

python -m venv venv
# Windows:      venv\Scripts\activate
# macOS/Linux:  source venv/bin/activate

pip install -r requirements.txt
python app.py
```

Then open <http://127.0.0.1:5000>.

## Deploy

The live demo runs on [Render](https://render.com) as a Python web service connected to this repository, so each push to the main branch redeploys it.

| Setting | Value |
|---|---|
| Build command | `pip install -r requirements.txt` |
| Start command | `gunicorn app:app --workers 1 --timeout 120` |

## Limitations

- Upscaling is limited by image size: the server rejects results above `MAX_OUTPUT_PIXELS` (12 megapixels by default, about a 3 MP input). Lower it on small hosting plans.
- Upscaling uses classic resampling, so it enlarges cleanly but does not add new detail the way AI upscalers do.
- The on-screen preview is capped at 2048 px, so the extra pixels from upscaling show up in the saved file, not in the preview.
- Animated GIFs load as a single frame.
- The Material Symbols icons load from Google Fonts, so the icon buttons need an internet connection unless the font is self-hosted.

## Ideas for next steps

- Free-angle rotation (straighten)
- Text labels as a marking tool
- Automated tests for the filter and crop maths
- A swappable AI upscaling model behind the same endpoint

## License

Add a license of your choice (for example MIT) in a `LICENSE` file, and reference it here.
