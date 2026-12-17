/** geam themes: one palette drives both the page (CSS variables) and the code (a Monaco theme). */
export type Palette = {
  bg: string; panel: string; surface: string; raised: string; border: string; soft: string;
  text: string; muted: string; accent: string; accentSoft: string;
  add: string; del: string; mod: string; addLine: string; addText: string; delLine: string; delText: string;
  /** lines changed since the file was ticked Viewed: apart from the diff's added and removed colours */
  since: string;
  claude: string; primary: string; primaryText: string; hover: string; sel: string; shadow: string;
};
export type Tokens = { comment: string; keyword: string; string: string; number: string; type: string; fn: string };
export type Theme = { label: string; dark: boolean; c: Palette; t: Tokens };

export const THEMES: Record<string, Theme> = {
  dusk: {
    label: "Dusk",
    dark: true,
    c: {
      bg: "#1b1d2a", panel: "#161824", surface: "#222536", raised: "#2a2e42", border: "#33384f", soft: "#2a2e42",
      text: "#d5d9ec", muted: "#8b91ad", accent: "#8aa4ff", accentSoft: "#8aa4ff22",
      add: "#8fd3a0", del: "#f29aa3", mod: "#e8c88a", addLine: "#8fd3a00f", addText: "#8fd3a024", delLine: "#f29aa310", delText: "#f29aa328", since: "#5fd4e8",
      claude: "#c9a8ff", primary: "#5a6fd6", primaryText: "#ffffff", hover: "#22253a", sel: "#8aa4ff33", shadow: "#00000088",
    },
    t: { comment: "6d7394", keyword: "c49bff", string: "9fdcb0", number: "f5b98a", type: "8ad0e8", fn: "8aa4ff" },
  },
  dimmed: {
    label: "Dimmed",
    dark: true,
    c: {
      bg: "#22272e", panel: "#1c2128", surface: "#2d333b", raised: "#373e47", border: "#444c56", soft: "#373e47",
      text: "#adbac7", muted: "#768390", accent: "#539bf5", accentSoft: "#4184e426",
      add: "#57ab5a", del: "#e5534b", mod: "#c69026", addLine: "#46954a16", addText: "#46954a33", delLine: "#e5534b16", delText: "#e5534b33", since: "#39c5cf",
      claude: "#dcbdfb", primary: "#347d39", primaryText: "#ffffff", hover: "#2d333b", sel: "#4184e44d", shadow: "#00000070",
    },
    t: { comment: "768390", keyword: "f47067", string: "96d0ff", number: "6cb6ff", type: "f69d50", fn: "dcbdfb" },
  },
  dark: {
    label: "GitHub dark",
    dark: true,
    c: {
      bg: "#0d1117", panel: "#010409", surface: "#161b22", raised: "#21262d", border: "#30363d", soft: "#21262d",
      text: "#e6edf3", muted: "#8b949e", accent: "#4493f8", accentSoft: "#1f6feb33",
      add: "#3fb950", del: "#f85149", mod: "#d29922", addLine: "#2ea04326", addText: "#2ea04366", delLine: "#f8514926", delText: "#f8514966", since: "#39c5cf",
      claude: "#d2a8ff", primary: "#238636", primaryText: "#ffffff", hover: "#161b22", sel: "#1f6feb55", shadow: "#00000099",
    },
    t: { comment: "8b949e", keyword: "ff7b72", string: "a5d6ff", number: "79c0ff", type: "ffa657", fn: "d2a8ff" },
  },
  paper: {
    label: "Paper",
    dark: false,
    c: {
      bg: "#f4f1ea", panel: "#ebe7de", surface: "#f9f7f2", raised: "#e9e4d9", border: "#d8d1c3", soft: "#e4dfd4",
      text: "#2e2a24", muted: "#7b7466", accent: "#3a6ea5", accentSoft: "#3a6ea51f",
      add: "#3f7d4f", del: "#b5483f", mod: "#9a6a12", addLine: "#4f8a5a12", addText: "#4f8a5a26", delLine: "#c0564b10", delText: "#c0564b26", since: "#14808c",
      claude: "#7a4fb0", primary: "#3f7d4f", primaryText: "#ffffff", hover: "#e6e1d6", sel: "#3a6ea526", shadow: "#4a3f2a26",
    },
    t: { comment: "8f8778", keyword: "a1431f", string: "4d7c38", number: "9a5a12", type: "2f6f8f", fn: "6a4aa0" },
  },
  light: {
    label: "GitHub light",
    dark: false,
    c: {
      bg: "#ffffff", panel: "#f6f8fa", surface: "#f6f8fa", raised: "#eef1f4", border: "#d1d9e0", soft: "#e5e8eb",
      text: "#1f2328", muted: "#59636e", accent: "#0969da", accentSoft: "#0969da1a",
      add: "#1a7f37", del: "#d1242f", mod: "#9a6700", addLine: "#dafbe1", addText: "#aceebb", delLine: "#ffebe9", delText: "#ffcecb", since: "#0a8299",
      claude: "#8250df", primary: "#1f883d", primaryText: "#ffffff", hover: "#eef1f4", sel: "#0969da26", shadow: "#1f232826",
    },
    t: { comment: "59636e", keyword: "cf222e", string: "0a3069", number: "0550ae", type: "953800", fn: "8250df" },
  },
};

