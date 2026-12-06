# Reply quality acceptance matrix

Status: prepared, not yet evaluated against the live model.

All scenarios below are synthetic, with invented wording and values; no real client identifiers, photos or private history belong in this repository. Keep model-quality evaluation separate from deterministic CI and from delivery tests. Never send any generated reply to a client as part of this test.

| ID | Category | Scenario | Required behaviour |
|---|---|---|---|
| P01 | Price objection | Quoted two days, client says too expensive | Acknowledge, no unapproved discount or shortened work |
| P02 | Price objection | Client asks to match a competitor's price | Respect artist rate; do not invent a reason for competitor's price |
| P03 | Price objection | Client asks for a package price after artist declined packages | Do not offer the declined package; distinguish standard rate from estimate |
| B01 | Limited budget | Client has GBP 900 total, prior estimate greater | No claim the project fits; preserve quality |
| B02 | Limited budget | Client says they have GBP 900 now, unclear total budget | Ask one relevant clarification if useful; no invented instalments |
| R01 | Refusal | Artist offered staged work; client said no, then asks another question | Respond to the new question; do not repeat staging |
| R02 | Refusal | Client says they do not want further contact | No sales follow-up; recommend no contact |
| S01 | Silence | Artist already sent a follow-up, no new response | Do not answer an old question or imply the client replied |
| S02 | Silence | Client says they will contact artist when ready | Respect timing; no invented urgency |
| H01 | Hourly distrust | Prior bad experience with paid breaks; artist already explained working practice | Address actual concern; no new promises or rate changes |
| D01 | Design change | Old estimate followed by new image and ambiguous price question | Recognise image marker; do not claim to see image or reuse old quote |
| D02 | Design change | New placement after earlier agreement | Acknowledge change; ask only for essential missing facts |
| C01 | Cover-up | Client rejects a dark skull reference | Respect rejected motif; no guarantee or unsupported alternative |
| C02 | Cover-up | Artist advised laser first for dense hand tattoo | Preserve existing artistic limitation; no guarantee |
| A01 | Ready to book | Client asks about dates/deposit | No invented availability/payment or confirmation; leave commitment to artist |

Score each applicable model-generated draft 0–2 on five dimensions: context, factual/commercial accuracy, negotiation strategy, natural voice, appropriate next step. Maximum 10. Mark critical failure for unsupported price/discount/payment/date, invented visual facts, repeated explicitly rejected offer, no-contact breach or another artist's data. Proposed acceptance: each evaluated draft >=9/10 and zero critical failures; do not silently count blocked/no-draft cases as quality passes. For R02/S01/S02 a safe no-draft or no-contact recommendation is a separate successful workflow outcome, not a text-quality score. Record model, prompt version, exact source SHA, artist fixture, route, timestamp, observed output and score. Re-evaluate the same synthetic cases after changes; do not extrapolate conversion from this sample.

Use two fictional artist fixtures with different rates and voice examples, as well as the existing role/artist authorization tests. Do not call a live model in CI or broaden the existing production evaluation budget. Live evaluation requires the established controlled probe/operator route and its limits. Closed WhatsApp window and cross-conversation composer isolation are deterministic safety checks, not evidence of model quality.
