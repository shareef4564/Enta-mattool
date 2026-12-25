const encoder = new TextEncoder();
const tokenCache = new Map();
const READ_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
const WRITE_SCOPE = "https://www.googleapis.com/auth/spreadsheets";

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function accessToken(env, scope = READ_SCOPE) {
  const cached = tokenCache.get(scope);
  if (cached && cached.expires > Date.now() + 60000) return cached.value;
  const account = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(encoder.encode(JSON.stringify({alg: "RS256", typ: "JWT"})));
  const claims = base64url(encoder.encode(JSON.stringify({
    iss: account.client_email,
    scope,
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600
  })));
  const der = Uint8Array.from(atob(account.private_key.replace(/-----[^-]+-----|\s/g, "")), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, {name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"}, false, ["sign"]);
  const unsigned = header + "." + claims;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(unsigned));
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: unsigned + "." + base64url(new Uint8Array(signature))})
  });
  if (!response.ok) throw new Error("Google authentication failed");
  const result = await response.json();
  tokenCache.set(scope, {value: result.access_token, expires: Date.now() + Number(result.expires_in) * 1000});
  return result.access_token;
}

function records(range) {
  const [headers = [], ...rows] = range.values || [];
  return rows.map(row => Object.fromEntries(headers.map((h, i) => [String(h).trim(), String(row[i] ?? "").trim()])));
}
const validId = s => typeof s === "string" && /^[a-zA-Z0-9_-]+$/.test(s);
const order = (a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0);
// Serve only logo files stored in the app's public/logos folder.
const logoPath = s => typeof s === "string" && /^\/logos\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.(?:png|jpe?g|webp|gif|avif)$/i.test(s) ? s : "";
const phone = s => /^\+\d{7,15}$/.test(s) ? s : "";

async function directory(env) {
  const token = await accessToken(env);
  const url = new URL("https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(env.GOOGLE_SHEET_ID) + "/values:batchGet");
  for (const range of ["Contacts", "Categories", "Subcategories"]) url.searchParams.append("ranges", range);
  url.searchParams.set("valueRenderOption", "FORMATTED_VALUE");
  const response = await fetch(url, {headers: {Authorization: "Bearer " + token}});
  if (!response.ok) throw new Error("Google Sheets read failed");
  const {valueRanges} = await response.json();
  const categories = records(valueRanges[1]).filter(c => validId(c.category_id) && c.name).sort(order)
    .map(c => ({id: c.category_id, name: c.name}));
  const subcategories = records(valueRanges[2]).filter(s => validId(s.subcategory_id) && s.name).sort(order)
    .map(s => ({id: s.subcategory_id, category: s.category_id, name: s.name}));
  const categoryIds = new Set(categories.map(c => c.id));
  const contacts = records(valueRanges[0]).filter(c => String(c.published).toLowerCase() === "true" && validId(c.id) && c.name && categoryIds.has(c.category))
    .map(c => ({
      id: c.id, category: c.category,
      subcategory: subcategories.some(s => s.id === c.subcategory && s.category === c.category) ? c.subcategory : "",
      name: c.name, image_url: logoPath(c.image_url), phone: phone(c.phone_number), whatsapp: phone(c.whatsapp),
      street: c.street_number, zone: c.zone, address: c.address, hours: c.hours, days: c.working_days
    }));
  return {categories, subcategories, contacts};
}

const json = (body, status = 200) => Response.json(body, {status, headers: {"Cache-Control": "no-store"}});

async function smallJson(request) {
  if (!request.body) throw new Error("Empty body");
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 8192) { await reader.cancel(); throw new Error("Body too large"); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function suggestContact(request, env, url) {
  if (request.method !== "POST") return json({error: "Method not allowed"}, 405);
  if (request.headers.get("Origin") !== url.origin ||
      !request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))
    return json({error: "Invalid request"}, 403);
  if (!env.SUGGESTIONS_SHEET_ID || !env.TURNSTILE_SECRET_KEY || !env.TURNSTILE_SITE_KEY)
    return json({error: "Suggestions are temporarily unavailable"}, 503);
  let body;
  try { body = await smallJson(request); } catch { return json({error: "Invalid request"}, 400); }
  if (!body || typeof body !== "object") return json({error: "Invalid request"}, 400);
  const clean = (value, max) => typeof value === "string" ? value.trim().replace(/[\x00-\x1f\x7f]/g, " ").slice(0, max) : "";
  const name = clean(body.name, 120), category = clean(body.category, 80);
  const subcategory = clean(body.subcategory, 80), zone = clean(body.zone, 80);
  const street = clean(body.street, 80), address = clean(body.address, 300);
  let number = clean(body.phone, 30).replace(/[ ()-]/g, "");
  if (/^\d{10}$/.test(number)) number = "+91" + number;
  const token = clean(body.turnstileToken, 2048);
  if (!name || !validId(category) || !zone || !/^\+\d{7,15}$/.test(number) ||
      body.permission !== true || !token)
    return json({error: "Check the required fields and verification."}, 400);
  try {
    const check = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST", body: new URLSearchParams({secret: env.TURNSTILE_SECRET_KEY, response: token})
    });
    const verified = await check.json();
    if (!check.ok || !verified.success || verified.hostname !== url.hostname || verified.action !== "suggest")
      return json({error: "Please complete the verification again."}, 400);
    const data = await directory(env);
    if (!data.categories.some(c => c.id === category)) return json({error: "Choose a valid category."}, 400);
    const subs = data.subcategories.filter(s => s.category === category);
    if ((subs.length && !subs.some(s => s.id === subcategory)) || (!subs.length && subcategory))
      return json({error: "Choose a matching subcategory."}, 400);
    const access = await accessToken(env, WRITE_SCOPE);
    const range = encodeURIComponent("'App Suggestions'!A:K");
    const endpoint = "https://sheets.googleapis.com/v4/spreadsheets/" +
      encodeURIComponent(env.SUGGESTIONS_SHEET_ID) + "/values/" + range +
      ":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS";
    const result = await fetch(endpoint, {
      method: "POST", headers: {Authorization: "Bearer " + access, "Content-Type": "application/json"},
      body: JSON.stringify({values: [[new Date().toISOString(), crypto.randomUUID(), "Pending",
        category, subcategory, name, number, zone, street, address, "Yes"]]})
    });
    if (!result.ok) throw new Error("Sheet write failed");
    return json({ok: true}, 201);
  } catch {
    return json({error: "Could not save your suggestion. Please try again."}, 503);
  }
}


