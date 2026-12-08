# CRM UI CI: retrospective fast-lane shadow, 2026-12-07

Scope: narrow UI-only pilot from the shared Roadmap. Three exact PR heads,
one per CSS change with the existing browser fixture/test; no production,
new runs, republished checks or change to protections. Compare observed
workflow outcomes, not required-check configuration or a hypothetical
new queue. The previous parallelism benchmark [#1503](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/47465386348/job/145502522280)
is a separate experiment that retained checks.

## Exact green heads and critical path

For the counterfactual retain actual Private CRM and WebKit layout jobs,
Static Validation and skill integrity. Omit only the Supabase, public-site
and Meta booking sibling jobs from comparison. Elapsed seconds are from the
first observed PR workflow creation to the last finish (workflow
`updated_at`; for retained Private CRM use job `completed_at`). The
1-second differences are within workflow completion bookkeeping, not a
claimed speed improvement. Summed removed runner-seconds are **not**
elapsed time or a billing estimate.

| PR / exact head | CRM run | WebKit run | Full elapsed | Retained elapsed | Omitted runner time |
| --- | --- | --- | ---: | ---: | ---: |
| [#1579](https://github.com/vvetrov41-lgtm/Vishar-site/pull/1579) `044143bf6d310c9691d01b6840c1f49a427b631f` | [47851143356](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/47851143356) | [47851143425](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/47851143425) | 361 s | 361 s | 341 s |
| [#1575](https://github.com/vvetrov41-lgtm/Vishar-site/pull/1575) `970b0189ad3ae20d523350dfdde498a968ad0ce0` | [47793059829](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/47793059829) | [47793059958](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/47793059958) | 331 s | 330 s | 314 s |
| [#1557](https://github.com/vvetrov41-lgtm/Vishar-site/pull/1557) `9358cb331c438e63da29370ffe1e615a5489ba95` | [47701074084](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/47701074084) | [47701074129](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/47701074129) | 264 s | 263 s | 332 s |

Private CRM or WebKit set the elapsed path on all three heads. All candidate-
omitted jobs were green. The prior failing contrast heads for [#1575](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/47791737976)
and [#1557](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/47700312921)
both still fail the retained layout lane, including their independent WebKit
runs. The omitted jobs passed on those prior heads too. This bounded sample
doesn't establish that omitted jobs could never catch a failure.

Excluded from the narrow code sample: #1543 changed global and shell CSS
with cross-screen reach; #1488 was test-only. JS/SQL, authorization, payments,
providers, shared design tokens and unknown/mixed scopes stay outside.

## Where the visible wait was

On the successful exact heads, #1575 merged 8m 04s after the last green
workflow; #1557 merged 47m 23s after it. Both already had an exact-head
Codex receipt before all CI finished. The time to merge is not attributable
to review alone. #1579 was still Draft with no GitHub review receipt at
16:10 UTC, at least 51 minutes after its green CI.

**Decision for this pilot:** do not narrow required CI for speed on this evidence.
Removing unrelated jobs would reduce runner usage in this cohort, but not
meaningfully improve elapsed time. Prioritize the P0 event-to-handoff
pilot and the measured split of the slow CRM lane. Any future change to
the required set needs separately reviewed evidence and release authorization.

## Integration checkpoint — 2026-12-08

The separate [test-only repair #1592](https://github.com/vvetrov41-lgtm/Vishar-site/pull/1592) is still open at `74800910cfcf173cbbf61d51cedeea619dc33c38`. The current integration tip `f9fbf44f09df5409a6a9aa7abc28e2abcbef44ce` and this report’s previously reviewed head both carry the identical old Instagram test blob `35b4573d19759c23c52240bc83a90686d4e3654a`; the repair changes only that file, to `63b840e29bc4736bdb09a187bbf8c8598b8b79bc`. The report changes only this document. The changed paths are disjoint. The [repair’s exact hosted check](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/48083847854/job/147538841284) passed, and its independent review recorded 71 passing synthetic connector tests. This is not CI proof for a combined commit. Keep #1592 under its own owner and approve nothing on stale CI. Recheck normal exact-head CI after the repair reaches the shared base; retain WebKit and other existing gates. No workflow logic or approval requirement needs to change for this repair.
