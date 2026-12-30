// One open review in a list: on the phone (hub.ts), on this machine (desk.ts) and in the page's menu (web/app.ts).

export type Review = {
  key: string;
  /** its folder's name, and the folder that is in */
  name: string;
  folder: string;
  /** the name given with `geam start --name` */
  label?: string;
  branch: string;
  /** open threads, and how many of them wait for you: Claude had the last word */
  open: number;
  waiting: number;
  /** the review whose page asks */
  here?: boolean;
};

const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** False on a detached HEAD, for which git has no name but "HEAD". */
export const onBranch = (branch: string) => branch !== "" && branch !== "HEAD";

const pathOf = (r: Review) => `${r.folder.replace(/\/$/, "")}/${r.name}`;

/** Ends the review (this machine's window only: desk.ts, /stop). */
const closeButton = (r: Review) =>
  `<button type="button" class="close" data-close="${esc(r.key)}" title="Close this review" aria-label="Close the review of ${esc(r.label ?? r.name)}">×</button>`;

export function reviewRow(r: Review, href: string, closes = false): string {
  const marks = [r.waiting && "waiting", r.here && "here"].filter(Boolean).join(" ");
  const answered = r.waiting ? `<span class="answered">${r.waiting} answered</span> ` : "";
  const branch = onBranch(r.branch) ? ` ${esc(r.branch)}` : "";
  return `<li${marks ? ` class="${marks}"` : ""}><a href="${esc(href)}"><span class="open">${answered}${r.open} open</span><b>${esc(r.label ?? r.name)}</b>${branch}<small>${esc(r.label ? pathOf(r) : r.folder)}${r.here ? " · this window" : ""}</small></a>${closes ? closeButton(r) : ""}</li>`;
}

/** What each review's tab says: its name, and as many of the folders above as tell it from the others. */
export function tabNames(reviews: Review[]): string[] {
  const parts = (r: Review) => pathOf(r).split("/");
  const at = (r: Review, n: number) => {
    if (r.label) return n ? `${r.label} (${parts(r).slice(-n).join("/")})` : r.label;
    return parts(r).slice(-n - 1).join("/");
  };
  return reviews.map((r) => {
    let n = 0;
    while (n < parts(r).length && reviews.some((other) => other !== r && at(other, n) === at(r, n))) n++;
    return at(r, n);
  });
}

/** The same review as one of a row of tabs (this machine's window, web/app.ts). */
export function reviewTab(r: Review, href: string, name = r.label ?? r.name): string {
  const marks = [r.waiting && "waiting", r.here && "here"].filter(Boolean).join(" ");
  const answered = r.waiting ? ` <span class="answered" title="${r.waiting} answered">${r.waiting}</span>` : "";
  const about = [pathOf(r), onBranch(r.branch) && `on ${r.branch}`, `${r.open} open`].filter(Boolean).join(", ");
  return `<span class="tab"><a href="${esc(href)}" class="${marks}"${r.here ? ' aria-current="page"' : ""} title="${esc(about)}"><b>${esc(name)}</b>${answered}</a>${closeButton(r)}</span>`;
}