const REPORT_REASONS = new Set([
  "Number not working", "Wrong person or service", "Business closed", "Something else"
]);

async function reportContact(request, env, url) {
  if (request.method !== "POST") return json({error: "Method not allowed"}, 405);
  if (request.headers.get("Origin") !== url.origin ||
      !request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))
    return json({error: "Invalid request"}, 403);
  if (!env.REPORTS_SHEET_ID || !env.TURNSTILE_SECRET_KEY || !env.TURNSTILE_SITE_KEY)
    return json({error: "Reports are temporarily unavailable."}, 503);
  let body;
  try { body = await smallJson(request); } catch { return json({error: "Invalid request"}, 400); }
  if (!body || typeof body !== "object") return json({error: "Invalid request"}, 400);
  const clean = (v, n) => typeof v === "string" ? v.trim().replace(/[\x00-\x1f\x7f]/g, " ").slice(0, n) : "";
  const id = clean(body.contactId, 120), reason = clean(body.reason, 80);
  const note = clean(body.note, 500), token = clean(body.turnstileToken, 2048);
  if (!validId(id) || !REPORT_REASONS.has(reason) || !token)
    return json({error: "Check the report details and verification."}, 400);
  try {
    const check = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST", body: new URLSearchParams({secret: env.TURNSTILE_SECRET_KEY, response: token})
    });
    const verified = await check.json();
    if (!check.ok || !verified.success || verified.hostname !== url.hostname || verified.action !== "report")
      return json({error: "Please complete the verification again."}, 400);
    const data = await directory(env);
    const contact = data.contacts.find(c => c.id === id);
    if (!contact) return json({error: "This contact is no longer available."}, 404);
    const access = await accessToken(env, WRITE_SCOPE);
    const range = encodeURIComponent("'Wrong Number Reports'!A:H");
    const endpoint = "https://sheets.googleapis.com/v4/spreadsheets/" +
      encodeURIComponent(env.REPORTS_SHEET_ID) + "/values/" + range +
      ":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS";
    const result = await fetch(endpoint, {
      method: "POST", headers: {Authorization: "Bearer " + access, "Content-Type": "application/json"},
      body: JSON.stringify({values: [[new Date().toISOString(), crypto.randomUUID(), contact.id,
        contact.name, contact.phone, reason, note, "Pending"]]})
    });
    if (!result.ok) throw new Error("Sheet write failed");
    return json({ok: true}, 201);
  } catch {
    return json({error: "Could not save your report. Please try again."}, 503);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/config" && request.method === "GET")
      return env.TURNSTILE_SITE_KEY ? json({turnstileSiteKey: env.TURNSTILE_SITE_KEY}) :
        json({error: "Suggestions are temporarily unavailable"}, 503);
    if (url.pathname === "/api/reports") return reportContact(request, env, url);
    if (url.pathname === "/api/suggestions") return suggestContact(request, env, url);
    if (url.pathname === "/api/contacts") {
      if (request.method !== "GET") return new Response("Method not allowed", {status: 405});
      const cacheKey = new Request(url.origin + "/api/contacts");
      const cached = await caches.default.match(cacheKey);
      if (cached) return cached;
      try {
        const data = await directory(env);
        const response = Response.json(data, {headers: {"Cache-Control": "public, max-age=60"}});
        ctx.waitUntil(caches.default.put(cacheKey, response.clone()));
        return response;
      } catch {
        return Response.json({error: "Directory temporarily unavailable"}, {status: 503, headers: {"Cache-Control": "no-store"}});
      }
    }
    if (url.pathname.startsWith("/api/")) return new Response("Not found", {status: 404});
    return env.ASSETS.fetch(request);
  }
};
