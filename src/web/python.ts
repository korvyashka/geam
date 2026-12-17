/**
 * Python highlighting for geam. Monaco's own grammar misses prefixed triple-quoted strings (f"""…"""), so the
 * text after one flips between code and string. This one knows every string prefix (r b u f, rb br fr rf, any
 * case), triple and single quotes, {expressions} inside f-strings (with !r and :format specs, nested {width}),
 * decorators, def/class names, constants and builtins.
 */
export const PYTHON = "geam-python";

const keywords = [
  "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except",
  "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass",
  "raise", "return", "try", "while", "with", "yield", "match", "case",
];
const constants = ["True", "False", "None", "NotImplemented", "Ellipsis", "__name__", "__file__"];
const builtins = [
  "abs", "all", "any", "ascii", "bin", "bool", "breakpoint", "bytearray", "bytes", "callable", "chr", "classmethod",
  "compile", "complex", "delattr", "dict", "dir", "divmod", "enumerate", "eval", "exec", "filter", "float", "format",
  "frozenset", "getattr", "globals", "hasattr", "hash", "help", "hex", "id", "input", "int", "isinstance",
  "issubclass", "iter", "len", "list", "locals", "map", "max", "memoryview", "min", "next", "object", "oct", "open",
  "ord", "pow", "print", "property", "range", "repr", "reversed", "round", "set", "setattr", "slice", "sorted",
  "staticmethod", "str", "sum", "super", "tuple", "type", "vars", "zip", "self", "cls",
];

// string openers: f-strings first, so "f" is not read as a name
const F = "(?:[rR][fF]|[fF][rR]?)";
const P = "(?:[rR][bB]?|[bB][rR]?|[uU])?";

/** A string body: escapes, the closing quote, and (for single-line quotes) the end of the line. */
function body(q: string, f: boolean, single: boolean) {
  const rules: any[] = [];
  if (f) {
    rules.push([/\{\{|\}\}/, "string"]);
    rules.push([/\{/, { token: "delimiter.fstring", next: "@fexpr" }]);
  }
  rules.push([/\\./, "string.escape"]);
  rules.push([new RegExp(q), { token: "string", next: "@pop" }]);
  const not = f ? `[^\\\\${q[0]}{}]` : `[^\\\\${q[0]}]`;
  if (single) rules.push([new RegExp(`${not}*$`), { token: "string", next: "@pop" }]); // unclosed at the line's end
  rules.push([new RegExp(`${not}+`), "string"]);
  rules.push([/./, "string"]);
  return rules;
}

const name = (t: string) => ({
  cases: {
    "@keywords": "keyword",
    "@constants": "constant",
    "@builtins": "builtin",
    "~[A-Z][A-Z0-9_]+": "constant", // ALL_CAPS
    "~_*[A-Z]\\w*": "type", // CamelCase
    "@default": t,
  },
});

export function registerPython(monaco: any) {
  monaco.languages.register({ id: PYTHON, extensions: [".py", ".pyi"], aliases: ["Python"] });
  monaco.languages.setLanguageConfiguration(PYTHON, {
    comments: { lineComment: "#" },
    brackets: [["{", "}"], ["[", "]"], ["(", ")"]],
    folding: { offSide: true },
  });
  monaco.languages.setMonarchTokensProvider(PYTHON, {
    defaultToken: "",
    tokenPostfix: ".python",
    keywords,
    constants,
    builtins,
    tokenizer: {
      root: [
        { include: "@code" },
      ],
      code: [
        [/\s+/, "white"],
        [/#.*$/, "comment"],
        [/@[A-Za-z_][\w.]*/, "tag"],
        [/\b(def)(\s+)([A-Za-z_]\w*)/, ["keyword", "white", "function"]],
        [/\b(class)(\s+)([A-Za-z_]\w*)/, ["keyword", "white", "type"]],
        [new RegExp(`${F}"""`), { token: "string", next: "@fTD" }],
        [new RegExp(`${F}'''`), { token: "string", next: "@fTS" }],
        [new RegExp(`${F}"`), { token: "string", next: "@fD" }],
        [new RegExp(`${F}'`), { token: "string", next: "@fS" }],
        [new RegExp(`${P}"""`), { token: "string", next: "@sTD" }],
        [new RegExp(`${P}'''`), { token: "string", next: "@sTS" }],
        [new RegExp(`${P}"`), { token: "string", next: "@sD" }],
        [new RegExp(`${P}'`), { token: "string", next: "@sS" }],
        [/0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+/, "number"],
        [/(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?[jJ]?/, "number"],
        [/[A-Za-z_]\w*(?=\s*\()/, name("function")],
        [/[A-Za-z_]\w*/, name("identifier")],
        [/[{}()[\]]/, "@brackets"],
        [/[,:;.]/, "delimiter"],
        [/[-+*/%=<>!&|^~@]+/, "operator"],
      ],
      sTD: body('"""', false, false),
      sTS: body("'''", false, false),
      sD: body('"', false, true),
      sS: body("'", false, true),
      fTD: body('"""', true, false),
      fTS: body("'''", true, false),
      fD: body('"', true, true),
      fS: body("'", true, true),
      // {expression} inside an f-string: code, then !r, then :format (which may hold {width})
      fexpr: [
        [/\}/, { token: "delimiter.fstring", next: "@pop" }],
        [/![rsa](?=[:}])/, "keyword"],
        [/:(?!=)/, { token: "delimiter.fstring", switchTo: "@fspec" }],
        [/\{/, { token: "@brackets", next: "@fbrace" }],
        { include: "@code" },
      ],
      fbrace: [
        [/\}/, { token: "@brackets", next: "@pop" }],
        [/\{/, { token: "@brackets", next: "@fbrace" }],
        { include: "@code" },
      ],
      fspec: [
        [/\{/, { token: "delimiter.fstring", next: "@fexpr" }],
        [/\}/, { token: "delimiter.fstring", next: "@pop" }],
        [/[^{}]+/, "string"],
      ],
    },
  });
}
