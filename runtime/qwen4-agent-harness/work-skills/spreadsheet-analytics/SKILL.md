---
name: spreadsheet-analytics
description: Inspects Excel workbooks, CSV/TSV datasets, summarizes columns/anomalies, and builds clean multi-sheet reports with openpyxl.
---
# Spreadsheet & Tabular Data Analytics

1. Inspect workbook structure, sheet names, and formulas first with `mcp__documents__inspect_spreadsheet` or Python `openpyxl` (`data_only=True` vs formulas).
2. Run deterministic calculations in `.venv-work` Python (`& $env:DSH_WORK_PYTHON ...`) to compute aggregations, null counts, outliers, and cross-sheet checks instead of estimating numbers in prose.
3. Write new output workbooks under the workspace without overwriting original source files; note clearly that `openpyxl` stores formulas without recalculating cached values.
4. Present key totals, sample rows, and output file paths clearly.
