// The directory page provides app, CATS, L and back().
let turnstileLoader;
function plainLabel(escaped) {
  const element = document.createElement("textarea");
  element.innerHTML = escaped;
  return element.value;
}
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!turnstileLoader) turnstileLoader = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.onload = () => resolve(window.turnstile);
    script.onerror = () => { turnstileLoader = null; reject(new Error("Verification unavailable")); };
    document.head.appendChild(script);
  });
  return turnstileLoader;
}

function renderSuggestion() {
  app.innerHTML = [
    '<a class="nav" href="#home"><span aria-hidden="true">‹</span>Home</a>',
    '<h1 class="ttl">Suggest a contact</h1>',
    '<p class="sm">Share a local business or service. We will check it before publishing.</p>',
    '<form id="suggest-form" class="list" style="gap:16px">',
    '<label class="fld">Business name<input name="name" required maxlength="120" autocomplete="organization"></label>',
    '<label class="fld">Category<select name="category" required><option value="">Choose a category</option></select></label>',
    '<label class="fld" id="sub-field" hidden>Subcategory<select name="subcategory"><option value="">Choose a subcategory</option></select></label>',
    '<label class="fld">Phone number<input name="phone" type="tel" placeholder="+91" required maxlength="30" autocomplete="tel"></label>',
    '<label class="fld">Area<input name="zone" required maxlength="80" placeholder="Area in Mattool"></label>',
    '<label class="fld">Street number (optional)<input name="street" maxlength="80"></label>',
    '<label class="fld">Location (optional)<input name="address" maxlength="300"></label>',
    '<label class="card opt"><input name="permission" type="checkbox" required> The business has agreed to share this number publicly.</label>',
    '<div id="suggest-challenge"></div>',
    '<p id="suggest-error" class="err" role="alert"></p>',
    '<button class="btn" type="submit" disabled>Submit</button>',
    '</form>'
  ].join("");
  const form = document.getElementById("suggest-form");
  const category = form.elements.category, subcategory = form.elements.subcategory;
  const subField = document.getElementById("sub-field");
  const error = document.getElementById("suggest-error");
  const button = form.querySelector("button");
  let token = "", widget;
  for (const cat of CATS) category.add(new Option(plainLabel(cat.n), cat.id));
  function updateSubs() {
    const cat = CATS.find(c => c.id === category.value);
    const subs = cat ? cat.subs : [];
    subcategory.replaceChildren(new Option("Choose a subcategory", ""));
    for (const id of subs) subcategory.add(new Option(plainLabel(L[id][0]), id));
    subField.hidden = !subs.length;
    subField.style.display = subs.length ? "" : "none";
    subcategory.required = !!subs.length;
  }
  updateSubs();
  category.addEventListener("change", updateSubs);
  (async () => {
    try {
      const response = await fetch("/api/config");
      if (!response.ok) throw new Error();
      const config = await response.json();
      const turnstile = await loadTurnstile();
      if (!form.isConnected) return;
      widget = turnstile.render("#suggest-challenge", {
        sitekey: config.turnstileSiteKey, action: "suggest",
        callback: value => { token = value; button.disabled = false; },
        "expired-callback": () => { token = ""; button.disabled = true; },
        "error-callback": () => { token = ""; button.disabled = true; error.textContent = "Verification could not load. Refresh and try again."; }
      });
    } catch {
      if (form.isConnected) error.textContent = "Suggestions are temporarily unavailable. Please try again later.";
    }
  })();
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!form.reportValidity() || !token) return;
    button.disabled = true;
    error.textContent = "";
    const fields = new FormData(form);
    const payload = {
      name: fields.get("name"), category: fields.get("category"),
      subcategory: fields.get("subcategory"), phone: fields.get("phone"),
      zone: fields.get("zone"), street: fields.get("street"), address: fields.get("address"),
      permission: fields.get("permission") === "on", turnstileToken: token
    };
    try {
      const response = await fetch("/api/suggestions", {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(payload)
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "Could not save your suggestion.");
      if (form.isConnected) location.hash = "suggest-sent";
    } catch (problem) {
      if (!form.isConnected) return;
      error.textContent = problem.message || "Could not save your suggestion. Please try again.";
      token = "";
      if (widget !== undefined && window.turnstile) window.turnstile.reset(widget);
    }
  });
}

function suggestionThanks() {
  app.innerHTML = '<h1 class="ttl">Thank you!</h1><p class="sm">Your suggestion was sent for review.</p><a class="btn" href="#home">Back to Home</a><a class="btn2" href="#suggest">Suggest another</a>';
}
