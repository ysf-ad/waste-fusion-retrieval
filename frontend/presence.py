"""Camera-only "item placed" detector: replaces the PIR motion sensor.

Pure Python, no numpy/OpenCV. Feed it tiny grayscale frames (default 32x24, about
4 per second) and it says when something was put in view and then held still, which
is the moment to start the countdown. A hand sweeping past never triggers (it never
holds still); a lighting change never triggers (the mean brightness is removed);
after a trigger it will not fire again until the scene is empty again.

States: EMPTY -> SETTLING (scene differs from the empty background) -> trigger once
the scene has held still for hold_s -> OCCUPIED (locked) -> EMPTY after the scene
matches the background again for clear_s.
"""
from dataclasses import dataclass


@dataclass
class PresenceConfig:
    width: int = 32
    height: int = 24
    pixel_delta: float = 22.0     # a pixel "changed" if it moved this many gray levels
    change_fraction: float = 0.06 # share of changed pixels that means "something is there"
    still_fraction: float = 0.015 # frame-to-frame change below this = holding still
    hold_s: float = 1.2           # must hold still this long before triggering
    clear_s: float = 2.0          # background must match this long to re-arm
    adapt: float = 0.05           # background learning rate while the scene is empty
    max_settle_s: float = 12.0    # give up on a never-still scene and re-learn the background


def _normalise(frame):
    mean = sum(frame) / len(frame)
    return [v - mean for v in frame]


def _changed(a, b, delta):
    """Share of pixels differing by more than delta after removing global brightness."""
    na, nb = _normalise(a), _normalise(b)
    return sum(1 for x, y in zip(na, nb) if abs(x - y) > delta) / len(na)


class PresenceDetector:
    def __init__(self, config=None):
        self.config = config or PresenceConfig()
        self.state = 'EMPTY'
        self.background = None
        self._previous = None
        self._still_since = None
        self._clear_since = None
        self._settle_since = None

    def reset(self):
        """Forget everything (call after a capture so the scene is re-learned)."""
        self.state = 'EMPTY'
        self.background = None
        self._previous = None
        self._still_since = self._clear_since = self._settle_since = None

    def feed(self, frame, now):
        """Return 'trigger' exactly once per placed item, else None."""
        c = self.config
        if len(frame) != c.width * c.height:
            raise ValueError('frame has the wrong size')
        frame = [float(v) for v in frame]
        if self.background is None:
            self.background, self._previous = frame, frame
            return None
        vs_background = _changed(frame, self.background, c.pixel_delta)
        vs_previous = _changed(frame, self._previous, c.pixel_delta)
        self._previous = frame
        different = vs_background >= c.change_fraction

        if self.state == 'EMPTY':
            if different:
                self.state, self._settle_since, self._still_since = 'SETTLING', now, None
            else:
                a = c.adapt
                self.background = [(1 - a) * b + a * f for b, f in zip(self.background, frame)]
            return None

        if self.state == 'SETTLING':
            if not different:
                self.state = 'EMPTY'
                return None
            if vs_previous < c.still_fraction:
                self._still_since = self._still_since if self._still_since is not None else now
                if now - self._still_since >= c.hold_s:
                    self.state, self._clear_since = 'OCCUPIED', None
                    return 'trigger'
            else:
                self._still_since = None
            if now - self._settle_since > c.max_settle_s:
                # Constant motion or a permanent change (camera bumped): adopt it as the background.
                self.background, self.state = frame, 'EMPTY'
            return None

        # OCCUPIED: wait for the scene to match the empty background again.
        if different:
            self._clear_since = None
        else:
            self._clear_since = self._clear_since if self._clear_since is not None else now
            if now - self._clear_since >= c.clear_s:
                self.state = 'EMPTY'
        return None


def downsample_luma(rows, width, height, out_w=32, out_h=24):
    """Box-sample a row-major grayscale plane (list of rows or flat bytes) to out_w x out_h."""
    if isinstance(rows, (bytes, bytearray)):
        rows = [rows[y * width:(y + 1) * width] for y in range(height)]
    out = []
    for oy in range(out_h):
        y0, y1 = oy * height // out_h, max(oy * height // out_h + 1, (oy + 1) * height // out_h)
        for ox in range(out_w):
            x0, x1 = ox * width // out_w, max(ox * width // out_w + 1, (ox + 1) * width // out_w)
            total = count = 0
            for y in range(y0, y1, 2):
                row = rows[y]
                for x in range(x0, x1, 2):
                    total += row[x]; count += 1
            out.append(total / count)
    return out
