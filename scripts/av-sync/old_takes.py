"""Camera offsets for Mac takes recorded before the capture helper wrote the camera itself.

  python3 old_takes.py <recordings folder> [...]

Only reads. For every take with a WebM camera it prints the offset that the take was saved with
and a better one, in milliseconds, ready for `assets[].cameraTrack.offsetMs` in a project's
edit.json. Negative means that the camera file starts before the screen file.

The saved offset counted until the app heard that the capture had begun, 0.1 to 0.6 s after the
first screen frame, so the camera plays that much too early. The screen file was created with its
first frame and the take is named after the moment the camera started, so the time between the two
is nearly the offset.

How good that is was measured on six takes made for it with the old recorder, on one Intel
MacBook Pro, with a drawn camera picture that flashed at the same known times as the screen. The
time between the two put the camera 6 to 38 ms late, 30 ms in the middle, and up to 56 ms by a
second way of finding the flashes. BIAS_MS takes the middle of that out. No take with a real
camera had a known answer, and a camera's own delay is not included: look at one take before
changing them all. It needs the original screen file, because a copy may have a new creation
date. Those are left out.
"""
import glob, json, os, re, sys

BIAS_MS = 30

for folder in sys.argv[1:]:
    for path in sorted(glob.glob(os.path.join(folder, "recording-*.session.json"))):
        with open(path, encoding="utf8") as file:
            session = json.load(file)
        screen, camera = session.get("screenVideoPath", ""), session.get("webcamVideoPath") or ""
        saved = session.get("webcamOffsetMs")
        started = re.search(r"recording-(\d{13})\.mp4$", screen)
        if not started or not camera.endswith(".webm") or saved is None or not os.path.exists(screen):
            continue
        better = round(int(started.group(1)) - os.stat(screen).st_birthtime * 1000) - BIAS_MS
        late = better - saved
        note = "" if -BIAS_MS <= late <= 2000 else "  not used: the screen file is a copy, or the clock changed"
        print("%s  saved %6d  better %6d  (camera now %4d ms early)%s"
              % (os.path.basename(screen), saved, better, late, note))
