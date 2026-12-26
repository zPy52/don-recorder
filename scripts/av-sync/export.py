"""Sound, screen and camera offsets in an export, and in anything else that plays one.

  python3 export.py <empty folder> [<case> ...]
  python3 export.py --make <folder> <case>     only make the take and its project
  python3 export.py --measure <video>          only measure, for example a capture of the editor

Makes takes where the screen flashes, the camera flashes and a beep sounds at the same moment,
exports each with `don export`, and measures the three in the result. Prints one JSON object per
case, in milliseconds: `sound` and `camera` against the screen flash, positive when late. The
frames are 16.7 ms apart, so a perfect export still spreads over about one of them.
Needs numpy, and ffmpeg with libx264 and libvpx on PATH.
"""
import json, os, random, subprocess, sys
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
HEAD = 1.437  # the camera file starts this much before the screen file, like a webm of old takes

#            seconds  screen fps      picture  sound   camera          cuts speed
CASES = {
    "plain": (60, "60", "constant", 48000, None, 0, False),
    "long": (600, "60", "still", 48000, "webm", 0, False),
    "cuts": (120, "60", "still", 48000, "webm", 40, False),
    "ntsc441": (120, "30000/1001", "constant", 44100, "mp4", 40, False),
    "speed": (120, "60", "still", 48000, "webm", 6, True),
    "short": (60, "60", "still", 48000, "webm", 10, False),
}


def run(*args, **kw):
    return subprocess.run([str(a) for a in args], check=True, stdout=subprocess.PIPE, **kw).stdout


def events(seconds):
    rng = random.Random(7)
    at, found = 0.8, []
    while at < seconds - 1:
        found.append(round(at * 60) / 60.0)
        at += 1.0 + rng.random() * 0.4
    return found


def video(path, seconds, fps, at, shift, still, codec, colours):
    """Two colours, the second for 200 ms from each event; with `still`, frames that repeat
    the last one are mostly dropped, the way screen capture and a starved camera leave them."""
    num, _, den = fps.partition("/")
    rate = float(num) / float(den or 1)
    w, h = 640, 360
    rng = random.Random(3)
    frames, stamps, last = [], [], None
    for n in range(int((seconds + shift) * rate)):
        t = n / rate - shift
        # The nearest frame, not the next one: a 30 fps camera would otherwise read half a frame late.
        lit = any(-0.5 / rate <= t - e < 0.2 for e in at)
        if still and lit == last and stamps and n - stamps[-1] < still and rng.random() < 0.8:
            continue
        frames.append(lit)
        stamps.append(n)
        last = lit
    timescale = int(num)
    step = int(den or 1)
    raw = [np.full((h, w, 3), c, np.uint8).tobytes() for c in colours]
    listing = path + ".ts"
    encoder = (["-c:v", "libvpx", "-b:v", "1M", "-deadline", "realtime", "-cpu-used", "8"]
               if codec == "webm" else ["-c:v", "libx264", "-preset", "ultrafast", "-bf", "0", "-g", "120"])
    # Frame n of the pipe is given the time of frame stamps[n].
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s",
                          "%dx%d" % (w, h), "-r", fps, "-i", "-"] + encoder +
                         ["-pix_fmt", "yuv420p", "-fps_mode", "passthrough", listing + "." + codec],
                         stdin=subprocess.PIPE)
    for lit in frames:
        p.stdin.write(raw[1 if lit else 0])
    p.stdin.close()
    assert p.wait() == 0
    # Retime the packets: setts reads each packet's own index and there is no per-packet table,
    # so the table is written as runs of kept frames.
    pieces, start = [], 0
    for i in range(1, len(stamps) + 1):
        if i == len(stamps) or stamps[i] - stamps[i - 1] != 1:
            pieces.append((start, i, stamps[start] - start))
            start = i
    expr = nest(pieces)
    run("ffmpeg", "-v", "error", "-y", "-i", listing + "." + codec, "-c", "copy",
        "-video_track_timescale" if codec == "mp4" else "-metadata",
        timescale if codec == "mp4" else "title=x",
        "-bsf:v", "setts=ts='(N+%s)*%d/%d/TB'" % (expr, step, timescale), path)
    os.remove(listing + "." + codec)


