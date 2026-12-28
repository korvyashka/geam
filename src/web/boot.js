// Monaco's loader and its workers; a file of its own because the page's policy allows no inline script.
require.config({ paths: { vs: "/vs" } });
(() => {
  const setup = "self.MonacoEnvironment={baseUrl:'" + location.origin + "/'};";
  const main = location.origin + "/vs/base/worker/workerMain.js";
  // Monaco starts workers late (the first diff) and stops idle ones: their code is here by then, network or not
  let kept = "";
  fetch(main)
    .then((r) => (r.ok ? r.text() : Promise.reject()))
    .then((code) => (kept = URL.createObjectURL(new Blob([setup, code], { type: "text/javascript" }))))
    .catch(() => {});
  window.MonacoEnvironment = {
    getWorkerUrl: () => kept || "data:text/javascript;charset=utf-8," + encodeURIComponent(setup + "importScripts('" + main + "');"),
  };
})();
