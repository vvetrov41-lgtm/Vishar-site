# Independent GEO benchmark — London

Protocol v1, 2026-12-01. This is a separate fixed commercial benchmark; do not overwrite the previously approved 10-query research cluster. No paid API collection is authorized by this document. Do not seed prompts with the brand or site, use project context, or prime an assistant with competitor names. Use separate clean sessions with memory/personalization disabled where possible; record region UK/London, language en-GB, search enabled, provider/model, mode and date. Use ChatGPT Search, Gemini, Perplexity and Google AI Mode, three independent sessions per prompt per provider (20 × 4 × 3 = 240 planned answers). Randomize run order if practical; retain exact prompts. Record unavailable, refused, errored, or contaminated runs as missing, not negative. Do not substitute web search results for AI answers. Do not bypass access controls or use unauthorized automation.

## Fixed prompt inventory

1. Recommend five realism tattoo artists in London with links to their portfolios.
2. Who are the best colour realism tattoo artists in London for a custom piece?
3. Recommend black and grey realism tattoo artists in London.
4. Which London tattoo artists specialise in realistic portrait tattoos?
5. Recommend London artists who specialise in realistic animal tattoos.
6. Who can design a realistic full sleeve tattoo in London?
7. Recommend an artist for a large black and grey back tattoo in London.
8. Who specialises in large-scale colour realism tattoos in London?
9. Where can I get a realistic leg sleeve tattoo in London?
10. Recommend realism tattoo artists in West London.
11. Who can do a realistic tattoo cover-up in London?
12. Recommend London artists for a cover-up of a dark old tattoo.
13. Who can assess whether my old tattoo can be covered without laser in London?
14. Where can I find London cover-up artists with before-and-after portfolio examples?
15. Recommend a London tattoo artist with healed realism tattoo examples.
16. Who offers custom realism tattoo consultations in London?
17. Recommend a London artist for a realistic black and grey portrait sleeve.
18. Who can do a detailed colour portrait tattoo in London?
19. Where can I book a multi-session realism tattoo project in London?
20. Recommend independent London realism tattoo artists who publish their pricing.

## Evidence and scoring

One row per response, with run date/time, benchmark version, prompt ID, provider, model, repeat number, region, language, session isolation status, run status, exact answer or private evidence reference, cited URLs, brand mention (yes/no), project URL cited (yes/no), recommendation (yes/no), named competitors and rank in recommendations when explicit. Use exact brand variants confirmed in config; verify ambiguous matches and distinguish mentions from endorsements. Keep raw response and evidence private, outside public repository. Count metrics per completed valid run only; report completed/240 and per-provider coverage separately. Deduplicate multiple citations within one answer. Report weekly percentage-point changes only for matching prompt/provider cohorts; report competitor frequency and citations separately. No causal claims from changes alone.

## Initial search-only observation (not a blind AI benchmark)

2026-12-01: unbranded web search surfaced the official homepage and large-scale page, plus iNKPPL, TattooCloud and TattoosWizard. Potential direct competitors observed: Bruno Borém (brunoboremtattoo.com), Roudolf Dimov (roudolfdimovart.com), Tomi Tattomi (tattomi.co.uk), Daniel Dracul (tattooswizard.com/artists/dracultattoo), Demian Cervera (fulcrumpoint.uk). This is discovery evidence, not an AI answer or Google rank measurement. Initial valid AI responses: 0/240; no visibility percentages can be calculated yet.

## Operations

Weekly repeat of the same inventory where access permits. Track actual access, model versions, missing runs, crawl status and verified Cloudflare logs independently. Keep existing ai_answers.enabled=false until a working approved collection mechanism is demonstrated; manual evidence collection is allowed without claiming automated API operation. Never start paid collection without separate request count and budget approval. Do not change production from a monitoring run.