def nest(pieces):
    """A balanced if() over runs of frames, so its depth stays logarithmic."""
    if len(pieces) == 1:
        return str(pieces[0][2])
    mid = len(pieces) // 2
    return "if(lt(N,%d),%s,%s)" % (pieces[mid][0], nest(pieces[:mid]), nest(pieces[mid:]))


def sound(path, seconds, rate, at):
    x = np.zeros(int(seconds * rate), np.float32)
    t = np.arange(int(0.08 * rate)) / float(rate)
    beep = (0.5 * np.sin(2 * np.pi * 2000 * t)).astype(np.float32)
    for e in at:
        i = int(round(e * rate))
        x[i:i + len(beep)] += beep
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(rate), "-ac", "1", "-i", "-",
                    "-c:a", "aac", "-b:a", "160k", path], input=x.tobytes(), check=True)


def project(path, screen, camera, seconds, cuts, speed):
    rng = random.Random(11)
    trims = []
    for i in range(cuts):
        at = (i + 1) * seconds / (cuts + 1.0) + rng.uniform(-0.5, 0.5)
        trims.append({"id": "t%d" % i, "assetId": "a", "clipId": "c", "startSec": round(at, 4),
                      "endSec": round(at + rng.uniform(0.2, 1.1), 4), "origin": "agent"})
    speeds = [{"id": "s%d" % i, "startMs": int(s * 1000), "endMs": int((s + 12) * 1000), "speed": f}
              for i, (s, f) in enumerate([(15, 1.5), (45, 2), (80, 1.25)])] if speed else []
    stamp = "2026-01-01T00:00:00.000Z"
    json.dump({
        "schemaVersion": 9,
        "project": {"id": "p", "title": "sync", "createdAt": stamp, "updatedAt": stamp, "primaryAssetId": "a"},
        "assets": [{"id": "a", "kind": "video", "label": "screen", "originalPath": screen, "durationSec": seconds,
                    "video": {"codec": "h264", "width": 640, "height": 360, "fps": 60},
                    "cameraTrack": {"sourcePath": camera, "startMs": 0, "offsetMs": -int(HEAD * 1000),
                                    "visible": True} if camera else None}],
        "transcript": None, "transcripts": [],
        "timeline": {"clips": [{"id": "c", "assetId": "a", "sourceStartSec": 0, "sourceEndSec": seconds,
                                "timelineStartSec": 0, "timelineEndSec": seconds, "wordRefs": [], "origin": "system",
                                "reason": "x"}],
                     "gaps": [], "trimRanges": trims, "muteRanges": [], "speedRanges": [], "captionRanges": []},
        "annotations": [], "zoomRanges": [], "shaderEffectRanges": [], "audioTracks": [],
        "legacyEditor": {"wallpaper": "#000000", "padding": 0, "aspectRatio": "auto", "borderRadius": 0,
                         "shadowIntensity": 0, "backgroundBlur": 0, "autoZoomEnabled": False, "speedRegions": speeds}}, open(path, "w"))


def onsets(times, level):
    lit = level > (level.min() + level.max()) / 2
    return times[1:][lit[1:] & ~lit[:-1]]


