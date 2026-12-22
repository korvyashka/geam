/**
 * Thread text as HTML. Claude's replies are written under the influence of the code under review, so they are
 * treated as hostile: raw HTML is shown as text, a link only goes to http(s), mailto or a relative address,
 * and an image is never loaded (its address could carry data out): it becomes a link to open by hand.
 */
import { Marked, Renderer, type Tokens } from "marked";
import { fileRef, findFileRefs, type FileIndex, type FileRef } from "./filelinks";

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Browsers drop control characters and spaces from a URL before reading its scheme: so does this check. */
export function safeUrl(href: string): boolean {
  const u = href.replace(/[\u0000- \u007f]/g, "");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(u);
  return !/&#|&[a-z]+;/i.test(u) && (!scheme || /^(https?|mailto)$/i.test(scheme[1]));
}

const link = (href: string, title: string | null | undefined, inner: string) =>
  `<a href="${escapeHtml(href)}"${title ? ` title="${escapeHtml(title)}"` : ""} rel="noopener noreferrer">${inner}</a>`;

/** A link that opens a file of the review in the page (app.ts opens it on a click; nothing is fetched by it). */
export function fileLink(ref: FileRef, inner: string): string {
  const at = ref.line ? (ref.endLine ? ` at lines ${ref.line}–${ref.endLine}` : ` at line ${ref.line}`) : "";
  const data = [
    `data-path="${escapeHtml(ref.path)}"`,
    ref.line ? `data-line="${ref.line}"` : "",
    ref.endLine ? `data-end-line="${ref.endLine}"` : "",
    ref.column ? `data-column="${ref.column}"` : "",
  ].filter(Boolean).join(" ");
  return `<a class="filelink" href="#" ${data} title="${escapeHtml(`Open ${ref.path}${at}`)}">${inner}</a>`;
}

/** The files of the tree, while one text is rendered (rendering is synchronous); none: no file links. */
let files: FileIndex | null = null;
/** Inside a link's text no file link is made: a link in a link is not one. */
let inLink = 0;

const plain = new Renderer();

const marked = new Marked({
  renderer: {
    html: (t: Tokens.HTML | Tokens.Tag) => escapeHtml(t.text),
    link(t: Tokens.Link) {
      inLink++;
      try {
        const inner = this.parser.parseInline(t.tokens);
        return safeUrl(t.href) ? link(t.href, t.title, inner) : inner;
      } finally {
        inLink--;
      }
    },
    image(t: Tokens.Image) {
      const label = escapeHtml(`image: ${t.text || t.href}`);
      return safeUrl(t.href) ? link(t.href, t.title, label) : label;
    },
    codespan(t: Tokens.Codespan) {
      const html = plain.codespan.call(this, t);
      const ref = files && !inLink ? fileRef(t.text, files) : null;
      return ref ? fileLink(ref, html) : html;
    },
    text(t: Tokens.Text | Tokens.Escape) {
      const html = plain.text.call(this, t);
      // text with tokens of its own was rendered through them; escaped HTML keeps a path's characters as they are
      if (!files || inLink || ("tokens" in t && t.tokens)) return html;
      let out = "";
      let at = 0;
      for (const f of findFileRefs(html, files)) {
        out += html.slice(at, f.start) + fileLink(f.ref, html.slice(f.start, f.end));
        at = f.end;
      }
      return out + html.slice(at);
    },
  },
});

/** Thread text as HTML; with the tree's files, the names of files in it become links (not in fenced code). */
export const md = (s: string, tree?: FileIndex | null) => {
  files = tree ?? null;
  inLink = 0;
  try {
    return marked.parse(s, { async: false }) as string;
  } finally {
    files = null;
  }
};
