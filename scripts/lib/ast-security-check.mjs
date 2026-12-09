const ALWAYS_FORBIDDEN_MODULES = new Set([
  "vm",
  "node:vm",
  "worker_threads",
  "node:worker_threads",
  "http",
  "node:http",
  "https",
  "node:https",
  "net",
  "node:net",
  "dgram",
  "node:dgram",
  "tls",
  "node:tls",
  "dns",
  "node:dns",
]);

const CHILD_PROCESS_MODULES = new Set(["child_process", "node:child_process"]);
const FORBIDDEN_CP_EXPORTS = new Set(["exec", "execSync"]);
const GLOBAL_RECEIVERS = new Set(["globalThis", "window", "self", "global"]);

function isIdentStart(ch) {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$";
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function isModuleForbidden(specifier, allowChildProcess, staticOnly) {
  if (ALWAYS_FORBIDDEN_MODULES.has(specifier)) {
    return `Forbidden module '${specifier}'`;
  }
  if (!allowChildProcess && CHILD_PROCESS_MODULES.has(specifier)) {
    return `Forbidden module '${specifier}' outside mdl-runtime`;
  }
  if (
    staticOnly &&
    (specifier === "@mdl-tools/runtime" || specifier.startsWith("@mdl-tools/runtime/"))
  ) {
    return `Static package must not import '${specifier}'`;
  }
  return null;
}

/**
 * Custom tokenizer and structural scanner for TypeScript/JavaScript source.
 * Note: this is a lightweight structural token scanner, not a complete TypeScript
 * AST parser; it avoids raw regex matching on comments/strings while checking
 * forbidden imports, dynamic import/require, eval/Function, exec/execSync, and shell: true.
 */
function tokenizeTs(text) {
  const tokens = [];
  let line = 1;
  let col = 1;
  let i = 0;

  const advance = (count = 1) => {
    for (let k = 0; k < count; k++) {
      if (text[i] === "\n") {
        line += 1;
        col = 1;
      } else {
        col += 1;
      }
      i += 1;
    }
  };

  const canPrecedeRegex = () => {
    if (tokens.length === 0) return true;
    const prev = tokens[tokens.length - 1];
    if (prev.kind === "punct") {
      return !["}", "]", ")", "++", "--"].includes(prev.value);
    }
    if (prev.kind === "ident") {
      return ["return", "throw", "case", "typeof", "void", "delete", "await", "yield", "in", "of", "else"].includes(
        prev.value
      );
    }
    return false;
  };

  while (i < text.length) {
    const ch = text[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      advance(1);
      continue;
    }

    // Line comment
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") advance(1);
      continue;
    }

    // Block comment
    if (ch === "/" && text[i + 1] === "*") {
      advance(2);
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) advance(1);
      if (i < text.length) advance(2);
      continue;
    }

    const startLine = line;
    const startCol = col;

    // Regex literal when `/` starts a primary expression
    if (ch === "/" && canPrecedeRegex()) {
      advance(1);
      let inClass = false;
      while (i < text.length && text[i] !== "\n") {
        if (text[i] === "\\") {
          advance(Math.min(2, text.length - i));
          continue;
        }
        if (text[i] === "[") inClass = true;
        else if (text[i] === "]") inClass = false;
        else if (text[i] === "/" && !inClass) {
          advance(1);
          while (i < text.length && isIdentPart(text[i])) advance(1);
          break;
        }
        advance(1);
      }
      tokens.push({ kind: "regex", value: "//", line: startLine, col: startCol });
      continue;
    }

    // String literal ('...' or "...")
    if (ch === "'" || ch === '"') {
      const quote = ch;
      advance(1);
      let val = "";
      while (i < text.length && text[i] !== quote) {
        if (text[i] === "\\" && i + 1 < text.length) {
          advance(1);
          val += text[i];
          advance(1);
        } else {
          val += text[i];
          advance(1);
        }
      }
      if (i < text.length) advance(1);
      tokens.push({ kind: "string", value: val, line: startLine, col: startCol });
      continue;
    }

    // Template literal (`...`)
    if (ch === "`") {
      advance(1);
      let val = "";
      let hasExpr = false;
      while (i < text.length && text[i] !== "`") {
        if (text[i] === "\\" && i + 1 < text.length) {
          advance(2);
        } else if (text[i] === "$" && text[i + 1] === "{") {
          hasExpr = true;
          advance(2);
          let depth = 1;
          const exprStart = i;
          while (i < text.length && depth > 0) {
            const c = text[i];
            if (c === "'" || c === '"') {
              const q = c;
              advance(1);
              while (i < text.length && text[i] !== q) {
                if (text[i] === "\\" && i + 1 < text.length) advance(2);
                else advance(1);
              }
              if (i < text.length) advance(1);
              continue;
            }
            if (c === "/" && text[i + 1] === "/") {
              while (i < text.length && text[i] !== "\n") advance(1);
              continue;
            }
            if (c === "/" && text[i + 1] === "*") {
              advance(2);
              while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) advance(1);
              if (i < text.length) advance(2);
              continue;
            }
            if (c === "{") depth += 1;
            else if (c === "}") depth -= 1;
            if (depth > 0) advance(1);
          }
          const subTokens = tokenizeTs(text.slice(exprStart, i));
          for (const st of subTokens) tokens.push(st);
          if (i < text.length) advance(1);
        } else {
          val += text[i];
          advance(1);
        }
      }
      if (i < text.length) advance(1);
      tokens.push({
        kind: hasExpr ? "template" : "string",
        value: val,
        line: startLine,
        col: startCol,
      });
      continue;
    }

    // Identifier / keyword
    if (isIdentStart(ch)) {
      let val = "";
      while (i < text.length && isIdentPart(text[i])) {
        val += text[i];
        advance(1);
      }
      tokens.push({ kind: "ident", value: val, line: startLine, col: startCol });
      continue;
    }

    // Number literal
    if (ch >= "0" && ch <= "9") {
      let val = "";
      while (i < text.length && (isIdentPart(text[i]) || text[i] === ".")) {
        val += text[i];
        advance(1);
      }
      tokens.push({ kind: "number", value: val, line: startLine, col: startCol });
      continue;
    }

    // Multi-char punctuators
    const two = text.slice(i, i + 2);
    if (["=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "..."].includes(two)) {
      const three = text.slice(i, i + 3);
      if (three === "..." || three === "===" || three === "!==") {
        tokens.push({ kind: "punct", value: three, line: startLine, col: startCol });
        advance(3);
      } else {
        tokens.push({ kind: "punct", value: two, line: startLine, col: startCol });
        advance(2);
      }
      continue;
    }

    tokens.push({ kind: "punct", value: ch, line: startLine, col: startCol });
    advance(1);
  }

  return tokens;
}

