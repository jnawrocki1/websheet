# WebSheet

A lightweight, dependency-free web spreadsheet — a "basic Excel" that runs entirely in the browser. Plain HTML/CSS/JavaScript, no build step, no server-side code.

## Quick start

**Locally:** open `index.html` in any browser. That's it.

**On Replit (from GitHub):**
1. Push this folder to a GitHub repository.
2. In Replit, click **Create Repl → Import from GitHub** and paste the repo URL.
3. Replit reads the included `.replit` config and serves the app with a static file server. Click **Run**.

**Tests:** `npm test` (or `node test/engine.test.js`) — 54 unit tests for the formula engine. Requires Node.js, browser app does not.

## Features

- 100 columns (A–CV) × 500 rows grid with Excel-style navigation (arrows, Tab, Enter, F2, Delete, type-to-replace)
- Formula bar with live editing
- ~30 functions: SUM, AVERAGE, MIN, MAX, COUNT, COUNTA, PRODUCT, ABS, SQRT, POWER, MOD, ROUND, ROUNDUP, ROUNDDOWN, INT, IF, AND, OR, NOT, CONCAT, CONCATENATE, LEN, UPPER, LOWER, TRIM, LEFT, RIGHT, MID, TODAY, NOW
- Operators: `+ - * / ^ %`, comparisons `= <> < <= > >=`, text join `&`
- Cell references (`A1`, `$A$1`) and ranges (`A1:B10`)
- Excel-style errors: `#DIV/0!`, `#VALUE!`, `#NAME?`, `#REF!`, `#CYCLE!` (circular references are detected, not fatal)
- Save/Open workbooks as JSON, export computed values as CSV, autosave to the browser's localStorage

## Repository layout

| File | Purpose |
|---|---|
| `index.html` | Page shell: toolbar, formula bar, grid container, help panel |
| `engine.js` | **Formula engine.** Pure, UI-free. Tokenizer + recursive-descent parser/evaluator + function library. Runs in browser and Node. |
| `app.js` | UI layer: grid rendering, selection/editing/keyboard handling, recalculation driver, save/open/CSV/autosave |
| `styles.css` | All styling |
| `test/engine.test.js` | Engine unit tests (`node test/engine.test.js`) |
| `sample.websheet.json` | Example workbook demonstrating the file format |

## Workbook file format (machine-readable)

Workbooks are saved as JSON designed to be understood by both humans and AI systems without executing anything: every cell stores **both** the original input (`input` — the formula or literal exactly as typed) **and** the last computed result (`value`). A reader can understand *what the sheet does* from `input` and *what it currently says* from `value`.

```json
{
  "format": "websheet-workbook",
  "version": 1,
  "name": "Q3 Budget",
  "savedAt": "2026-08-13T17:00:00.000Z",
  "grid": { "columns": 100, "rows": 500 },
  "cells": {
    "A1": { "input": "Hours",        "value": "Hours" },
    "A2": { "input": "120",          "value": 120 },
    "A3": { "input": "80",           "value": 80 },
    "A4": { "input": "=SUM(A2:A3)",  "value": 200 }
  }
}
```

Rules:

- `format` is always `"websheet-workbook"`; `version` is currently `1`.
- `cells` contains only non-empty cells, keyed by A1-style reference.
- `input` starting with `=` is a formula; anything else is a literal (numbers and TRUE/FALSE are auto-typed on load).
- `value` is a number, string, boolean, or an error string like `"#DIV/0!"`. It is a convenience snapshot — on load, formulas are re-evaluated from `input`, so `value` never has to be trusted.

## Architecture notes (for humans and AI agents)

- **Evaluation model:** `app.js#recalcAll()` recomputes the whole sheet on every edit using lazy recursive evaluation with memoization; a `visiting` set detects circular references and yields `#CYCLE!` instead of hanging. At this grid size, full recalc is instant — no dependency graph is maintained.
- **Engine API** (`engine.js`, exported as `WebSheetEngine` in the browser, `module.exports` in Node):
  - `evaluate(formula, getCellValue)` → value or `{ error, message }`
  - `parseCellValue(raw)` → typed literal for non-formula input
  - `extractRefs(formula)` → all cell refs a formula reads (ranges expanded)
  - `colToIndex("AA")` / `indexToCol(27)` — column letter helpers
- **Adding a function:** add one entry to the `FUNCTIONS` object in `engine.js` (args arrive evaluated; ranges arrive as `{ __range: [refs] }` — use the `flatten`/`numericValues` helpers), then add a test in `test/engine.test.js` and a mention in the help panel in `index.html`.
- Aggregate functions ignore blanks and text in ranges (Excel behavior); text comparison is case-insensitive (Excel behavior); `MOD` uses Excel's sign convention.
- No external dependencies, no network calls, no build tooling. `localStorage` is the only browser API beyond the DOM.

## License

MIT — use it however you like.