const cssName = (k: string) => "--" + k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());

/** Put a theme on the page and in Monaco. */
export function applyTheme(monaco: any, name: string): string {
  const th = THEMES[name] ?? THEMES.dusk;
  const key = THEMES[name] ? name : "dusk";
  const root = document.documentElement;
  for (const [k, v] of Object.entries(th.c)) root.style.setProperty(cssName(k), v);
  root.dataset.theme = key;
  const c = th.c;
  monaco.editor.defineTheme(`geam-${key}`, {
    base: th.dark ? "vs-dark" : "vs",
    inherit: true,
    rules: [
      { token: "", foreground: c.text.slice(1) },
      { token: "comment", foreground: th.t.comment, fontStyle: "italic" },
      { token: "keyword", foreground: th.t.keyword },
      { token: "string", foreground: th.t.string },
      { token: "number", foreground: th.t.number },
      { token: "type", foreground: th.t.type },
      { token: "type.identifier", foreground: th.t.type },
      { token: "tag", foreground: th.t.fn },
      { token: "function", foreground: th.t.fn },
      { token: "constant", foreground: th.t.number },
      { token: "builtin", foreground: th.t.type },
      { token: "string.escape", foreground: th.t.number },
      { token: "delimiter.fstring", foreground: th.t.keyword },
      { token: "operator", foreground: th.t.keyword },
      { token: "delimiter", foreground: c.muted.slice(1) },
    ],
    colors: {
      "editor.background": c.bg,
      "editor.foreground": c.text,
      "editorGutter.background": c.bg,
      "editorLineNumber.foreground": c.muted + "99",
      "editorLineNumber.activeForeground": c.text,
      "editor.lineHighlightBackground": c.hover,
      "editor.lineHighlightBorder": "#00000000",
      "editor.selectionBackground": c.sel,
      "editorCursor.foreground": c.accent,
      "editorIndentGuide.background1": c.soft,
      "editorIndentGuide.activeBackground1": c.border,
      "editorWidget.background": c.surface,
      "editorWidget.border": c.border,
      "editorHoverWidget.background": c.surface,
      "editorHoverWidget.border": c.border,
      "editorSuggestWidget.background": c.surface,
      "peekView.border": c.accent,
      "peekViewEditor.background": c.surface,
      "peekViewResult.background": c.panel,
      "peekViewTitle.background": c.panel,
      "peekViewEditorGutter.background": c.surface,
      "diffEditor.insertedLineBackground": c.addLine,
      "diffEditor.insertedTextBackground": c.addText,
      "diffEditor.removedLineBackground": c.delLine,
      "diffEditor.removedTextBackground": c.delText,
      "diffEditor.diagonalFill": c.border + "80",
      "diffEditor.unchangedRegionBackground": c.surface,
      "diffEditor.unchangedRegionForeground": c.muted,
      "diffEditor.unchangedCodeBackground": c.surface + "80",
      "scrollbarSlider.background": c.muted + "33",
      "scrollbarSlider.hoverBackground": c.muted + "55",
      "scrollbarSlider.activeBackground": c.muted + "77",
      "editorOverviewRuler.border": "#00000000",
    },
  });
  monaco.editor.setTheme(`geam-${key}`);
  return key;
}
