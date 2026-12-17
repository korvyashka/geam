/**
 * Thread text as HTML. Claude's replies are written under the influence of the code under review, so they are
 * treated as hostile: raw HTML is shown as text, a link only goes to http(s), mailto or a relative address,
 * and an image is never loaded (its address could carry data out): it becomes a link to open by hand.
 */
import { Marked, type Tokens } from "marked";

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Browsers drop control characters and spaces from a URL before reading its scheme: so does this check. */
export function safeUrl(href: string): boolean {
  const u = href.replace(/[\u0000- \u007f]/g, "");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(u);
  return !/&#|&[a-z]+;/i.test(u) && (!scheme || /^(https?|mailto)$/i.test(scheme[1]));
}

const link = (href: string, title: string | null | undefined, inner: string) =>
  `<a href="${escapeHtml(href)}"${title ? ` title="${escapeHtml(title)}"` : ""} rel="noopener noreferrer">${inner}</a>`;

const marked = new Marked({
  renderer: {
    html: (t: Tokens.HTML | Tokens.Tag) => escapeHtml(t.text),
    link(t: Tokens.Link) {
      const inner = this.parser.parseInline(t.tokens);
      return safeUrl(t.href) ? link(t.href, t.title, inner) : inner;
    },
    image(t: Tokens.Image) {
      const label = escapeHtml(`image: ${t.text || t.href}`);
      return safeUrl(t.href) ? link(t.href, t.title, label) : label;
    },
  },
});

export const md = (s: string) => marked.parse(s, { async: false }) as string;
