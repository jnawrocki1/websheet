/**
 * WebSheet Formula Engine
 * -----------------------
 * A dependency-free spreadsheet formula engine.
 *
 * Works in the browser (attaches to window.WebSheetEngine) and in Node
 * (module.exports) so it can be unit-tested with `node test/engine.test.js`.
 *
 * Public API:
 *   evaluate(formulaString, getCellValue)
 *     - formulaString: e.g. "=SUM(A1:A5) * 2"
 *     - getCellValue(ref): callback returning the *computed* value of a cell
 *       (string like "A1"). Used to resolve references.
 *     - returns: number | string | boolean | { error: "#DIV/0!" } style object
 *
 *   parseCellValue(raw): converts raw user input ("42", "hello", "TRUE")
 *     into a typed literal value (non-formula cells).
 *
 * Supported:
 *   Operators: + - * / ^ % (unary minus), comparisons = <> < <= > >=, & (concat)
 *   References: A1, $A$1 (absolute markers accepted, treated same), ranges A1:B10
 *   Functions (case-insensitive):
 *     Math:   SUM, AVERAGE, MIN, MAX, COUNT, COUNTA, ABS, SQRT, POWER, MOD,
 *             ROUND, ROUNDUP, ROUNDDOWN, INT, PRODUCT
 *     Logic:  IF, AND, OR, NOT
 *     Text:   CONCAT, CONCATENATE, LEN, UPPER, LOWER, TRIM, LEFT, RIGHT, MID
 *     Date:   TODAY, NOW
 *   Errors: #DIV/0!, #VALUE!, #NAME?, #REF!, #CYCLE!
 */
