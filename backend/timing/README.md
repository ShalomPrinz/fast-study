# timing.db

SQLite database that records how long an operation takes, used to estimate future durations.

It lives under the writable state root — `$FASTSTUDY_STATE_DIR` if set, else `.state/` at the repo root — so nothing writes into the source tree. `timing/__init__.py` (`runtime.state_path("timing.db")`) is the single owner of the location; the scripts below import `DB_PATH` from it rather than recomputing it.

`operation` is validated against an allowlist on record: the pipeline steps sourced from `pipeline/step_rules.STEP_OUTPUT`, plus `assignment_intuition` / `assignment_solution` and the downloader's `OPERATIONS` (downloader/server/src/services/timing.js). An unknown value (typo/rename) is logged and rejected rather than silently starting a dead bucket that nothing queries. Rows are per-bucket, so each valid operation has its own regression.

`summarize_materials` (a lecture summarized from its materials alone, sized by their sum) is recorded in-process by `@timed_pipeline`, so it bypasses that allowlist; `GET /timing/summarize_materials` reads it like any step.

## Schema

```sql
CREATE TABLE timing (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    operation        TEXT     NOT NULL,   -- validated against an allowlist on record
    file_size_bytes  INTEGER  NOT NULL,   -- size of the input file
    duration_seconds REAL     NOT NULL,   -- wall-clock time for the step
    recorded_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Hot-path read (get_stats) always filters on operation.
CREATE INDEX idx_timing_operation ON timing(operation);
```

## Connecting

```bash
sqlite3 .state/timing.db
```

Or with the full path if you're not in the repo root:

```bash
sqlite3 /path/to/fast_study/.state/timing.db
```

## Useful queries

```sql
-- View all entries (newest first)
SELECT * FROM timing ORDER BY recorded_at DESC;

-- Count entries per operation
SELECT operation, COUNT(*) AS runs FROM timing GROUP BY operation;

-- Average duration per operation
SELECT operation, ROUND(AVG(duration_seconds), 2) AS avg_sec FROM timing GROUP BY operation;

-- View entries for a specific operation
SELECT * FROM timing WHERE operation = 'transcribe';
```

## Removing entries

```sql
-- Delete a specific row by id
DELETE FROM timing WHERE id = 3;

-- Delete all entries for one operation
DELETE FROM timing WHERE operation = 'summarize';

-- Wipe everything
DELETE FROM timing;

-- Reset the auto-increment counter after a full wipe
DELETE FROM sqlite_sequence WHERE name = 'timing';
```

Always run `.quit` to exit the shell, or press `Ctrl-D`.

## Formatting tips inside sqlite3

```sql
-- Readable column display
.mode column
.headers on

-- Then run any query
SELECT * FROM timing ORDER BY recorded_at DESC;
```

## One-liners (no interactive shell)

```bash
# Print all rows
sqlite3 -column -header .state/timing.db "SELECT * FROM timing;"

# Delete by id
sqlite3 .state/timing.db "DELETE FROM timing WHERE id = 3;"

# Wipe all rows
sqlite3 .state/timing.db "DELETE FROM timing;"
```

## Maintenance scripts (`scripts/`)

Both scripts read `timing.db` directly — no service needs to be running.

### `plot_timing.py` — visualize the data

Generates one scatter plot per operation (`file_size` vs `duration`) with the linear-regression line that `get_stats` uses for ETA prediction. Points whose residual exceeds 2σ are marked red and labelled with their row id and signed residual — these are the records distorting the estimate.

```bash
python3 backend/timing/scripts/plot_timing.py
```

Outputs:

- `backend/timing/plots/_all.png` — combined grid, one subplot per operation
- `backend/timing/plots/<operation>.png` — one PNG per operation

### `clean_outliers.py` — remove distorting rows

Per operation, fits the same line as `get_stats` and deletes rows whose residual exceeds `K * σ` (default `K = 2`).

```bash
# dry run — prints what would be deleted, changes nothing
python3 backend/timing/scripts/clean_outliers.py

# actually delete
python3 backend/timing/scripts/clean_outliers.py --apply

# tune the threshold (lower = more aggressive)
python3 backend/timing/scripts/clean_outliers.py --apply --k 2.5

# limit to specific operations (repeatable)
python3 backend/timing/scripts/clean_outliers.py --apply --op summarize --op pdf
```

Typical workflow: run `plot_timing.py` to eyeball outliers → run `clean_outliers.py` (dry-run) to see what it would drop → re-run with `--apply` → re-plot to confirm tighter σ.