def measure(path, camera):
    size = json.loads(run("ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=width,height", "-of", "json", path).decode())["streams"][0]
    w, h = 96, int(round(96.0 * size["height"] / size["width"]))
    raw = np.frombuffer(run("ffmpeg", "-v", "fatal", "-i", path, "-an", "-fps_mode", "passthrough", "-vf",
                            "scale=%d:%d:flags=area,format=rgb24" % (w, h), "-f", "rawvideo", "-"),
                        np.uint8).reshape(-1, h, w, 3).astype(np.int16)
    stamps = np.sort([float(s.strip(",")) for s in run(
        "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0",
        path).decode().split()])
    n = min(len(raw), len(stamps))
    raw, stamps = raw[:n], stamps[:n]
    rate = 48000
    wave = np.frombuffer(run("ffmpeg", "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", rate, "-f", "f32le", "-"),
                      "<f4")
    level = np.convolve(np.abs(wave), np.ones(48) / 48, "same")
    loud = np.flatnonzero(level > 0.3 * np.percentile(level[level > 0.02], 90))
    beeps = loud[np.insert(np.diff(loud) > 0.3 * rate, 0, True)] / float(rate)
    # The screen goes from black to white and the camera from blue to yellow, so the pixel whose
    # three channels all swing is the screen and the one whose red and blue swap is the camera.
    # That also finds them in a capture of the whole editor.
    few = raw[::max(1, len(raw) // 600)]
    swing = (few.max(axis=0) - few.min(axis=0)).min(axis=2)
    y, x = np.unravel_index(np.argmax(swing), swing.shape)
    assert swing[y, x] > 100, "no flash in the picture"
    flash = onsets(stamps, raw[:, y, x, 1].astype(float))
    out = {"seconds": round(float(stamps[-1]), 1), "sound": against(flash, beeps)}
    if camera:
        warmth = few[:, :, :, 0] - few[:, :, :, 2]
        spread = warmth.max(axis=0) - warmth.min(axis=0)
        y, x = np.unravel_index(np.argmax(spread), spread.shape)
        assert spread[y, x] > 150, "no camera in the picture"
        out["camera"] = against(flash, onsets(stamps, (raw[:, y, x, 0] - raw[:, y, x, 2]).astype(float)))
    return out


def against(flash, other):
    # A cut can join two beeps into one, which then belongs to the nearer flash only.
    near = [(f, other[np.abs(other - f).argmin()]) for f in flash]
    pairs = [(f, o - f) for f, o in near if abs(o - f) < 0.4 and np.abs(flash - o).min() == abs(o - f)]
    at = np.array([f for f, d in pairs])
    ms = np.array([d for f, d in pairs]) * 1000
    if "--detail" in sys.argv:
        for f, d in zip(at, ms):
            print("%8.2f s %+7.1f ms" % (f, d))
    third = max(1, len(at) // 3)
    return {"events": len(ms), "of": len(flash), "median": round(float(np.median(ms)), 1),
            "min": round(float(ms.min()), 1), "max": round(float(ms.max()), 1),
            "first_third": round(float(np.median(ms[:third])), 1), "last_third": round(float(np.median(ms[-third:])), 1),
            "drift": round(float(np.polyfit(at, ms, 1)[0] * (at[-1] - at[0])), 1)}


def make(folder, name):
    seconds, fps, picture, rate, camera, cuts, speed = CASES[name]
    at = events(seconds)
    base = os.path.join(folder, name, "take")
    os.makedirs(os.path.dirname(base), exist_ok=True)
    video(base + "-v.mp4", seconds, fps, at, 0, 60 if picture == "still" else 0, "mp4", [(0, 0, 0), (255, 255, 255)])
    sound(base + "-a.m4a", seconds, rate, at)
    run("ffmpeg", "-v", "error", "-y", "-i", base + "-v.mp4", "-i", base + "-a.m4a", "-c", "copy", base + ".mp4")
    cam = None
    if camera:
        cam = base + "-webcam." + camera
        video(cam, seconds, "30", at, HEAD, 12 if camera == "webm" else 0, camera, [(0, 0, 200), (220, 220, 0)])
    project(os.path.join(folder, name, "edit.json"), base + ".mp4", cam, seconds, cuts, speed)
    return base


def main():
    if sys.argv[1] == "--measure":  # any file that shows and plays one of these takes
        print(json.dumps(measure(sys.argv[2], True)))
        return
    if sys.argv[1] == "--make":
        print(make(os.path.abspath(sys.argv[2]), sys.argv[3]))
        return
    folder = os.path.abspath(sys.argv[1])
    os.makedirs(folder, exist_ok=True)
    for name in sys.argv[2:] or list(CASES):
        base = make(folder, name)
        source = measure(base + ".mp4", False)["sound"]
        run(os.path.join(ROOT, "don"), "--user-data-dir=" + os.path.join(folder, "profile"), "export",
            os.path.join(folder, name, "edit.json"), "-o", base + ".out.mp4", "--json", stderr=subprocess.DEVNULL)
        print(json.dumps({"case": name, "source_sound": source["median"], "export": measure(base + ".out.mp4", CASES[name][4])}))
        sys.stdout.flush()


if __name__ == "__main__":
    main()
