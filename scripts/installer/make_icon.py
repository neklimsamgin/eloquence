#!/usr/bin/env python3
"""Generate the Eloquence application icon.

A rounded square with an indigo->violet gradient and a white waveform
(voice) motif. Writes a multi-resolution .ico plus a 256px PNG preview.
"""
import os

from PIL import Image, ImageDraw

S = 256  # master size

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

# vertical gradient: deep indigo -> violet
top = (30, 27, 75)       # #1E1B4B
bottom = (124, 58, 237)  # #7C3AED
grad = Image.new("RGBA", (S, S))
gd = ImageDraw.Draw(grad)
for y in range(S):
    t = y / (S - 1)
    gd.line(
        [(0, y), (S, y)],
        fill=tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,),
    )

# rounded-square mask
mask = Image.new("L", (S, S), 0)
md = ImageDraw.Draw(mask)
md.rounded_rectangle([0, 0, S - 1, S - 1], radius=58, fill=255)
img.paste(grad, (0, 0), mask)

# waveform bars (a spoken voice)
d = ImageDraw.Draw(img)
heights = [0.34, 0.52, 0.72, 0.90, 0.62, 0.78, 0.44]
n = len(heights)
bw, gap = 16, 12
x0 = (S - (n * bw + (n - 1) * gap)) / 2
cy = S / 2
for i, h in enumerate(heights):
    bh = h * 150
    x = x0 + i * (bw + gap)
    d.rounded_rectangle(
        [x, cy - bh / 2, x + bw, cy + bh / 2],
        radius=bw / 2,
        fill=(255, 255, 255, 246),
    )

assets = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets")
os.makedirs(assets, exist_ok=True)
ico = os.path.join(assets, "icon.ico")
img.save(ico, format="ICO",
         sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
img.save(os.path.join(assets, "icon.png"))
print("wrote", ico, os.path.getsize(ico), "bytes")
