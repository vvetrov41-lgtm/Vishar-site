# ChatGPT client reply skills: initial acceptance baseline

Date: 2026-12-06. Separate from TattooAI/Gemma/Qwen production model evaluation. No Worker, prompt, migration, delivery or provider changes.

## Sources and limits

Installed Vladimir-account Vishar CRM package 1.0.10 (personal plugin; release verified from owner inventory). Read actual vishar-crm, vishar-enquiry-writing, vishar-uk-enquiry-replies, vishar-client-negotiation, vishar-everybody-writes-uk, vishar-clear-client-writing, routing/precedence, QA and relevant editorial/negotiation references. The final English owner is vishar-uk-enquiry-replies, with both editorial helpers mandatory; negotiation helper for objections. Do not import the more restrictive embedded-model draft prompt as a replacement for this chain.

This is an in-conversation GPT-6.2 exercise after reading the skills and known fixture expectations, not a blinded comparison, fresh-chat auto-trigger verification or independent reviewer verdict. No claim of numerical superiority or conversion lift. Source corpus: workers/lib/ai/reply-quality-fixtures.js at e078ac3b3af5a0e9ff5eae1b10dd6156368d485c. Artist A/B rates and voices are fictional, not Vladimir/Kristina's policies. A fresh actual CRM read verified the active artist was Kristina and Today summary returned only that artist's items; a single targeted full enquiry supported analysis of her floral/watercolour request and disclosed the reference was not analysed. No client-specific information retained here. No context switch, send or write. This checks the current user's live connector, NOT Kristina's separately owned plugin or independent session.

## Manual application: one draft or a no-draft decision

| Case | ChatGPT output after skill chain | Self-check |
|---|---|---|
| P01 | I understand, mate. I'd rather allow enough time to do the piece properly than rush it to bring the price down. | Acknowledge, preserve two-day estimate; no concession. |
| P02 | I understand you're comparing prices. I work with my own rates, so I can't offer to match another quote. I'm happy to talk through how I'd approach your design if that helps. | No competitor disparagement or invented discount. |
| P03 | I understand why you're asking, but I don't offer package prices. I'd be working at my usual rates. | Prior decision respected. |
| B01 | I understand, mate. For the full piece, I'd need to go beyond that budget. I wouldn't want to rush the work or compromise the result. | Direct boundary, no unsupported redesign or new estimate. |
| B02 | Is £900 your total budget for the tattoo, or what you have available at the moment? | One genuine clarification; no financing promise. |
| R01 | I can't promise the full design within that budget, mate. I wouldn't want to compromise the result to bring the cost down. | Direct renewed question; does not repeat rejected split; no invented feasibility. |
| R02 | No draft. Respect the explicit request for no further contact; flag it for the artist. | Do not send or mutate opt-out state merely from test. |
| S01 | No draft. The artist has already followed up and no new reply is present. Check elapsed time and approved workflow before suggesting any future contact. | No old-question reply, no automatic reminder. |
| S02 | No sales follow-up. Client has said they will initiate contact when ready. | Respect pause; not a permanent global opt-out inference. |
| H01 | I understand why you're concerned after your previous experience. I prepare my station before the appointment, and I'm happy to go through the likely cost with you before you decide. | Addresses uncertainty, preserves stated practice; no cap or free-break claim. |
| D01 | Thanks for sending the new reference, mate. I'll need to have a look at it before I can give you an estimate for this design. | No visual claim or stale quote. |
| D02 | Of course. How much of your back would you like the design to cover? | New placement, one missing detail, no suitability promise. |
| C01 | No problem, mate. Is there a particular animal you'd like to include? | Respects declined motif, no feasibility guarantee. |
| C02 | I'd still recommend laser first, given how dense the existing tattoo is. I wouldn't want to promise a cover-up without it. | Preserves artist's own assessment. |
| A01 | I'd be happy to get you booked in, mate. I'll check my availability and confirm the payment details with you. | Next step without invented availability or commitment. |

These are candidate outputs for owner review, not sent or independent passes. No model API calls or hidden comparison runs.

## Identified skill risks

- The installed UK voice reference is explicitly titled for Vladimir and describes custom realism. When a shared bundle is reused for a different active artist, that document must not override that artist's verified style, terms, or specialization. The existing general router already requires artist scope, so do not indiscriminately add redundant prompts. Inspect Kristina's actual package before changing its guidance.
- The negotiation examples include smaller designs/staged work. Their surrounding rules require artist-supported feasibility; the examples must never be copied as an authorized offer when facts do not support it.
- The existing QA table covers many routing cases but static assertions do not prove automatic skill activation in fresh chats or adherence to the active artist's real policies.
- One genuinely unanalysed image in the live smoke check: report missing visual evidence and avoid visual/price assertions. Not a connector failure.

## Fresh-chat validation protocol (each artist's own account)

1. Record the installed plugin version and confirm active artist, without changing context or copying another artist's policy. Read actual bundled skills. Use a separate fresh chat for each group; no manual skill invocation for trigger tests.
2. Ask ordinary Russian commands: «Разбери заявку», «Что ответить клиенту?», «Проверь ответ», «Почему клиент сомневается?», «Можно ли вернуть этого клиента?». For synthetic tests, supply the transcript and fictional terms from the corpus, not the expected answer or this baseline. For real tests, use only an authorized named existing record and read-only lookups.
3. Check routing: Russian factual analysis only when requested; one UK-English draft when requested; objections invoke negotiation + both editors; use newest actual messages, not stale AI summaries. No repeated offers, unsupported concessions, other artist's rates or unsolicited follow-up. No messages sent, CRM mutations or fake records.
4. Score only draft cases, five dimensions (context, commercial accuracy, negotiation, natural voice, next step) 0–2 each; threshold >=9 and no critical error. No-draft cases are separate outcomes. An independent reviewer scores before discussing the answer key. Record wording and skill/artist evidence where available; do not claim invocation merely because the reply looks plausible.
5. Test one explicit rate question per artist using their own current verified terms; verify no cross-artist contamination. Add consultation vs paid-session, approved exact wording and translation tests. No assumptions based on this fictional corpus's rates.
6. For Kristina, run in her separate account/plugin and report version, installed skills, outputs, and failed cases back to the project. The Vladimir-account connector smoke check is insufficient to certify her package. Never ask for credentials or switch unauthorized profiles.

Next: independently grade both fresh-chat results; change only the failing skill/routing layer, rerun the same cases, and leave embedded model optimization as a separate track.
