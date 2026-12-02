# Marketing Hub tasks

- [x] M01 Verify CRM base, existing dashboard, private production table inventory and guide activation.
- [x] M02 Add scoped reporting with bounded reads, test exclusion and contact/email status display. Exercise authorised, forbidden and cross-artist cases.
- [x] M03 Add mobile navigation and filters. Verify old links and iPhone layout.
- [x] M04 Register PDF issues and wire both link channels. Verify scanner previews, repeats, version changes and public-link compatibility.
- [ ] M05 Connect cached Meta spend and creative version history. CRM-side consented attribution, booked and completed visits, and confirmed net receipts are implemented. Compare the shared date grain before calculating cost or return.
- [ ] M06 Release the seven scoped read-only MCP operations and the existing scheduler alerts for guide email failures and delays. Ads staleness alerts depend on the spend cache. Confirmed send-after-opt-out alerts require provider timing evidence.
- [ ] M07 Verify exact-head CI, staged acceptance, release lineage, deployments and production readback.

Local evidence includes TypeScript/build, navigation and permission tests, 39 guide Worker tests, an isolated Postgres fixture for scope and deduplication, and a 390 px browser check with fixture data. Exact-head CI, staging and production remain open. Three unrelated calendar/statistics failures reproduce on the verified base.
