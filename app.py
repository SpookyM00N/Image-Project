import io

from flask import Flask, jsonify, render_template, request, send_file
from PIL import Image, ImageFilter, UnidentifiedImageError

SCALE = 2  # must match UPSCALE_FACTOR in static/js/app.js
MAX_OUTPUT_PIXELS = 12_000_000  # must match MAX_UPSCALE_PIXELS in app.js (about a 3 MP input)

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 25 * 1024 * 1024  # reject uploads over 25 MB


@app.errorhandler(413)
def too_large(_error):
    return jsonify(error="The image file is too large."), 413


@app.route("/")
def index():
    return render_template("index.html")


@app.post("/api/upscale")
def upscale():
    file = request.files.get("image")
    if file is None:
        return jsonify(error="No image was sent."), 400

    try:
        with Image.open(file.stream) as source:
            width, height = source.size  # read from the header, nothing is decoded yet
            if width * height * SCALE * SCALE > MAX_OUTPUT_PIXELS:
                return jsonify(error="This image is too large to upscale."), 413

            image = source.convert("RGBA")  # decodes the pixels
    except Image.DecompressionBombError:
        return jsonify(error="This image is too large to upscale."), 413
    except (UnidentifiedImageError, OSError):
        return jsonify(error="That file is not a readable image."), 400

    # Lanczos is a high-quality resampling filter (RGBA is resized with premultiplied alpha)
    resized = image.resize((width * SCALE, height * SCALE), Image.Resampling.LANCZOS)

    # Interpolation softens edges slightly, so apply a mild unsharp mask to the colour channels.
    # Remove this step if you prefer the plain Lanczos result.
    alpha = resized.getchannel("A")
    result = resized.convert("RGB").filter(ImageFilter.UnsharpMask(radius=1.2, percent=60, threshold=2))
    if alpha.getextrema() != (255, 255):  # keep transparency only when the image has some
        result.putalpha(alpha)

    buffer = io.BytesIO()
    result.save(buffer, format="PNG", compress_level=3)  # lower compression = faster on slow machines
    buffer.seek(0)
    return send_file(buffer, mimetype="image/png")


if __name__ == "__main__":
    app.run(debug=True)
