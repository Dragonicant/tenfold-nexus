# Background Design: Ghosted Type-Triangle Tessellation

## What this is and why

The game's ambient background is a repeating triangular tessellation pattern, built from the
same nested-triangle geometry as the character-select type chart (3 classes, each with 3
affinities, arranged as nested triangles). The intent: rather than borrow a generic mood (the
starting reference point was MilkyWay Idle's night-sky background, which was explicitly ruled
out as a direction to imitate), the background is built from a shape that's specifically *this
game's own* visual signature. Someone who's used the character-select screen should recognize
the same triangle language quietly repeating behind everything else.

This went through several iterations worth knowing about, because they explain why the current
approach looks the way it does:
1. First pass: one giant (900px) rotating SVG triangle diagram, centered. Looked good but was
   flagged as likely resource-heavy for a genre (PBBG) that should run cheaply, including on
   lower-end hardware and in multiple browser tabs at once.
2. Second pass: shrunk it down and repeated it via a simple square-grid CSS tile. Technically
   cheap, but visually flat -- lost the "big bulb with real detail" character that made the
   original interesting, and a square grid is a boring way to tile triangles specifically.
3. Current version (below): a genuine triangular tessellation -- not a triangle motif dropped
   into square cells, an actual edge-to-edge triangular lattice, the way triangles are meant to
   tile -- with detailed bulb motifs at every lattice vertex. Verified mathematically before
   being built (every edge in the tile comes out to exactly the same length, confirming a true
   equilateral triangulation, not something subtly distorted) and confirmed visually seamless by
   rendering the tile repeated 4x3 and inspecting the seams directly.

## The performance approach (important -- don't rebuild this as individual DOM elements)

This is implemented as **one small SVG tile, applied as a CSS `background-image` with
`background-repeat: repeat`** -- not as many individual animated DOM/SVG elements. That
distinction is the actual point, not a minor implementation detail: a tiled background-image is
rasterized once by the browser and repeated at the compositor level, which is dramatically
cheaper than instantiating dozens of separate animated nodes for the same visual density. The
current version is also **fully static, no animation at all** -- for a dense repeated texture
like this, the pattern itself carries the visual interest, and a static background is about as
cheap as rendering gets (zero per-frame cost once painted). If motion is wanted later, animate a
`transform: translate()` on the *layer containing* the background-image (compositor-friendly),
not `background-position` directly (which is not reliably compositor-accelerated and can trigger
repaint on every frame).

## The tile geometry (verified, don't eyeball a resize)

The tile is **not** a simple repeating square containing a triangle -- it's a proper triangular
lattice unit cell. The construction:

- Lattice spacing (triangle edge length): **s = 78px**
- Tile width: **W = s = 78px**
- Tile height: **H = 2 x s x (sqrt(3)/2) = s x sqrt(3) ≈ 135.1px** (two row-heights, since the
  alternating row offset repeats every 2 rows)
- Row 0 (y=0): two points, at x=0 and x=s (the same conceptual point, appearing at both edges of
  the tile so the horizontal repeat connects correctly)
- Row 1 (y = s x sqrt(3)/2 ≈ 67.5): three points, at x = -s/2, s/2, and 3s/2 (extended slightly
  beyond the tile bounds on both sides -- these extra points exist only to give the diagonal
  edges the correct endpoints at the tile seam; only the middle one, at x=s/2, is actually drawn
  as a visible bulb, since the other two fall entirely outside the tile's visible area)
- Row 2 (y = H): two points, at x=0 and x=s -- mathematically identical to row 0 shifted down by
  exactly H, confirming vertical periodicity

**If you need to resize this tile (bigger/smaller spacing), recompute H from s using
`H = s * Math.sqrt(3)`, and recompute every point position from the formulas above.** Do not
just scale the SVG's width/height independently, or the tessellation will no longer tile
seamlessly -- the width and height are linked by that fixed sqrt(3) ratio, not independent
values.

## The bulb motif

Each of the 5 in-bounds lattice points gets:
- An outer ring: `r=8.5`, `stroke="#818CF8"`, `stroke-width="1.2"`, `opacity="0.22"`
- A filled center dot: `r=3.2`, `fill="#94a3b8"`, `opacity="0.25"`
- Three short ticks radiating outward at 90°, 210°, and 330° (120° apart), from radius 10.5 to
  14.5, same stroke color, `opacity="0.2"` -- a quiet echo of "three affinities per class," not
  meant to be consciously noticed

Triangle edges connecting the lattice points: `stroke="#818CF8"`, `stroke-width="1"`,
`opacity="0.13"`.

These opacity values are tuned for sitting *behind real UI content* -- they were deliberately
turned down from an earlier, much more visible pass used only to inspect the tiling for seams.
If it reads as too faint or too strong once it's actually behind real screens, these are the
values to adjust; nothing structural needs to change.

## Files

- **`background-tessellation.svg`** -- the actual tile, as clean readable SVG source (not
  base64). This is the source of truth; regenerate the base64 data URI from this file rather
  than hand-editing an encoded blob if changes are needed.

## CSS integration

```css
.app-background {
  background-image: url("data:image/svg+xml;base64,<BASE64_OF_THE_SVG_FILE_ABOVE>");
  background-repeat: repeat;
  background-size: 78px 135.1px; /* must match the tile's own width/height exactly */
}
```

Generating the base64 string from the SVG file (Node, at build time or once and committed):

```js
const fs = require("fs");
const svg = fs.readFileSync("background-tessellation.svg", "utf8");
const base64 = Buffer.from(svg).toString("base64");
```

Pair this with a straight vertical linear gradient as the base layer behind the tessellation
(this was also an explicit fix -- an earlier radial/elliptical gradient was replaced with a
straight one on request):

```css
.app-background-gradient {
  background: linear-gradient(180deg, #1e1b4b 0%, #020617 55%);
}
```

Layer order (bottom to top): gradient, then the tessellation tile on top of it (the tile's own
background is transparent, so the gradient shows through), then real page content above both.

## What was considered and not chosen (for context, not to revisit unprompted)

Three other directions were prototyped alongside this one: motifs matching each affinity's
established color scattered and drifting ("elemental drift"), arena/tournament pillar-and-crest
imagery reusing the Wark shield silhouette, and a warm ledger/parchment treatment with ruled
lines and rune marks. The ledger one was specifically flagged as a possible *per-section*
treatment (Market, Tactics) rather than a universal background, if visual variety across screens
ends up wanted later -- worth knowing it exists as an option, not something to build unprompted.