export function scanTypeScriptSource(_filePath, sourceText, options) {
  const { allowChildProcess, staticOnly } = options;
  const tokens = tokenizeTs(sourceText);
  const findings = [];
  const cpNamespaces = new Set();
  const cpExecAliases = new Set();

  const record = (tok, rule, message) => {
    findings.push({
      line: tok.line,
      column: tok.col,
      rule,
      message,
    });
  };

  const checkModule = (tok, spec) => {
    const err = isModuleForbidden(spec, allowChildProcess, staticOnly);
    if (err) record(tok, "forbidden-module", err);
  };

  const isStmtStart = (idx) => {
    if (idx === 0) return true;
    const prev = tokens[idx - 1];
    return prev.kind === "punct" && (prev.value === ";" || prev.value === "{" || prev.value === "}");
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];

    // 1. Static import / export ... from statements
    if (
      tok.kind === "ident" &&
      (tok.value === "import" || tok.value === "export") &&
      isStmtStart(i)
    ) {
      let j = i + 1;
      // Skip `import type` / `export type`
      if (tokens[j]?.kind === "ident" && tokens[j].value === "type") {
        continue;
      }
      // Side-effect `import "mod"`
      if (tok.value === "import" && tokens[j]?.kind === "string") {
        checkModule(tokens[j], tokens[j].value);
        i = j;
        continue;
      }
      // Walk until `from "mod"` or `;`
      let nsBinding = null;
      const namedBindings = [];
      let inBraces = false;
      while (j < tokens.length) {
        const cur = tokens[j];
        if (cur.kind === "punct" && cur.value === ";") break;
        if (cur.kind === "punct" && cur.value === "{") inBraces = true;
        else if (cur.kind === "punct" && cur.value === "}") inBraces = false;
        else if (cur.kind === "ident" && cur.value === "from" && tokens[j + 1]?.kind === "string") {
          const specTok = tokens[j + 1];
          checkModule(specTok, specTok.value);
          if (allowChildProcess && CHILD_PROCESS_MODULES.has(specTok.value)) {
            if (nsBinding) cpNamespaces.add(nsBinding);
            for (const b of namedBindings) {
              if (FORBIDDEN_CP_EXPORTS.has(b.imported)) {
                cpExecAliases.add(b.local);
                record(b.tok, "forbidden-exec", `Forbidden child_process import '${b.imported}'`);
              }
            }
          }
          i = j + 1;
          break;
        } else if (
          tok.value === "import" &&
          !inBraces &&
          cur.kind === "punct" &&
          cur.value === "*" &&
          tokens[j + 1]?.kind === "ident" &&
          tokens[j + 1].value === "as" &&
          tokens[j + 2]?.kind === "ident"
        ) {
          nsBinding = tokens[j + 2].value;
          j += 2;
        } else if (tok.value === "import" && !inBraces && cur.kind === "ident" && j === i + 1) {
          nsBinding = cur.value;
        } else if (tok.value === "import" && inBraces && cur.kind === "ident") {
          if (cur.value === "type" && tokens[j + 1]?.kind === "ident") {
            j += 1;
          } else {
            const imported = cur.value;
            let local = imported;
            if (tokens[j + 1]?.kind === "ident" && tokens[j + 1].value === "as" && tokens[j + 2]?.kind === "ident") {
              local = tokens[j + 2].value;
              j += 2;
            }
            namedBindings.push({ imported, local, tok: cur });
          }
        }
        j += 1;
      }
      continue;
    }

    // 2. Dynamic import(...)
    if (tok.kind === "ident" && tok.value === "import" && tokens[i + 1]?.kind === "punct" && tokens[i + 1].value === "(") {
      const arg = tokens[i + 2];
      const close = tokens[i + 3];
      if (arg?.kind === "string" && close?.kind === "punct" && close.value === ")") {
        checkModule(arg, arg.value);
      } else {
        record(tok, "dynamic-import", "Dynamic non-literal import() is forbidden");
      }
      continue;
    }

    // 3. require(...)
    if (
      tok.kind === "ident" &&
      tok.value === "require" &&
      tokens[i - 1]?.value !== "." &&
      tokens[i + 1]?.kind === "punct" &&
      tokens[i + 1].value === "("
    ) {
      const arg = tokens[i + 2];
      const close = tokens[i + 3];
      if (arg?.kind === "string" && close?.kind === "punct" && close.value === ")") {
        checkModule(arg, arg.value);
        if (allowChildProcess && CHILD_PROCESS_MODULES.has(arg.value)) {
          // Track `const cp = require("child_process")` or `const { exec: run } = require("child_process")`
          if (tokens[i - 1]?.kind === "punct" && tokens[i - 1].value === "=") {
            if (tokens[i - 2]?.kind === "ident") {
              cpNamespaces.add(tokens[i - 2].value);
            } else if (tokens[i - 2]?.kind === "punct" && tokens[i - 2].value === "}") {
              let k = i - 3;
              while (k >= 0 && !(tokens[k].kind === "punct" && tokens[k].value === "{")) {
                if (tokens[k].kind === "ident") {
                  const maybeLocal = tokens[k].value;
                  if (tokens[k - 1]?.kind === "punct" && tokens[k - 1].value === ":" && tokens[k - 2]?.kind === "ident") {
                    if (FORBIDDEN_CP_EXPORTS.has(tokens[k - 2].value)) {
                      cpExecAliases.add(maybeLocal);
                      record(tokens[k - 2], "forbidden-exec", `Forbidden child_process require '${tokens[k - 2].value}'`);
                    }
                    k -= 2;
                  } else if (FORBIDDEN_CP_EXPORTS.has(maybeLocal)) {
                    cpExecAliases.add(maybeLocal);
                    record(tokens[k], "forbidden-exec", `Forbidden child_process require '${maybeLocal}'`);
                  }
                }
                k -= 1;
              }
            }
          }
        }
      } else {
        record(tok, "dynamic-require", "Dynamic non-literal require() is forbidden");
      }
      continue;
    }

    // 3b. Bracket notation receiver["eval" | "Function" | "exec" | "execSync"](...)
    if (
      tok.kind === "ident" &&
      tokens[i + 1]?.kind === "punct" &&
      tokens[i + 1].value === "[" &&
      tokens[i + 2]?.kind === "string" &&
      tokens[i + 3]?.kind === "punct" &&
      tokens[i + 3].value === "]"
    ) {
      const prop = tokens[i + 2].value;
      if (GLOBAL_RECEIVERS.has(tok.value) && (prop === "eval" || prop === "Function")) {
        record(tok, "forbidden-eval", `Forbidden '${tok.value}["${prop}"]' access`);
      }
      if (allowChildProcess && cpNamespaces.has(tok.value) && FORBIDDEN_CP_EXPORTS.has(prop)) {
        record(tok, "forbidden-exec", `Forbidden '${tok.value}["${prop}"]' access`);
      }
    }

    // 4. Direct eval(...) / Function(...) / (0, eval)(...) / exec(...) / execSync(...)
    if (tok.kind === "ident" && tokens[i + 1]?.kind === "punct" && tokens[i + 1].value === "(") {
      const isMember = tokens[i - 1]?.kind === "punct" && (tokens[i - 1].value === "." || tokens[i - 1].value === "?.");
      if (!isMember) {
        if (tok.value === "eval" || tok.value === "Function") {
          record(tok, "forbidden-eval", `Forbidden '${tok.value}()' call`);
        } else if (
          allowChildProcess &&
          (FORBIDDEN_CP_EXPORTS.has(tok.value) || cpExecAliases.has(tok.value))
        ) {
          record(tok, "forbidden-exec", `Forbidden shell execution call '${tok.value}()'`);
        }
      } else if (tokens[i - 2]?.kind === "ident") {
        const recv = tokens[i - 2].value;
        if (GLOBAL_RECEIVERS.has(recv) && (tok.value === "eval" || tok.value === "Function")) {
          record(tok, "forbidden-eval", `Forbidden '${recv}.${tok.value}()' call`);
        }
        if (allowChildProcess && cpNamespaces.has(recv) && FORBIDDEN_CP_EXPORTS.has(tok.value)) {
          record(tok, "forbidden-exec", `Forbidden shell execution call '${recv}.${tok.value}()'`);
        }
      }
      continue;
    }

    // 5. Indirect (0, eval)(...)
    if (
      tok.kind === "ident" &&
      tok.value === "eval" &&
      tokens[i - 1]?.kind === "punct" &&
      tokens[i - 1].value === "," &&
      tokens[i + 1]?.kind === "punct" &&
      tokens[i + 1].value === ")" &&
      tokens[i + 2]?.kind === "punct" &&
      tokens[i + 2].value === "("
    ) {
      record(tok, "forbidden-eval", "Forbidden indirect eval() call");
      continue;
    }

    // 6. new Function(...) / new globalThis.Function(...)
    if (tok.kind === "ident" && tok.value === "new") {
      const next = tokens[i + 1];
      if (next?.kind === "ident" && next.value === "Function") {
        record(tok, "forbidden-eval", "Forbidden 'new Function()' constructor");
      } else if (
        next?.kind === "ident" &&
        GLOBAL_RECEIVERS.has(next.value) &&
        tokens[i + 2]?.kind === "punct" &&
        tokens[i + 2].value === "." &&
        tokens[i + 3]?.kind === "ident" &&
        tokens[i + 3].value === "Function"
      ) {
        record(tok, "forbidden-eval", `Forbidden 'new ${next.value}.Function()'`);
      }
      continue;
    }

    // 7. Object property `shell: true` or `shell: "<path>"`
    if (
      ((tok.kind === "ident" && tok.value === "shell") || (tok.kind === "string" && tok.value === "shell")) &&
      tokens[i + 1]?.kind === "punct" &&
      tokens[i + 1].value === ":"
    ) {
      const valTok = tokens[i + 2];
      if (
        (valTok?.kind === "ident" && valTok.value === "true") ||
        valTok?.kind === "string"
      ) {
        record(tok, "forbidden-shell-option", "Setting 'shell: true' or a shell path is forbidden");
      }
    }
  }

  return findings;
}
