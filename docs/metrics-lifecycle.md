# Metrics lifecycle eligibility

Savings and failure-result caches reject timed-out, cancelled, truncated,
signalled, spawn-failed, or cleanup-incomplete executions, including nested
execution metadata. These executions cannot seed cache-time baselines. A
completed nonzero exit remains valid failure evidence and can be cached.
Legacy records without lifecycle metadata retain their existing semantics.

Metrics savings diagnostics preserve signed raw-minus-attributed-output deltas:
negative values mean the wrapper emitted more output. Dashboard verified savings
remain nonnegative. Read, search, exec, and other non-verification operations do
not acquire synthetic raw baselines; their output still counts as observed cost.
`tokenAccounting.unsupportedBaselineOperationTypes` explicitly lists observed
operation types outside verification baseline support. Missing baselines remain
null/unavailable, not verified zero savings.
Compact reports omit the optional unsupported-type list first when approaching
the output budget, before reducing history or run detail. Existing run identity,
status, and the latest dashboard task are retained under budget pressure.

The lifecycle gate prevents new incomplete evidence from entering the ledger;
it does not reconstruct or retroactively repair already accumulated historical
ledger totals.
