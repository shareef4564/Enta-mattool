// Uses the existing Turnstile loader in suggestions.js.
function renderReport(contact) {
  app.innerHTML = `
    <a class="nav" id="report-back"><span aria-hidden="true">‹</span><span id="report-back-name"></span></a>
    <h1 class="ttl">Report wrong number</h1>
    <div class="card row" style="padding:12px 16px"><div><p class="nm" id="report-name"></p><p class="xs" id="report-phone"></p></div></div>
    <form id="report-form" class="list" style="gap:16px">
      <h2 class="hd">What is wrong?</h2>
      <div class="list" id="report-options"></div>
      <label class="fld">Note (optional)<textarea name="note" maxlength="500" placeholder="Add the correct number if you know it"></textarea></label>
      <div id="report-challenge"></div>
      <p id="report-error" class="err" role="alert"></p>
      <button class="btn" type="submit" disabled>Send report</button>
    </form>`;
  document.getElementById("report-back").href = "#contact-" + contact.id;
  document.getElementById("report-back-name").textContent = contact.name;
  document.getElementById("report-name").textContent = contact.name;
  document.getElementById("report-phone").textContent = contact.phone || "Phone unavailable";
  const options = document.getElementById("report-options");
  ["Number not working", "Wrong person or service", "Business closed", "Something else"].forEach((reason, index) => {
    const label = document.createElement("label");
    label.className = "card opt";
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "reason";
    input.value = reason;
    input.checked = index === 0;
    label.append(input, document.createTextNode(reason));
    options.append(label);
  });
  const form = document.getElementById("report-form");
  const button = form.querySelector("button");
  const error = document.getElementById("report-error");
  let token = "", widget;
  (async () => {
    try {
      const response = await fetch("/api/config");
      if (!response.ok) throw new Error();
      const config = await response.json();
      const turnstile = await loadTurnstile();
      if (!form.isConnected) return;
      widget = turnstile.render("#report-challenge", {
        sitekey: config.turnstileSiteKey, action: "report",
        callback: value => { token = value; button.disabled = false; },
        "expired-callback": () => { token = ""; button.disabled = true; },
        "error-callback": () => { token = ""; button.disabled = true; error.textContent = "Verification could not load. Refresh and try again."; }
      });
    } catch {
      if (form.isConnected) error.textContent = "Reports are temporarily unavailable. Please try again later.";
    }
  })();
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!token || !form.reportValidity()) return;
    button.disabled = true;
    error.textContent = "";
    const fields = new FormData(form);
    try {
      const response = await fetch("/api/reports", {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({contactId: contact.id, reason: fields.get("reason"), note: fields.get("note"), turnstileToken: token})
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "Could not save your report.");
      if (form.isConnected) location.hash = "report-sent";
    } catch (problem) {
      if (!form.isConnected) return;
      error.textContent = problem.message || "Could not save your report. Please try again.";
      token = "";
      button.disabled = true;
      if (widget !== undefined && window.turnstile) window.turnstile.reset(widget);
    }
  });
}
function reportThanks() {
  app.innerHTML = '<div class="login"><div class="tick" aria-hidden="true">&#10003;</div><h1 class="ttl">Thank you!</h1><p class="sm">Your report was sent for review.</p><a class="btn" href="#home">Back to Home</a></div>';
}
