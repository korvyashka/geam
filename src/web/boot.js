// Monaco's loader and its workers; a file of its own because the page's policy allows no inline script.
require.config({ paths: { vs: "/vs" } });
window.MonacoEnvironment = {
  getWorkerUrl: () =>
    "data:text/javascript;charset=utf-8," +
    encodeURIComponent(
      "self.MonacoEnvironment={baseUrl:'" + location.origin + "/'};importScripts('" + location.origin + "/vs/base/worker/workerMain.js');",
    ),
};
