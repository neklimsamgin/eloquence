import sys
sys.path.insert(0, '/home/z/my-project/scripts/phonetics')
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import parselmouth
import json

analysis_dir = '/tmp/realtest'
with open(f'{analysis_dir}/analysis.json') as f:
    analysis = json.load(f)
word = analysis['words'][0]
snd = parselmouth.Sound(f'{analysis_dir}/audio.wav')
w_start, w_end = word['start'], word['end']
pad = min(0.12, max(0.04, (w_end - w_start) * 0.12))
t0 = max(0.0, w_start - pad)
t1 = min(snd.get_total_duration(), w_end + pad)
print('span', t0, t1)

fig, axes = plt.subplots(
    3, 1, figsize=(11.6, 8.2), dpi=110, sharex=True,
    gridspec_kw={"height_ratios": [1.05, 2.1, 1.0], "hspace": 0.14},
)
fig.suptitle(f"\u201c{word['word']}\u201d {word.get('display','')}")

part = snd.extract_part(from_time=t0, to_time=t1, preserve_times=True)
xs = np.asarray(part.xs())
vals = np.asarray(part.values)[0]
axes[0].plot(xs, vals, color="#111827", lw=0.7)
axes[0].set_xlim(t0, t1)

sg = part.to_spectrogram(window_length=0.005, maximum_frequency=5000, time_step=0.002)
power = np.array(sg.values, dtype=float)
print('spec shape', power.shape)
db = 10.0 * np.log10(power + 1e-12)
dbmax = db.max()
norm = np.clip((db - (dbmax - 50.0)) / 50.0, 0.0, 1.0)
img = 1.0 - norm
axes[1].imshow(img, origin="lower", aspect="auto",
               extent=(sg.xmin, sg.xmax, sg.ymin, sg.ymax),
               cmap="gray", interpolation="bilinear", vmin=0.0, vmax=1.0)
axes[1].set_ylim(0, 5000)

tracks = word.get('tracks', {})
for n in range(1, 5):
    t = tracks.get('t', [])
    series = tracks.get(f'f{n}', [])
    px = [tt for tt, v in zip(t, series) if v]
    py = [v for v in series if v]
    if px:
        axes[1].plot(px, py, "o", ms=2.6)

# phone labels
for i, ph in enumerate(word.get('phones', [])):
    cx = (ph['start'] + ph['end']) / 2.0
    y = 1.02 * 5000 * (0.78 if i % 2 else 1.0)
    axes[1].text(cx, y, ph['ipa'], ha="center", va="top", fontsize=10)

# pitch panel
ps = tracks.get('pitch', [])
px = [tt for tt, p in zip(tracks.get('t', []), ps) if p is not None]
py = [p for p in ps if p is not None]
if px:
    axes[2].plot(px, py, lw=2.0)
axes[2].set_xlim(t0, t1)
axes[2].set_ylim(60, 300)
axes[2].xaxis.set_major_formatter(lambda x, pos: f"{x:.2f}")

handles = [plt.Line2D([], [], marker="o", ls="", color="#dc2626", label=f"F{n}", ms=5) for n in range(1, 5)]
axes[1].legend(handles=handles, loc="lower left", ncols=4, fontsize=9)

print('saving...')
fig.savefig('/tmp/bisect.png', bbox_inches="tight", facecolor="white")
print('saved OK')
