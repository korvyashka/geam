// One open review in a list: on the phone (hub.ts), on this machine (desk.ts) and in the page's menu (web/app.ts).

export type Review = {
  key: string;
  name: string;
  folder: string;
  branch: string;
  /** open threads, and how many of them wait for you: Claude had the last word */
  open: number;
  waiting: number;
  /** the review whose page asks */
  here?: boolean;
};

const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function reviewRow(r: Review, href: string): string {
  const marks = [r.waiting && "waiting", r.here && "here"].filter(Boolean).join(" ");
  const answered = r.waiting ? `<span class="answered">${r.waiting} answered</span> ` : "";
  return `<li${marks ? ` class="${marks}"` : ""}><a href="${esc(href)}"><span class="open">${answered}${r.open} open</span><b>${esc(r.name)}</b> ${esc(r.branch)}<small>${esc(r.folder)}${r.here ? " · this window" : ""}</small></a></li>`;
}

/** The same review as one of a row of tabs (this machine's window, web/app.ts). */
export function reviewTab(r: Review, href: string): string {
  const marks = [r.waiting && "waiting", r.here && "here"].filter(Boolean).join(" ");
  const answered = r.waiting ? ` <span class="answered" title="${r.waiting} answered">${r.waiting}</span>` : "";
  return `<a href="${esc(href)}" class="${marks}"${r.here ? ' aria-current="page"' : ""} title="${esc(`${r.folder}/${r.name}, ${r.open} open`)}"><b>${esc(r.name)}</b> <span class="on">${esc(r.branch)}</span>${answered}</a>`;
}
