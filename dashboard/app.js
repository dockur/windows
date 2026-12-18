(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const controls = [
    {id:"cpu", value:"cpuValue", metric:"cpuMetric", format:v=>v+" cores"},
    {id:"ram", value:"ramValue", metric:"ramMetric", format:v=>v+" GB"},
    {id:"disk", value:"diskValue", metric:"diskMetric", format:v=>v+" GB"}
  ];
  controls.forEach(item => {
    const input = $(item.id);
    if (!input) return;
    input.addEventListener("input", () => {
      const value = item.format(input.value);
      $(item.value).textContent = value;
      $(item.metric).textContent = value;
    });
  });
  const save = $("savePreview");
  if (save) save.addEventListener("click", () => {
    $("saveMessage").textContent = "Preview updated in this page only. Apply resource values in .env, then recreate the VM container.";
  });
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    window.addEventListener("load", () => navigator.serviceWorker.register("/service-worker.js").catch(() => {}));
  }
})();
