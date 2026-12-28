import qrcode from "qrcode-generator";

/**
 * A QR code as terminal text, two modules to a character. Light modules are drawn (as on a dark terminal);
 * with `color` the black and white are set too, so the terminal's theme does not matter.
 */
export function qrText(text: string, color = false): string {
  const qr = qrcode(0, "L");
  qr.addData(text, "Byte");
  qr.make();
  const n = qr.getModuleCount();
  const edge = 4; // the quiet zone the standard asks for
  const light = (y: number, x: number) => y < 0 || x < 0 || y >= n || x >= n || !qr.isDark(y, x);
  let out = "";
  for (let y = -edge; y < n + edge; y += 2) {
    let line = "";
    for (let x = -edge; x < n + edge; x++) line += light(y, x) ? (light(y + 1, x) ? "█" : "▀") : light(y + 1, x) ? "▄" : " ";
    out += (color ? `\x1b[38;5;231;48;5;16m${line}\x1b[0m` : line) + "\n";
  }
  return out;
}
