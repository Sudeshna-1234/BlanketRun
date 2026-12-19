// ==========================================
// BLANKETRUN CONFIGURATION
// ==========================================

const CONFIG = {
  API_URL: "https://nbre7nz8x9.execute-api.ap-southeast-2.amazonaws.com/",

  COGNITO_DOMAIN: "https://ap-southeast-2yetd3wlij.auth.ap-southeast-2.amazoncognito.com",

  CLIENT_ID: "5ug2nmcgs04ilrieqqj9p3e4us",

  REDIRECT_URI: "https://blanketrun-f0a0mx.amplify.app/",

  LOGOUT_URI: "https://blanketrun-f0a0mx.amplify.app/"
};


// ==========================================
// BASIC HELPERS
// ==========================================

const $ = (id) => document.getElementById(id);

const toast = (message) => {
  const el = $("toast");
  if (!el) return;

  el.textContent = message;
  el.classList.add("show");

  setTimeout(() => el.classList.remove("show"), 3200);
};

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));

function getTokens() {
  try {
    return JSON.parse(sessionStorage.getItem("blanketrun_tokens") || "null");
  } catch {
    return null;
  }
}

function isLoggedIn() {
  const tokens = getTokens();
  return !!(tokens && tokens.access_token);
}


// ==========================================
// API CONNECTION
// ==========================================

async function api(action, method = "POST", extra = {}) {

  const tokens = getTokens();

  if (!tokens || !tokens.access_token) {
    throw new Error("Please sign in first.");
  }

  const headers = {
    "Content-Type": "application/json",
    "Authorization": `Bearer ${tokens.access_token}`
  };

  const options = {
    method: "POST",
    headers,
    body: JSON.stringify({
      action,
      ...extra
    })
  };

  const response = await fetch(CONFIG.API_URL, options);

  let data;

  try {
    data = await response.json();
  } catch {
    throw new Error("Invalid response from server.");
  }

  if (response.status === 401) {
    throw new Error("Session expired or authentication failed. Please sign in again.");
  }

  if (response.status === 403) {
    throw new Error("You don't have permission to perform this action.");
  }

  if (!response.ok || data.success === false) {
    throw new Error(data.message || `Request failed (${response.status})`);
  }

  return data;
}


// ==========================================
// DASHBOARD DISPLAY
// ==========================================

function stat(id, value) {
  if ($(id)) $(id).textContent = value ?? 0;
}


function renderBundles(items = []) {

  $("bundle-count").textContent = `${items.length} bundles`;

  $("bundle-list").innerHTML = items.length
    ? items.map(b => {

      const id = b.bundleId || (b.sk || "").replace("BUNDLE#", "");
      const status = b.status || "available";

      return `
        <div class="bundle-row">
          <div>
            <strong>${esc(id)}</strong>
            <small>${esc(b.collectionPointName || b.collectionPoint || "Collection point")}</small>
            <span class="status ${esc(status)}">${esc(status.replace("_", " "))}</span>
          </div>

          <div class="bundle-qty">
            <b>${Number(b.blankets || 0)} blankets</b>
            ${Number(b.jackets || 0)} jackets
          </div>
        </div>
      `;

    }).join("")
    : `
      <div class="empty-state compact">
        <strong>No bundles found</strong>
        <p>Add donation bundles to your board to see them here.</p>
      </div>
    `;
}


function renderShelters(items = []) {

  $("shelter-list").innerHTML = items.length
    ? items.map(s => {

      const id = s.shelterId || (s.sk || "").replace("SHELTER#", "");

      return `
        <div class="need-row">
          ${s.urgent ? '<span class="urgent">URGENT</span>' : ""}
          <strong>${esc(s.name || s.shelterName || id)}</strong>
          <small>
            ${Number(s.needBlankets || 0)} blankets needed ·
            ${Number(s.needJackets || 0)} jackets needed
          </small>
        </div>
      `;

    }).join("")
    : `
      <div class="empty-state compact">
        <strong>No shelters found</strong>
        <p>Shelter records will appear here.</p>
      </div>
    `;
}


function renderActivity(items = []) {

  $("activity-list").innerHTML = items.length
    ? items.slice(0, 8).map(a => `
        <div class="activity-row">
          <i class="activity-dot"></i>
          <div>
            <strong>${esc((a.action || "Update").replaceAll("_", " "))}</strong>
            <small>
              ${esc(a.bundleId || a.shelterId || "BlanketRun")} ·
              ${esc(a.createdAt || a.timestamp || "")}
            </small>
          </div>
        </div>
      `).join("")
    : `
      <div class="empty-state compact">
        <strong>No activity yet</strong>
        <p>New actions will be listed here.</p>
      </div>
    `;
}


// ==========================================
// DASHBOARD REFRESH
// ==========================================

