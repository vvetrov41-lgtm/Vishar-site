# Tattoo calculator model and release

On 2026-11-25 Vladimir Vishar confirmed that he personally created the TattooBodyMap model and authorised its use in his own website. The GLB and region manifest are pinned to the reviewed asset hashes in scripts/prepare-calculator-3d.mjs. No separate third-party model licence is asserted. Three.js remains distributed with its own licence.

The public and preview builds now share the same catalogue and 3D assets. Unconfirmed numerical area bands are explicitly indicative, not a quote. Colour's provisional planning allowance for smaller zones is 25%, rounded to whole hours, pending real session data. Existing approved ranges and hourly rate remain separate. Production deployment is not part of this preview change.

## TattooBodyMap v4 integration (2026-12-13)

Source: TattooBodyMap PR #72, approved revision 5825a66, production merge 87d25be.
The three publicly distributed v4 files were copied byte-for-byte from that
revision and verified against SHA-256 digests. The original v2 files were copied
from the calculator's live deployment and checked against its prior Git blob
pins before recording SHA-256. The six local build inputs are committed under
scripts/calculator-models/, outside the public output allowlist. No new external
service, live model fetch or Pages preview retention is required to build.
The existing licence statement applies to these owner-created model files.

The generated calculator3d root retains v2 for cached old entry scripts. New
entry scripts load a same-origin, non-cacheable revision.json pointer, validate
its path, and request the viewer and v4 files from a single directory named
from the combined SHA-256 model pins and viewer bundle digest. The pointer is
never an arbitrary URL. A missing or malformed pointer uses the existing 2D
fallback. Future releases should retain any prior revision directories needed
for long-lived in-flight clients or explicitly accept the 2D fallback.
Both calculator entry pages update the entry script cache version. The
renderer implementation is identical to main. No pricing or booking logic changed.

The old and new manifests retain all 100 surface IDs and 43 group IDs,
including base/side/facet/group identity. World bounding boxes of both GLBs
match exactly at each LOD. Centres, normals, radii and mesh tessellation do
change, as expected after the approved anatomical refinement.

Local verification:
- Six pinned asset hashes and generated legacy/current files matched.
- The original 31 pricing combinations, booking and FAQ checks passed.
- Existing full calculator Chromium mobile/accessibility/intake test passed
  with all 40 placements, synthetic fixtures, and a contract mock.
- A separate actual browser comparison ran 101 cases per model and LOD,
  including both sides, back placements, half-arm/leg variants, panel directions
  and small-piece presets: 202/202 paired prices and highlighted group sets
  match, 404 runs with nonempty masks and no page errors. Counts of highlighted
  vertices differ because segmentation and vertex density changed; this is not
  proof that the physical shape or area of every highlighted mask is identical.
- Legacy renderer source is unchanged from main; the rebuilt viewer bundle
  is not byte-identical to the previously served bundle, so do not claim a
  binary match. Legacy model files are byte-identical.
- Exact-head preview, CI, independent review, physical iPhone acceptance and
  separate production authorization remain required before release.
