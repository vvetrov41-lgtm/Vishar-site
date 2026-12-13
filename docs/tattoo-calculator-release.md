# Tattoo calculator model and release

On 2026-11-25 Vladimir Vishar confirmed that he personally created the TattooBodyMap model and authorised its use in his own website. The GLB and region manifest are pinned to the reviewed asset hashes in scripts/prepare-calculator-3d.mjs. No separate third-party model licence is asserted. Three.js remains distributed with its own licence.

The public and preview builds now share the same catalogue and 3D assets. Unconfirmed numerical area bands are explicitly indicative, not a quote. Colour's provisional planning allowance for smaller zones is 25%, rounded to whole hours, pending real session data. Existing approved ranges and hourly rate remain separate. Production deployment is not part of this preview change.

## TattooBodyMap v4 integration (2026-12-13)

Source: TattooBodyMap PR #72, approved revision 5825a66, production merge 87d25be.
All three model assets are pinned to reviewed Git blob hashes. The build first
uses the exact historical Pages preview (93a76bdc), and falls back to the live
origin only if the bytes match the same hash. A newer upstream model must not
silently replace the calculator model. If both sources become unavailable or
differ, the build fails closed; the preview deployment must therefore be retained
until a durable versioned upstream asset distribution is available.

The old and new manifests have identical 100 surface identifiers, 43 group
identifiers, and base/side/facet/group identities. The calculator-specific
renderer, material, camera, spatial coverage masks, half-limb and sleeve rules,
small patches, multi-area logic, tariff catalogue, and booking transfer remain
independent. Versioned asset requests reduce stale cached viewer/model mixtures;
both calculator entry pages update their script reference.

Local candidate checks: the asset preparation script fetched and verified all
three v4 files; 31 pricing project combinations and booking/FAQ cases passed;
the existing Chromium calculator mobile/accessibility/intake scenario passed
with all 40 selectable placements highlighted and priced, using synthetic intake
fixtures and a contract mock. Physical iPhone and exact-head preview/CI review
remain required before release.
