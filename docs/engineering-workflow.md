# Engineering workflow v1.0.0

Use the project's own commands, data boundaries and approval rules. This guide grants no permission to merge, publish, deploy, increase privileges, access APIs or transfer data.

## Choose the work

- For a question, inspect and report. For a small, reversible edit, review the diff and run the relevant local checks.
- For behavior changes, state the user action, expected observation and a failure case before editing. Trace the affected path and choose the smallest coherent change.
- For sensitive data, access, persistent state or release changes, also identify the protected invariant, authorization boundary and recovery path. Verify denial and failure behavior using synthetic inputs. Escalate risk based on impact, even for a one-line diff.

## Establish evidence

1. For defects, reproduce on the affected entry point before fixing. Reduce to a failing case. Test competing causes with an observation that distinguishes them. If blocked, isolate a synthetic trigger and label any remaining hypothesis. Revisit shared assumptions after repeated failures.
2. Encode the invariant in the existing suite where practical. Fix inputs, clock and randomness as needed. Derive expectations independently of the implementation. Demonstrate that a known-bad input or change fails the check.
3. Repeat the original action through the actual interface, including the failure case. Compare visible output and resulting state with expectations. Report simulated, skipped and inconclusive checks separately.
4. Review the final diff against the original criteria. For consequential changes, have an available authorized reviewer independently try to break the fixed revision without relying on the author's conclusion. Otherwise perform a separate self-review and label it. Run a concrete counterexample, record the outcome and recheck after changes. Respect mandatory local review gates.

## Work within bounds

- For optimization, choose a metric, target, guardrail and repeatable workload. Record a baseline, vary one factor and repeat under comparable conditions. Keep gains beyond run-to-run noise only if guardrails hold.
- Before unattended work, bound scope, time or attempts, and allowed side effects. Stop at the limit, lost authorization, repeated lack of progress or unsafe uncertainty. Leave a recoverable checkpoint. Check uncertain writes before retrying.
- Give each concurrent writer a separate branch and worktree. Agree on file ownership and one integrator. Preserve unrelated work and revalidate the combined revision.
- Hand off the revision, goal, key decision and evidence, reproducible checks, unresolved risks and next safe step. Use synthetic examples and redacted summaries. Omit secrets, personal data and raw logs.

Adaptation note: keep project instructions separate. Compare version and SHA-256 before updating local copies. Review changes and bump this version when revising the shared text.

Inspiration: [pstack guide](https://github.com/cursor/plugins/tree/main/pstack/docs/guide). Independently written, with no plugin dependency.
