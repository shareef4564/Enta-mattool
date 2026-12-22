const encoder = new TextEncoder();
let tokenCache;

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function accessToken(env) {
  if (tokenCache && tokenCache.expires > Date.now() + 60000) return tokenCache.value;
  const account = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(encoder.encode(JSON.stringify({alg: "RS256", typ: "JWT"})));
  const claims = base64url(encoder.encode(JSON.stringify({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/spreadsheets.readonly",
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
  tokenCache = {value: result.access_token, expires: Date.now() + Number(result.expires_in) * 1000};
  return tokenCache.value;
}

function records(range) {
  const [headers = [], ...rows] = range.values || [];
  return rows.map(row => Object.fromEntries(headers.map((h, i) => [String(h).trim(), String(row[i] ?? "").trim()])));
}
const validId = s => typeof s === "string" && /^[a-zA-Z0-9_-]+$/.test(s);
const order = (a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0);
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
      name: c.name, phone: phone(c.phone_number), whatsapp: phone(c.whatsapp),
      street: c.street_number, zone: c.zone, address: c.address, hours: c.hours, days: c.working_days
    }));
  return {categories, subcategories, contacts};
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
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
