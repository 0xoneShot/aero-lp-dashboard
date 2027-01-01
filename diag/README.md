# One isolated current preflight

Base 7a2a62a056432c668e7c77a28c2b94cc0a43dbdd. Never merge this branch.
For local checks use a disposable clean copy with Node 24, locked dependencies and no private inputs.

    git apply diag/instrument.patch
    cp diag/check-current.mjs scripts/
    node --test diag/current.test.mjs

The test injects synthetic fetch and prevents network sockets. Only it reads counters
on an extra descriptor. The production preflight keeps counts in memory. Public
Actions metadata exposes a single fixed exit category following padding, never
counts, identifiers or remote exceptions. The 100s outer limit includes all views,
source reads and staging. No result means the stage is unknown. This checks the
current restore pair, not the precise bytes from a previous failed run.

Only after separate approval of the exact activation commit, verify main still
matches the base, the new remote branch does not exist and there is no outstanding
provider stop. Render diag/once.yml.in as .github/workflows/current-once.yml in
the same single commit directly on the base. Check all workflows. A single
nonforce creation of dev-current-once-7a2a62a starts the job on push. Never
recreate, rerun, dispatch or merge. No production branch change. No environment
or privileged token. Requires the existing repository-level AERO_CONFIG and
default-branch cache restores to be accessible to that same-repository branch.
If unavailable stop without changing permissions. Remove the temporary branch
only within explicit cleanup authorization.

31/32 cache or request authentication, 33 disagreeing inventories, 34 invalid
inventory, 41 Pages transport, 42 at least one 404, 43 format, 44 authentication,
45 scope/cutoff, 46 mixed prior batch, 51 source budget, 52 source HTTP,
53 RPC response, 54 timeout, 55 chain state/read, 61 staging, 24 outer timeout,
70 unknown. 0 means all required views and a bounded current staging passed.
No publication. 404 alone never establishes that a group is new. Neither request
generation nor current inventory proves the complete list at the prior deployment.
