/**
 * WebSheet UI
 * -----------
 * Renders the grid, wires up editing/navigation, and manages workbook
 * persistence (JSON save/open, CSV export, localStorage autosave).
 *
 * Data model (in memory):
 *   sheet.cells = { "A1": { input: "=SUM(B1:B2)" }, ... }
 *     - `input` is exactly what the user typed (formula or literal).
 *   Computed values are derived on every recalc and cached in `computed`.
 *
 * Saved workbook format: see README.md ("Workbook file format").
 */
(function () {
  "use strict";

  var E = window.WebSheetEngine;
  var COLS = 100;  // A..CV
  var ROWS = 500;
  var AUTOSAVE_KEY = "websheet-autosave-v1";

  var sheet = { name: "Untitled", cells: {} };
  var computed = {};          // ref -> computed value (or {error})
  var selected = "A1";
  var editing = false;

  // ---- DOM refs -------------------------------------------------------
  var gridEl = document.getElementById("grid");
  var formulaInput = document.getElementById("formula-input");
  var cellNameEl = document.getElementById("cell-name");
  var sheetNameEl = document.getElementById("sheet-name");
  var statusEl = document.getElementById("status");
  var fileInput = document.getElementById("file-input");
  var cellEls = {};           // ref -> td element

  // ---- Recalculation --------------------------------------------------
  function recalcAll() {
    computed = {};
    var visiting = {};

    function getValue(ref) {
      if (ref in computed) return computed[ref];
      var cell = sheet.cells[ref];
      if (!cell || cell.input === "") { computed[ref] = ""; return ""; }
      if (visiting[ref]) {
        computed[ref] = { error: "#CYCLE!", message: "Circular reference at " + ref };
        return computed[ref];
      }
      visiting[ref] = true;
      var v;
      if (String(cell.input).charAt(0) === "=") {
        v = E.evaluate(cell.input, getValue);
      } else {
        v = E.parseCellValue(cell.input);
      }
      delete visiting[ref];
      computed[ref] = v;
      return v;
    }

    Object.keys(sheet.cells).forEach(function (ref) { getValue(ref); });
  }

  function displayValue(ref) {
    var v = computed[ref];
    if (v === undefined || v === null || v === "") return "";
    if (v && typeof v === "object" && v.error) return v.error;
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    if (typeof v === "number") {
      // Trim float noise but keep up to 10 significant decimals
      var s = String(Math.round(v * 1e10) / 1e10);
      return s;
    }
    return String(v);
  }

  // ---- Rendering ------------------------------------------------------
  function buildGrid() {
    var table = document.createElement("table");
    var thead = document.createElement("thead");
    var hr = document.createElement("tr");
    hr.appendChild(document.createElement("th")); // corner
    for (var c = 1; c <= COLS; c++) {
      var th = document.createElement("th");
      th.textContent = E.indexToCol(c);
      hr.appendChild(th);
    }
    thead.appendChild(hr);
    table.appendChild(thead);

    var tbody = document.createElement("tbody");
    for (var r = 1; r <= ROWS; r++) {
      var tr = document.createElement("tr");
      var rowTh = document.createElement("th");
      rowTh.textContent = r;
      tr.appendChild(rowTh);
      for (var c2 = 1; c2 <= COLS; c2++) {
        var ref = E.indexToCol(c2) + r;
        var td = document.createElement("td");
        td.dataset.ref = ref;
        td.tabIndex = -1;
        cellEls[ref] = td;
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    gridEl.appendChild(table);
  }

  function renderAll() {
    Object.keys(cellEls).forEach(function (ref) { renderCell(ref); });
  }

  function renderCell(ref) {
    var td = cellEls[ref];
    if (!td || editing && ref === selected) return;
    var text = displayValue(ref);
    td.textContent = text;
    var v = computed[ref];
    td.classList.toggle("num", typeof v === "number");
    td.classList.toggle("err", !!(v && typeof v === "object" && v.error));
  }

  function select(ref, scroll) {
    if (editing) commitEdit(true);
    var prev = cellEls[selected];
    if (prev) prev.classList.remove("selected");
    selected = ref;
    var td = cellEls[ref];
    td.classList.add("selected");
    cellNameEl.textContent = ref;
    formulaInput.value = sheet.cells[ref] ? sheet.cells[ref].input : "";
    var v = computed[ref];
    statusEl.textContent = (v && typeof v === "object" && v.error)
      ? v.error + " — " + (v.message || "")
      : "";
    if (scroll !== false) td.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  // ---- Editing --------------------------------------------------------
  function startEdit(initialText) {
    if (editing) return;
    editing = true;
    var td = cellEls[selected];
    td.classList.add("editing");
    var input = document.createElement("input");
    input.type = "text";
    input.id = "cell-editor";
    input.value = initialText !== undefined
      ? initialText
      : (sheet.cells[selected] ? sheet.cells[selected].input : "");
    td.textContent = "";
    td.appendChild(input);
    input.focus();
    if (initialText !== undefined) {
      input.setSelectionRange(input.value.length, input.value.length);
    } else {
      input.select();
    }
    input.addEventListener("input", function () { formulaInput.value = input.value; });
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); commitEdit(true); move(1, 0); }
      else if (e.key === "Tab") { e.preventDefault(); commitEdit(true); move(0, e.shiftKey ? -1 : 1); }
      else if (e.key === "Escape") { e.preventDefault(); cancelEdit(); }
      e.stopPropagation();
    });
    input.addEventListener("blur", function () { if (editing) commitEdit(true); });
  }

  function commitEdit(save) {
    if (!editing) return;
    var td = cellEls[selected];
    var input = td.querySelector("input");
    var text = input ? input.value : "";
    editing = false;
    td.classList.remove("editing");
    td.textContent = "";
    if (save) setCell(selected, text);
    else renderCell(selected);
    formulaInput.value = sheet.cells[selected] ? sheet.cells[selected].input : "";
  }

  function cancelEdit() {
    if (!editing) return;
    var td = cellEls[selected];
    editing = false;
    td.classList.remove("editing");
    renderCell(selected);
    formulaInput.value = sheet.cells[selected] ? sheet.cells[selected].input : "";
  }

  function setCell(ref, input) {
    var text = String(input);
    if (text === "") delete sheet.cells[ref];
    else sheet.cells[ref] = { input: text };
    recalcAll();
    renderAll();
    autosave();
  }

  // ---- Navigation -----------------------------------------------------
  function refToRC(ref) {
    var m = /^([A-Z]+)([0-9]+)$/.exec(ref);
    return { c: E.colToIndex(m[1]), r: parseInt(m[2], 10) };
  }
  function move(dr, dc) {
    var rc = refToRC(selected);
    var r = Math.min(ROWS, Math.max(1, rc.r + dr));
    var c = Math.min(COLS, Math.max(1, rc.c + dc));
    select(E.indexToCol(c) + r);
  }

  document.addEventListener("keydown", function (e) {
    if (editing) return;
    if (document.activeElement === formulaInput || document.activeElement === sheetNameEl) return;
    switch (e.key) {
      case "ArrowUp": e.preventDefault(); move(-1, 0); return;
      case "ArrowDown": e.preventDefault(); move(1, 0); return;
      case "ArrowLeft": e.preventDefault(); move(0, -1); return;
      case "ArrowRight": e.preventDefault(); move(0, 1); return;
      case "Enter": e.preventDefault(); startEdit(); return;
      case "F2": e.preventDefault(); startEdit(); return;
      case "Tab": e.preventDefault(); move(0, e.shiftKey ? -1 : 1); return;
      case "Delete":
      case "Backspace": e.preventDefault(); setCell(selected, ""); select(selected); return;
      case "Home": e.preventDefault(); select("A" + refToRC(selected).r); return;
    }
    // Start typing -> begin edit with that character
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      startEdit(e.key);
    }
  });

  gridEl.addEventListener("mousedown", function (e) {
    var td = e.target.closest("td");
    if (!td || !td.dataset.ref) return;
    if (editing && td.dataset.ref === selected) return; // clicking inside editor
    e.preventDefault();
    select(td.dataset.ref);
  });
  gridEl.addEventListener("dblclick", function (e) {
    var td = e.target.closest("td");
    if (!td || !td.dataset.ref) return;
    select(td.dataset.ref);
    startEdit();
  });

  // Formula bar editing
  formulaInput.addEventListener("keydown", function (e) {
    if (e.key === "Enter") {
      e.preventDefault();
      setCell(selected, formulaInput.value);
      select(selected);
      gridEl.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      formulaInput.value = sheet.cells[selected] ? sheet.cells[selected].input : "";
      formulaInput.blur();
    }
  });

  sheetNameEl.addEventListener("change", function () {
    sheet.name = sheetNameEl.value.trim() || "Untitled";
    autosave();
  });

  // ---- Persistence ----------------------------------------------------
  function serializeWorkbook() {
    var cells = {};
    Object.keys(sheet.cells).sort().forEach(function (ref) {
      var v = computed[ref];
      cells[ref] = {
        input: sheet.cells[ref].input,
        value: (v && typeof v === "object" && v.error) ? v.error : v
      };
    });
    return {
      format: "websheet-workbook",
      version: 1,
      name: sheet.name,
      savedAt: new Date().toISOString(),
      grid: { columns: COLS, rows: ROWS },
      cells: cells
    };
  }

  function loadWorkbook(data) {
    if (!data || data.format !== "websheet-workbook" || !data.cells) {
      throw new Error("Not a valid WebSheet workbook file.");
    }
    sheet = { name: data.name || "Untitled", cells: {} };
    Object.keys(data.cells).forEach(function (ref) {
      var c = data.cells[ref];
      var input = (c && typeof c === "object") ? c.input : c;
      if (input !== undefined && input !== null && String(input) !== "") {
        sheet.cells[ref.toUpperCase()] = { input: String(input) };
      }
    });
    sheetNameEl.value = sheet.name;
    recalcAll();
    renderAll();
    select("A1");
    autosave();
  }

  function download(filename, text, type) {
    var blob = new Blob([text], { type: type || "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function safeName() {
    return (sheet.name || "workbook").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "workbook";
  }

  function exportCSV() {
    var maxR = 0, maxC = 0;
    Object.keys(sheet.cells).forEach(function (ref) {
      var rc = refToRC(ref);
      if (rc.r > maxR) maxR = rc.r;
      if (rc.c > maxC) maxC = rc.c;
    });
    var lines = [];
    for (var r = 1; r <= maxR; r++) {
      var row = [];
      for (var c = 1; c <= maxC; c++) {
        var text = displayValue(E.indexToCol(c) + r);
        if (/[",\n]/.test(text)) text = '"' + text.replace(/"/g, '""') + '"';
        row.push(text);
      }
      lines.push(row.join(","));
    }
    download(safeName() + ".csv", lines.join("\n"), "text/csv");
  }

  function autosave() {
    try {
      localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(serializeWorkbook()));
    } catch (e) { /* storage full/unavailable — ignore */ }
  }

  // ---- Toolbar --------------------------------------------------------
  document.getElementById("btn-new").addEventListener("click", function () {
    if (Object.keys(sheet.cells).length &&
        !confirm("Start a new workbook? Unsaved changes will be lost.")) return;
    sheet = { name: "Untitled", cells: {} };
    sheetNameEl.value = sheet.name;
    recalcAll();
    renderAll();
    select("A1");
    autosave();
  });

  document.getElementById("btn-save").addEventListener("click", function () {
    download(safeName() + ".websheet.json", JSON.stringify(serializeWorkbook(), null, 2));
  });

  document.getElementById("btn-open").addEventListener("click", function () {
    fileInput.click();
  });
  fileInput.addEventListener("change", function () {
    var file = fileInput.files[0];
    fileInput.value = "";
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try { loadWorkbook(JSON.parse(reader.result)); }
      catch (e) { alert("Could not open file: " + e.message); }
    };
    reader.readAsText(file);
  });

  document.getElementById("btn-csv").addEventListener("click", exportCSV);

  document.getElementById("btn-help").addEventListener("click", function () {
    document.getElementById("help-panel").classList.toggle("hidden");
  });

  // ---- Init -----------------------------------------------------------
  buildGrid();
  var restored = null;
  try { restored = JSON.parse(localStorage.getItem(AUTOSAVE_KEY)); } catch (e) { }
  if (restored && restored.format === "websheet-workbook") {
    try { loadWorkbook(restored); } catch (e) { recalcAll(); renderAll(); select("A1"); }
  } else {
    sheetNameEl.value = sheet.name;
    recalcAll();
    renderAll();
    select("A1");
  }
})();