(function (global) {
  "use strict";

  // ---------------------------------------------------------------------
  // Tokenizer
  // ---------------------------------------------------------------------
  var TOKEN_RE = /\s*(<=|>=|<>|[+\-*/^%&(),=<>]|\$?[A-Za-z]+\$?[0-9]+(?::\$?[A-Za-z]+\$?[0-9]+)?|[A-Za-z_][A-Za-z0-9_.]*|[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?|"(?:[^"]|"")*")/g;

  function tokenize(src) {
    var tokens = [];
    var lastIndex = 0;
    TOKEN_RE.lastIndex = 0;
    var m;
    while ((m = TOKEN_RE.exec(src)) !== null) {
      if (m.index !== lastIndex && src.slice(lastIndex, m.index).trim() !== "") {
        throw new FormulaError("#VALUE!", "Unexpected character in formula");
      }
      tokens.push(m[1]);
      lastIndex = TOKEN_RE.lastIndex;
    }
    if (src.slice(lastIndex).trim() !== "") {
      throw new FormulaError("#VALUE!", "Unexpected character at end of formula");
    }
    return tokens;
  }

  // ---------------------------------------------------------------------
  // Errors
  // ---------------------------------------------------------------------
  function FormulaError(code, message) {
    this.code = code;       // e.g. "#DIV/0!"
    this.message = message || code;
  }
  FormulaError.prototype = Object.create(Error.prototype);

  // ---------------------------------------------------------------------
  // Parser (recursive descent) -> evaluates directly
  // Grammar (highest precedence last):
  //   comparison := concat ( (=|<>|<|<=|>|>=) concat )*
  //   concat     := addsub ( & addsub )*
  //   addsub     := muldiv ( (+|-) muldiv )*
  //   muldiv     := power ( (*|/) power )*
  //   power      := unary ( ^ unary )*
  //   unary      := (-|+)* postfix
  //   postfix    := primary (%)*
  //   primary    := number | string | TRUE/FALSE | funcCall | cellRef/range | ( comparison )
  // ---------------------------------------------------------------------
  var CELL_RE = /^\$?([A-Za-z]{1,3})\$?([0-9]+)$/;
  var RANGE_RE = /^(\$?[A-Za-z]{1,3}\$?[0-9]+):(\$?[A-Za-z]{1,3}\$?[0-9]+)$/;

  function colToIndex(col) {
    var n = 0;
    col = col.toUpperCase();
    for (var i = 0; i < col.length; i++) n = n * 26 + (col.charCodeAt(i) - 64);
    return n; // 1-based
  }
  function indexToCol(n) {
    var s = "";
    while (n > 0) {
      var r = (n - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }
  function normalizeRef(ref) {
    var m = CELL_RE.exec(ref);
    if (!m) return null;
    return m[1].toUpperCase() + parseInt(m[2], 10);
  }
  function expandRange(rangeStr) {
    var m = RANGE_RE.exec(rangeStr);
    if (!m) return null;
    var a = CELL_RE.exec(m[1]);
    var b = CELL_RE.exec(m[2]);
    var c1 = colToIndex(a[1]), r1 = parseInt(a[2], 10);
    var c2 = colToIndex(b[1]), r2 = parseInt(b[2], 10);
    var cMin = Math.min(c1, c2), cMax = Math.max(c1, c2);
    var rMin = Math.min(r1, r2), rMax = Math.max(r1, r2);
    if ((cMax - cMin + 1) * (rMax - rMin + 1) > 100000) {
      throw new FormulaError("#REF!", "Range too large");
    }
    var refs = [];
    for (var c = cMin; c <= cMax; c++) {
      for (var r = rMin; r <= rMax; r++) refs.push(indexToCol(c) + r);
    }
    return refs;
  }

  function Parser(tokens, getCell) {
    this.tokens = tokens;
    this.pos = 0;
    this.getCell = getCell;
  }
  Parser.prototype.peek = function () { return this.tokens[this.pos]; };
  Parser.prototype.next = function () { return this.tokens[this.pos++]; };
  Parser.prototype.expect = function (tok) {
    if (this.next() !== tok) throw new FormulaError("#VALUE!", "Expected '" + tok + "'");
  };

  Parser.prototype.parse = function () {
    var v = this.comparison();
    if (this.pos < this.tokens.length) {
      throw new FormulaError("#VALUE!", "Unexpected token '" + this.peek() + "'");
    }
    return v;
  };

  Parser.prototype.comparison = function () {
    var left = this.concat();
    while (["=", "<>", "<", "<=", ">", ">="].indexOf(this.peek()) !== -1) {
      var op = this.next();
      var right = this.concat();
      left = compare(op, left, right);
    }
    return left;
  };

  Parser.prototype.concat = function () {
    var left = this.addsub();
    while (this.peek() === "&") {
      this.next();
      var right = this.addsub();
      left = toText(left) + toText(right);
    }
    return left;
  };

  Parser.prototype.addsub = function () {
    var left = this.muldiv();
    while (this.peek() === "+" || this.peek() === "-") {
      var op = this.next();
      var right = this.muldiv();
      left = op === "+" ? toNum(left) + toNum(right) : toNum(left) - toNum(right);
    }
    return left;
  };

  Parser.prototype.muldiv = function () {
    var left = this.power();
    while (this.peek() === "*" || this.peek() === "/") {
      var op = this.next();
      var right = this.power();
      if (op === "*") left = toNum(left) * toNum(right);
      else {
        var d = toNum(right);
        if (d === 0) throw new FormulaError("#DIV/0!", "Division by zero");
        left = toNum(left) / d;
      }
    }
    return left;
  };

  Parser.prototype.power = function () {
    var left = this.unary();
    if (this.peek() === "^") {
      this.next();
      var right = this.power(); // right-associative
      return Math.pow(toNum(left), toNum(right));
    }
    return left;
  };

  Parser.prototype.unary = function () {
    var sign = 1;
    while (this.peek() === "-" || this.peek() === "+") {
      if (this.next() === "-") sign = -sign;
    }
    var v = this.postfix();
    return sign === 1 ? v : -toNum(v);
  };

  Parser.prototype.postfix = function () {
    var v = this.primary();
    while (this.peek() === "%") {
      this.next();
      v = toNum(v) / 100;
    }
    return v;
  };

  Parser.prototype.primary = function () {
    var tok = this.peek();
    if (tok === undefined) throw new FormulaError("#VALUE!", "Unexpected end of formula");

    if (tok === "(") {
      this.next();
      var v = this.comparison();
      this.expect(")");
      return v;
    }
    // string literal
    if (tok.charAt(0) === '"') {
      this.next();
      return tok.slice(1, -1).replace(/""/g, '"');
    }
    // number
    if (/^[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?$/.test(tok)) {
      this.next();
      return parseFloat(tok);
    }
    // range (only valid inside function args; standalone range is an error
    // unless it's a single value we can't know — treat as #VALUE!)
    if (RANGE_RE.test(tok)) {
      this.next();
      return { __range: expandRange(tok) };
    }
    // cell reference
    if (CELL_RE.test(tok)) {
      // Could also be a function name like LOG10 followed by "(" — cell refs
      // win only when not followed by "(".
      if (this.tokens[this.pos + 1] === "(") {
        return this.funcCall();
      }
      this.next();
      return this.getCell(normalizeRef(tok));
    }
    // identifier: TRUE/FALSE or function call
    if (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(tok)) {
      var up = tok.toUpperCase();
      if (up === "TRUE" && this.tokens[this.pos + 1] !== "(") { this.next(); return true; }
      if (up === "FALSE" && this.tokens[this.pos + 1] !== "(") { this.next(); return false; }
      return this.funcCall();
    }
    throw new FormulaError("#VALUE!", "Unexpected token '" + tok + "'");
  };

  Parser.prototype.funcCall = function () {
    var name = this.next().toUpperCase();
    if (this.peek() !== "(") throw new FormulaError("#NAME?", "Unknown name '" + name + "'");
    this.next(); // consume (
    var args = [];
    if (this.peek() !== ")") {
      args.push(this.comparison());
      while (this.peek() === ",") {
        this.next();
        args.push(this.comparison());
      }
    }
    this.expect(")");
    var fn = FUNCTIONS[name];
    if (!fn) throw new FormulaError("#NAME?", "Unknown function " + name);
    return fn(args, this.getCell);
  };

  // ---------------------------------------------------------------------
  // Coercion helpers
  // ---------------------------------------------------------------------
  function toNum(v) {
    if (typeof v === "number") {
      if (!isFinite(v)) throw new FormulaError("#VALUE!", "Not a finite number");
      return v;
    }
    if (typeof v === "boolean") return v ? 1 : 0;
    if (v === null || v === undefined || v === "") return 0;
    if (v && v.__range) throw new FormulaError("#VALUE!", "Range used where single value expected");
    var n = parseFloat(v);
    if (isNaN(n) || String(v).trim() === "" || !/^-?[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?$/.test(String(v).trim())) {
      throw new FormulaError("#VALUE!", "Cannot convert '" + v + "' to a number");
    }
    return n;
  }
  function toText(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    if (v && v.__range) throw new FormulaError("#VALUE!", "Range used where single value expected");
    return String(v);
  }
  function toBool(v) {
    if (typeof v === "boolean") return v;
    if (typeof v === "number") return v !== 0;
    if (typeof v === "string") {
      var up = v.toUpperCase();
      if (up === "TRUE") return true;
      if (up === "FALSE" || v === "") return false;
      throw new FormulaError("#VALUE!", "Cannot convert '" + v + "' to boolean");
    }
    return false;
  }
  function compare(op, a, b) {
    // Numeric compare when both coerce to numbers; else case-insensitive text
    var an = typeof a === "number", bn = typeof b === "number";
    var result;
    if (an && bn) {
      result = { "=": a === b, "<>": a !== b, "<": a < b, "<=": a <= b, ">": a > b, ">=": a >= b }[op];
    } else {
      var as = toText(a).toUpperCase(), bs = toText(b).toUpperCase();
      result = { "=": as === bs, "<>": as !== bs, "<": as < bs, "<=": as <= bs, ">": as > bs, ">=": as >= bs }[op];
    }
    return result;
  }

  // Flatten args: ranges expand to individual cell values via getCell
  function flatten(args, getCell) {
    var out = [];
    args.forEach(function (a) {
      if (a && a.__range) {
        a.__range.forEach(function (ref) { out.push(getCell(ref)); });
      } else {
        out.push(a);
      }
    });
    return out;
  }
  function numericValues(args, getCell) {
    // For aggregate functions: ignore blanks and non-numeric text (Excel behavior for ranges)
    return flatten(args, getCell).filter(function (v) {
      return typeof v === "number" && isFinite(v);
    });
  }

  // ---------------------------------------------------------------------
  // Function library
  // ---------------------------------------------------------------------
  var FUNCTIONS = {
    SUM: function (args, g) {
      return numericValues(args, g).reduce(function (a, b) { return a + b; }, 0);
    },
    AVERAGE: function (args, g) {
      var vals = numericValues(args, g);
      if (vals.length === 0) throw new FormulaError("#DIV/0!", "AVERAGE of no numbers");
      return vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
    },
    MIN: function (args, g) {
      var vals = numericValues(args, g);
      return vals.length ? Math.min.apply(null, vals) : 0;
    },
    MAX: function (args, g) {
      var vals = numericValues(args, g);
      return vals.length ? Math.max.apply(null, vals) : 0;
    },
    COUNT: function (args, g) {
      return numericValues(args, g).length;
    },
    COUNTA: function (args, g) {
      return flatten(args, g).filter(function (v) {
        return v !== null && v !== undefined && v !== "";
      }).length;
    },
    PRODUCT: function (args, g) {
      var vals = numericValues(args, g);
      return vals.length ? vals.reduce(function (a, b) { return a * b; }, 1) : 0;
    },
    ABS: function (args) { return Math.abs(toNum(args[0])); },
    SQRT: function (args) {
      var n = toNum(args[0]);
      if (n < 0) throw new FormulaError("#VALUE!", "SQRT of negative number");
      return Math.sqrt(n);
    },
    POWER: function (args) { return Math.pow(toNum(args[0]), toNum(args[1])); },
    MOD: function (args) {
      var d = toNum(args[1]);
      if (d === 0) throw new FormulaError("#DIV/0!", "MOD by zero");
      var n = toNum(args[0]);
      return n - d * Math.floor(n / d); // Excel-style sign
    },
    ROUND: function (args) {
      var digits = args.length > 1 ? toNum(args[1]) : 0;
      var f = Math.pow(10, digits);
      return Math.round((toNum(args[0]) + Number.EPSILON) * f) / f;
    },
    ROUNDUP: function (args) {
      var digits = args.length > 1 ? toNum(args[1]) : 0;
      var f = Math.pow(10, digits);
      var n = toNum(args[0]);
      return (n >= 0 ? Math.ceil(n * f) : Math.floor(n * f)) / f;
    },
    ROUNDDOWN: function (args) {
      var digits = args.length > 1 ? toNum(args[1]) : 0;
      var f = Math.pow(10, digits);
      var n = toNum(args[0]);
      return (n >= 0 ? Math.floor(n * f) : Math.ceil(n * f)) / f;
    },
    INT: function (args) { return Math.floor(toNum(args[0])); },
    IF: function (args) {
      if (args.length < 2) throw new FormulaError("#VALUE!", "IF needs at least 2 arguments");
      return toBool(args[0]) ? args[1] : (args.length > 2 ? args[2] : false);
    },
    AND: function (args, g) {
      return flatten(args, g).every(function (v) { return toBool(v); });
    },
    OR: function (args, g) {
      return flatten(args, g).some(function (v) { return toBool(v); });
    },
    NOT: function (args) { return !toBool(args[0]); },
    CONCAT: function (args, g) {
      return flatten(args, g).map(toText).join("");
    },
    CONCATENATE: function (args, g) {
      return flatten(args, g).map(toText).join("");
    },
    LEN: function (args) { return toText(args[0]).length; },
    UPPER: function (args) { return toText(args[0]).toUpperCase(); },
    LOWER: function (args) { return toText(args[0]).toLowerCase(); },
    TRIM: function (args) { return toText(args[0]).replace(/\s+/g, " ").trim(); },
    LEFT: function (args) {
      var n = args.length > 1 ? toNum(args[1]) : 1;
      return toText(args[0]).slice(0, Math.max(0, n));
    },
    RIGHT: function (args) {
      var n = args.length > 1 ? toNum(args[1]) : 1;
      var s = toText(args[0]);
      return n <= 0 ? "" : s.slice(-n);
    },
    MID: function (args) {
      var s = toText(args[0]);
      var start = toNum(args[1]);
      var len = toNum(args[2]);
      if (start < 1 || len < 0) throw new FormulaError("#VALUE!", "MID: bad start/length");
      return s.substr(start - 1, len);
    },
    TODAY: function () {
      var d = new Date();
      return d.getFullYear() + "-" +
        String(d.getMonth() + 1).padStart(2, "0") + "-" +
        String(d.getDate()).padStart(2, "0");
    },
    NOW: function () {
      var d = new Date();
      return d.getFullYear() + "-" +
        String(d.getMonth() + 1).padStart(2, "0") + "-" +
        String(d.getDate()).padStart(2, "0") + " " +
        String(d.getHours()).padStart(2, "0") + ":" +
        String(d.getMinutes()).padStart(2, "0");
    }
  };

  // ---------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------

  /** Parse raw (non-formula) cell input into a typed value. */
  function parseCellValue(raw) {
    if (raw === null || raw === undefined) return "";
    var s = String(raw);
    var t = s.trim();
    if (t === "") return "";
    if (/^-?[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?$/.test(t)) return parseFloat(t);
    if (t.toUpperCase() === "TRUE") return true;
    if (t.toUpperCase() === "FALSE") return false;
    return s;
  }

  /**
   * Evaluate a formula string.
   * Returns the computed value, or { error, message } on failure.
   */
  function evaluate(formula, getCellValue) {
    try {
      var body = formula.charAt(0) === "=" ? formula.slice(1) : formula;
      if (body.trim() === "") return "";
      var tokens = tokenize(body);
      var parser = new Parser(tokens, function (ref) {
        var v = getCellValue(ref);
        if (v && typeof v === "object" && v.error) {
          throw new FormulaError(v.error, "Propagated from " + ref);
        }
        return v === undefined || v === null ? "" : v;
      });
      var result = parser.parse();
      if (result && result.__range) {
        throw new FormulaError("#VALUE!", "A range is not a valid result");
      }
      return result;
    } catch (e) {
      if (e instanceof FormulaError) return { error: e.code, message: e.message };
      return { error: "#VALUE!", message: e.message || "Evaluation error" };
    }
  }

  /** Extract all cell references (including from ranges) used by a formula. */
  function extractRefs(formula) {
    var refs = [];
    try {
      var body = formula.charAt(0) === "=" ? formula.slice(1) : formula;
      var tokens = tokenize(body);
      for (var i = 0; i < tokens.length; i++) {
        var tok = tokens[i];
        if (RANGE_RE.test(tok)) {
          expandRange(tok).forEach(function (r) { refs.push(r); });
        } else if (CELL_RE.test(tok) && tokens[i + 1] !== "(") {
          refs.push(normalizeRef(tok));
        }
      }
    } catch (e) { /* unparseable formula -> no refs */ }
    return refs;
  }

  var api = {
    evaluate: evaluate,
    parseCellValue: parseCellValue,
    extractRefs: extractRefs,
    colToIndex: colToIndex,
    indexToCol: indexToCol,
    FUNCTIONS: Object.keys(FUNCTIONS)
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    global.WebSheetEngine = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
