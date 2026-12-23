# Plan

Base at intake: b53fae6c0cee5ab4320e5088835ac6cbf97bf084 (agent/platform-telegram-self-service). Existing #1591 is a write/promotion workstream; do not extend or block its independent review. #1554 covers incoming attachment availability.

1. Isolated transport module and tests: accept only a successful response already authorized by a future actor-bound private read port. Stream under a bounded cap; validate MIME/signature/length; serialize exact bytes as native MCP image content. No route, auth or storage changes in this slice. The 8 MiB ceiling reflects the code's communication-media cap, not confirmed MCP capacity. The existing JSON action bridge has a separate 1 MiB limit; do not relax it. A real binary adapter must have its own proven limit.
2. Trace ordered migrations, current OAuth/action permissions and private Storage access for each source. Reuse message/file rows and RLS; do not reuse a service-role storage read as actor authorization. Resolve artist, resource and source ID from trusted state and recheck current membership; no caller-supplied path/URL. Confirm #1591 client reference dependency and Gmail contract separately.
3. Add bounded read-only action and MCP tool, source discovery, default-off gate, and instructions. Keep existing text API unchanged. Coordinate shared-file claims and release operator before modifying gateway/catalogue. No new bucket or background processing.
4. Prove local/staging authorization matrix and real byte transfer, then actual connector recognition with synthetic files and observed response limits. Test each source independently; block unavailable sources. Independent review, exact CI, release operator, deployed readback and acceptance separate.

Initial transport tests validate only serialization and bounds, not authorization, full image decoding, a live CRM connector or deployed support.
