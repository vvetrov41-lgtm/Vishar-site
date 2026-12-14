# M05: reassignment window (offline candidate)

Follow-up to the [binding isolation finding](https://github.com/vvetrov41-lgtm/Vishar-site/pull/1489#pullrequestreview-6226503107). The live writer verifies the current binding epoch for identity and observation time; that is different from verifying the source event or the start of an operation behind a readback. A fresh result can describe older facts.

Use a conservative **since-rebind** policy for an explicitly classified reassignment. Plan a fresh source read starting at the binding's earliest whole UTC second (ceil, not floor); do not alter or silently trim an already signed snapshot. After the current envelope/fact validator, reject the whole normalized batch if its window, event, or originating readback attempt crosses the bound. This does not change the ordinary 90-day maximum or grant older history to anyone. Initial verified continuity and any earlier historical access need separate explicit authorization; this fixture does not classify them as reassignment.

Run `node --test specs/marketing-hub/m05-rebind-window/binding-window.test.mjs`. This is only an additional local guard. Before use, make the trusted binding and applicability explicit under the database registry lock, enforce per the current epoch on write and check current binding at read, then verify the remaining behavior against synthetic provider and storage receipts. No production migration, cleanup, wider pilot, data read, or spend attribution.

### Database composition proof

`registry-lock-proof.mjs` loads a hash-verified copy of the canonical M05 migration into an in-memory PostgreSQL-compatible fixture. The fixture alone adds an explicit policy to the registry and checks it after the existing account-row lock. No real schema or registry is altered. It confirms that an old row survives reassignment without appearing to the new artist, a stale writer cannot save, policy denials leave no partial rows, and two valid post-rebind facts remain two after replay. Coverage remains partial and no spend is inferred.

With PGlite 0.3.15 installed in a disposable test directory, run `PGLITE_MODULE=/absolute/path/to/node_modules/@electric-sql/pglite/dist/index.js node specs/marketing-hub/m05-rebind-window/registry-lock-proof.mjs`. No new project dependency or workflow. This uses synthetic identity and permission checks in one connection; it does not verify production access, concurrent transaction timing, or how a trusted reassignment is classified. Verify those separately before changing runtime behavior.

The database fixture also sends the same account through A → B → A. Earlier rows stay stored but neither earlier binding becomes visible when the first artist returns. Previously issued epoch/scope arguments and pre-return observations are refused; replay of the first valid new-epoch batch returns exactly one visible fact. This is sequential evidence only.
