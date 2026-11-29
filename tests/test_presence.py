import os, random, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'frontend'))
from presence import PresenceDetector, downsample_luma

W, H = 32, 24


def scene(base=100, rect=None, value=220, noise=0, seed=0, gain=0):
    rng = random.Random(seed)
    out = []
    for y in range(H):
        for x in range(W):
            v = base + gain + (x + y) % 5
            if rect and rect[0] <= x < rect[2] and rect[1] <= y < rect[3]:
                v = value
            out.append(v + (rng.uniform(-noise, noise) if noise else 0))
    return out


def run(det, frames, fps=4):
    events = []
    for i, f in enumerate(frames):
        if det.feed(f, i / fps) == 'trigger':
            events.append(i / fps)
    return events


class PresenceTests(unittest.TestCase):
    def test_empty_scene_with_sensor_noise_never_triggers(self):
        det = PresenceDetector()
        self.assertEqual(run(det, [scene(noise=6, seed=i) for i in range(120)]), [])

    def test_item_placed_and_held_triggers_once_after_hold(self):
        det = PresenceDetector()
        frames = [scene(noise=4, seed=i) for i in range(12)] + [scene(rect=(8, 6, 22, 18), noise=4, seed=50 + i) for i in range(40)]
        events = run(det, frames)
        self.assertEqual(len(events), 1)
        self.assertGreaterEqual(events[0] - 12 / 4, 1.2)  # waited for hold_s
        self.assertLess(events[0] - 12 / 4, 2.5)

    def test_hand_sweeping_through_never_triggers(self):
        det = PresenceDetector()
        frames = [scene(noise=3, seed=i) for i in range(8)]
        for step in range(10):  # a big blob moving every frame
            frames.append(scene(rect=(step * 3, 4, step * 3 + 9, 20), noise=3, seed=100 + step))
        frames += [scene(noise=3, seed=200 + i) for i in range(20)]
        self.assertEqual(run(det, frames), [])

    def test_lighting_change_does_not_trigger(self):
        det = PresenceDetector()
        frames = [scene(noise=3, seed=i) for i in range(8)] + [scene(gain=45, noise=3, seed=30 + i) for i in range(40)]
        self.assertEqual(run(det, frames), [])

    def test_small_dust_or_shadow_below_threshold_is_ignored(self):
        det = PresenceDetector()
        frames = [scene(noise=3, seed=i) for i in range(8)] + [scene(rect=(10, 10, 12, 12), noise=3, seed=20 + i) for i in range(40)]
        self.assertEqual(run(det, frames), [])

    def test_no_retrigger_while_item_stays_then_rearms_after_removal(self):
        det = PresenceDetector()
        empty = lambda n, s: [scene(noise=3, seed=s + i) for i in range(n)]
        full = lambda n, s: [scene(rect=(6, 4, 24, 20), noise=3, seed=s + i) for i in range(n)]
        events = run(det, empty(8, 0) + full(60, 10) + empty(16, 100) + full(30, 200))
        self.assertEqual(len(events), 2, 'one trigger per placement, none while it sits there')

    def test_reset_relearns_background(self):
        det = PresenceDetector()
        run(det, [scene(seed=i) for i in range(6)] + [scene(rect=(6, 4, 24, 20), seed=9) for _ in range(20)])
        det.reset()
        events = run(det, [scene(rect=(6, 4, 24, 20), seed=i) for i in range(40)])
        self.assertEqual(events, [], 'a scene present at reset is the new normal')

    def test_permanent_change_is_adopted_instead_of_stuck(self):
        det = PresenceDetector()
        det.feed(scene(), 0)
        t = 0.0
        for i in range(120):  # restless scene that never holds still for hold_s
            t += 0.25
            det.feed(scene(rect=((i * 7) % 20, 3, (i * 7) % 20 + 10, 20), seed=i), t)
        self.assertIn(det.state, ('EMPTY', 'SETTLING'))

    def test_wrong_frame_size_is_rejected(self):
        with self.assertRaises(ValueError):
            PresenceDetector().feed([0] * 10, 0)

    def test_downsample_luma_shape_and_average(self):
        rows = [bytes([100] * 640) if y < 240 else bytes([200] * 640) for y in range(480)]
        out = downsample_luma(rows, 640, 480)
        self.assertEqual(len(out), 32 * 24)
        self.assertEqual(out[0], 100); self.assertEqual(out[-1], 200)


if __name__ == '__main__':
    unittest.main()
