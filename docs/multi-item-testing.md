# Multi-item detection (`/multi`): how it works and how it was tested

## Pipeline

1. **Locate** — `POST /api/multi/locate` makes one Liquid `d1.2` call with two `boxes`
   questions (any disposable object / packaging, including large or partly covered).
   Results are merged, ranked, de-duplicated and capped at 5 items (`worker/src/multi.mjs`).
2. **Crop** — the browser cuts each box out with padding (more padding when the model is
   unsure), blanks smaller items lying on a larger one, and letterboxes any side under 320 px.
3. **Sort** — `POST /api/multi/classify` runs each crop through the normal Jev exact
   catalog decision in parallel. Each crop counts as one analysis for the rate limits.
4. **Show** — numbered boxes, one card per item, a summary by bin, and notes when items
   were left out or overlap. Two overlapping boxes that sort to the same item are shown once.

A Jev-only version was built first (count question plus "Nth from the left" boxes). On
realistic photos its boxes were mostly misplaced, so locating moved to Liquid `d1.2`
(~USD 0.00004 and ~0.4 s per call); cataloging stays on Jev. `LIQUID_API_KEY` must be a
Worker secret; without it `/api/multi/locate` returns 503 `multi_unavailable`.

## Test set (not committed; Wikimedia Commons, run live end to end)

Expected counts were written down before running. Photos: plastic fork (CC BY-SA 4.0),
bowl/bottles on the ground (CC BY-SA 4.0), lunch box (CC BY-SA 4.0), airline meal trays
(CC BY-SA 4.0), recycling in a sink (CC0), beach litter (CC BY-SA 4.0), bags of bottles
(CC BY-SA 2.0), wall of cans (CC BY-SA 4.0), compostable cutlery (CC BY 4.0), aluminium
foil (CC BY-SA 4.0), styrofoam containers and plate (CC BY-SA 3.0/4.0), plus the sample
photos in `worker/public/benny-media`. Overlap scenes (fork on a foam tray / plate) were
built by blending a real fork photo onto real foam photos.

| Scene | Expected | Result |
|---|---|---|
| single fork / foil / hand holding a bottle | 1 | 1 |
| empty wall | 0 | 0 ("no items found") |
| cutlery set, lunch box, can + clamshell + peel | 3 | 3 |
| fork on a foam container / on a foam plate | 2 | 2 |
| bowl + two bottles outdoors | 3 | 3–4 (a bottle is occasionally boxed twice) |
| airline tray, tray with bottles | 4+ | 3–5 shown, rest reported as "N detected" |
| sink of cans, wall of cans, beach litter | many | best 5 shown, with a crowding note |

Total time per photo (locate + sort) was about 1–1.6 s.

## Edge cases found and handled

- Jev positional boxes ("2nd from the left") were unreliable → Liquid `boxes`.
- One phrasing misses big items on trays → two phrasings, merged.
- A small item inside a big box was being discarded as a fragment → only similar-size
  nested boxes are removed.
- A fork on a plate dominated the plate's crop → nested items are blanked in the larger crop.
- Panoramas and very narrow crops fell under the 280 px minimum → letterboxed.
- Same item boxed twice → de-duplicated on the server, and merged after sorting when sizes match.
- Tiny images, non-images and GIFs → clear messages; EXIF-rotated photos display upright.
- More than 5 items → best 5 shown and the total reported.

## Known limits

- Piles of touching items (a sink of cans) get rough boxes; the page says so.
- Detection can miss items in a busy scene, and the same object may occasionally be boxed
  twice and sorted under two names.
- A crop dominated by food or a different object can be misclassified (a bowl of scraps
  with a cigarette butt sorted as a cigarette butt at 22% confidence).
- `d1.2` boxes are an early model feature; there is no calibration of accuracy.
