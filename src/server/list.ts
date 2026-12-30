// The list server of a state folder, in its container (geam-list-<key>, bin/geam): this machine's own list (desk.ts) and
// the phone's (hub.ts), each on a port of its own, so what one lets in never opens the other. The phone's is published
// only while phone access is on, and answers nobody without its address in /state.
import { startDesk } from "./desk";
import { startHub } from "./hub";

// on the docker network it shares with the reviews' containers
const both = { host: "0.0.0.0", reviews: "/reviews", at: (key: string) => `geam-${key}:7777` };
startDesk({ ...both, port: 7777, windowOpen: Boolean(process.env.GEAM_WINDOW_OPEN) });
startHub({ ...both, port: 7778, stateDir: "/state" });
console.log("geam: the list of open reviews on :7777, the phone's on :7778");