async function refresh() {

  if (!isLoggedIn()) {
    toast("Please sign in to access the dashboard.");
    return;
  }

  $("refresh-btn").textContent = "Loading…";

  try {

    const [board, stats, logs] = await Promise.all([
      api("getBoard"),
      api("getStats"),
      api("getActivityLogs")
    ]);

    const boardItems = board.items || board.board || board.data || [];

    const statsObj = stats.statistics || {};

    const shelters = boardItems.filter(x =>
      (x.sk || "").startsWith("SHELTER#")
    );

    const bundles = boardItems.filter(x =>
      (x.sk || "").startsWith("BUNDLE#")
    );

    stat("stat-total", statsObj.totalBundles);
    stat("stat-available", statsObj.availableBundles);
    stat("stat-delivered", statsObj.deliveredBundles);
    stat("stat-urgent", statsObj.urgentShelters);

    renderBundles(bundles);
    renderShelters(shelters);
    renderActivity(logs.logs || logs.activities || []);

    toast("Dashboard refreshed.");

  } catch (error) {

    toast(error.message);
    console.error(error);

  } finally {

    $("refresh-btn").textContent = "↻ Refresh data";

  }
}


// ==========================================
// SMART MATCHING
// ==========================================

async function findMatches() {

  if (!isLoggedIn()) {
    toast("Please sign in first.");
    return;
  }

  try {

    const data = await api("getMatches");

    const matches = data.recommendations || data.matches || [];

    $("match-results").innerHTML = matches.length
      ? matches.map(m => `
          <div class="match-item">
            <span>
              <b>${esc(m.bundleId || m.bundle?.bundleId || "Bundle")}</b>
              →
              ${esc(m.shelterName || m.shelterId || "Shelter")}
            </span>

            <span>${esc(m.reason || "Recommended allocation")}</span>
          </div>
        `).join("")
      : `<span class="muted">No matching recommendations returned.</span>`;

  } catch (error) {

    toast(error.message);

  }
}


// ==========================================
// COGNITO LOGIN WITH PKCE
// ==========================================

function randomString(n = 64) {

  const a = new Uint8Array(n);
  crypto.getRandomValues(a);

  return Array.from(a, b =>
    String.fromCharCode(b)
  ).join("");

}


function b64url(s) {

  return btoa(s)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/,"");

}


async function sha256(s) {

  return new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(s)
    )
  );

}


async function login() {

  const verifier = b64url(randomString(64));

  sessionStorage.setItem("pkce_verifier", verifier);

  const challenge = b64url(
    String.fromCharCode(...await sha256(verifier))
  );

  const url = new URL(
    CONFIG.COGNITO_DOMAIN + "/oauth2/authorize"
  );

  url.search = new URLSearchParams({

    client_id: CONFIG.CLIENT_ID,

    response_type: "code",

    scope: "openid email profile",

    redirect_uri: CONFIG.REDIRECT_URI,

    code_challenge_method: "S256",

    code_challenge: challenge

  });

  location.href = url.toString();

}


// ==========================================
// COGNITO CALLBACK
// ==========================================

async function handleCallback() {

  const params = new URLSearchParams(location.search);

  const code = params.get("code");

  if (!code) return;

  const verifier = sessionStorage.getItem("pkce_verifier");

  try {

    const response = await fetch(
      CONFIG.COGNITO_DOMAIN + "/oauth2/token",
      {
        method: "POST",

        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        },

        body: new URLSearchParams({

          grant_type: "authorization_code",

          client_id: CONFIG.CLIENT_ID,

          code,

          redirect_uri: CONFIG.REDIRECT_URI,

          code_verifier: verifier || ""

        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      throw new Error(
        data.error_description || data.error || "Login failed"
      );
    }

    sessionStorage.setItem(
      "blanketrun_tokens",
      JSON.stringify(data)
    );

    sessionStorage.removeItem("pkce_verifier");

    history.replaceState(
      {},
      document.title,
      CONFIG.REDIRECT_URI
    );

    updateAuthUI();

    toast("Signed in successfully.");

    await refresh();

  } catch (error) {

    toast(error.message);
    console.error(error);

  }

}


// ==========================================
// AUTH UI
// ==========================================

function updateAuthUI() {

  const loggedIn = isLoggedIn();

  $("login-btn").classList.toggle("hidden", loggedIn);

  $("logout-btn").classList.toggle("hidden", !loggedIn);

  $("user-label").textContent = loggedIn
    ? "Signed-in user"
    : "Guest";

  $("auth-status").textContent = loggedIn
    ? "Cognito session active"
    : "Not signed in";

}


// ==========================================
// LOGOUT
// ==========================================

function logout() {

  sessionStorage.removeItem("blanketrun_tokens");

  sessionStorage.removeItem("pkce_verifier");

  const url = new URL(
    CONFIG.COGNITO_DOMAIN + "/logout"
  );

  url.search = new URLSearchParams({

    client_id: CONFIG.CLIENT_ID,

    logout_uri: CONFIG.LOGOUT_URI

  });

  location.href = url.toString();

}


// ==========================================
// EVENT LISTENERS
// ==========================================

$("refresh-btn").addEventListener("click", refresh);

$("match-btn").addEventListener("click", findMatches);

$("login-btn").addEventListener("click", login);

$("logout-btn").addEventListener("click", logout);


// ==========================================
// INITIALIZATION
// ==========================================

updateAuthUI();

handleCallback().then(() => {
  if (isLoggedIn() && !location.search.includes("code=")) {
    // Existing authenticated session
    refresh();
  }
});
