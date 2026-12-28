// Fingers on the code, all handled here, out of Monaco's sight. Left to it, on iOS a tap on a line number goes
// unheard, a tap on a button in a comment's box is cancelled, and a scroll stops as soon as the line under the
// finger has left the window (Monaco takes that line out of the page, and the touch goes with it). Here a drag
// scrolls the editor and glides on; a tap in a box is left to the browser; a tap or a long press on the code, and
// a tap on a line number, are reported.

export type Touches = {
  /** the editor a touched element is in */
  editorOf(el: Element): any;
  /** a tap on the code */
  code(editor: any, x: number, y: number): void;
  /** a tap on the gutter (line numbers) */
  number(editor: any, x: number, y: number): void;
  /** a tap on a "7 hidden lines" row */
  hidden(row: Element): void;
  /** a finger held still on the code */
  hold(editor: any, x: number, y: number): void;
};

const SLACK = 8; // px a finger may wander and still be a tap
const HOLD = 500; // ms
type Where = "box" | "gutter" | "hidden" | "code";

/** What was touched; null: a part of Monaco that takes care of itself (a peek window, a scrollbar). */
function whereIs(el: Element): Where | null {
  if (el.closest(".geam-thread-zone")) return "box";
  if (el.closest(".diff-hidden-lines-widget")) return "hidden";
  if (el.closest(".zone-widget, .monaco-hover, .scrollbar")) return null;
  if (el.closest(".margin")) return "gutter";
  return el.closest(".editor-scrollable") ? "code" : null;
}
/** Something under the finger that scrolls by itself: a draft longer than its box. */
function scrollsItself(el: Element) {
  const ta = el.closest("textarea");
  return Boolean(ta && ta.scrollHeight > ta.clientHeight + 1);
}

export function wireTouch(host: HTMLElement, on: Touches) {
  let glide = 0;
  let forget = () => {};
  // a new touch anywhere on the page stops the glide
  document.addEventListener("touchstart", () => cancelAnimationFrame(glide), { capture: true, passive: true });

  const glideOn = (editor: any, speed: number) => {
    let then = performance.now();
    const step = (now: number) => {
      const dt = Math.max(0, now - then);
      then = now;
      editor.setScrollTop(editor.getScrollTop() - speed * dt);
      speed *= Math.exp(-dt / 325);
      if (Math.abs(speed) > 0.03) glide = requestAnimationFrame(step);
    };
    glide = requestAnimationFrame(step);
  };

  host.addEventListener("touchstart", (e) => {
    const el = e.target as HTMLElement;
    const where = whereIs(el);
    if (!where) return;
    e.stopPropagation(); // before Monaco, which listens on the document
    forget();
    const editor = on.editorOf(el);
    if (e.touches.length > 1 || !editor) return; // two fingers: a zoom
    if (where !== "box" && e.cancelable) e.preventDefault(); // no selection handles, no click after the tap

    const { identifier: id, clientX: x, clientY: y } = e.changedTouches[0];
    let last = { x, y };
    let axis: "" | "x" | "y" = "";
    let held = false;
    let trail = [{ y, at: performance.now() }];
    const timer = where !== "code" ? 0 : window.setTimeout(() => {
      held = true;
      on.hold(editor, x, y);
    }, HOLD);

    const move = (e: TouchEvent) => {
      e.stopPropagation();
      const t = e.changedTouches[0];
      if (t.identifier !== id || held) return;
      const [dx, dy] = [Math.abs(t.clientX - x), Math.abs(t.clientY - y)];
      if (!axis && Math.max(dx, dy) > SLACK) {
        axis = dx > dy ? "x" : "y";
        clearTimeout(timer);
      }
      // in a box, sideways is a wide code block's own scroll
      if (!axis || (where === "box" && (axis === "x" || scrollsItself(el)))) return;
      if (e.cancelable) e.preventDefault();
      if (axis === "y") editor.setScrollTop(editor.getScrollTop() + last.y - t.clientY);
      else editor.setScrollLeft(editor.getScrollLeft() + last.x - t.clientX);
      last = { x: t.clientX, y: t.clientY };
      trail = [...trail.slice(-4), { y: t.clientY, at: performance.now() }];
    };
    const end = (e: TouchEvent) => {
      e.stopPropagation();
      if (e.changedTouches[0].identifier !== id) return;
      forget();
      if (e.type === "touchcancel" || held) return;
      if (!axis) {
        if (where === "code") on.code(editor, x, y);
        else if (where === "gutter") on.number(editor, x, y);
        else if (where === "hidden") on.hidden(el.closest(".diff-hidden-lines-widget")!);
        return; // in a box: the browser's click
      }
      if (axis !== "y" || (where === "box" && scrollsItself(el))) return;
      const [a, b] = [trail[0], trail[trail.length - 1]];
      if (performance.now() - b.at < 60 && b.at > a.at) glideOn(editor, (b.y - a.y) / (b.at - a.at)); // else it had stopped
    };
    // on the element itself: it keeps getting this touch when it is taken out of the page meanwhile
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
    forget = () => {
      clearTimeout(timer);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", end);
      forget = () => {};
    };
  }, { passive: false });
}
