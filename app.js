// ============================================
// BLANKETRUN — FRONTEND / BACKEND CONNECTION
// ============================================

const CONFIG = {
  API_URL: "https://nbre7nz8x9.execute-api.ap-southeast-2.amazonaws.com/",
  COGNITO_DOMAIN: "https://ap-southeast-2yetd3wlij.auth.ap-southeast-2.amazoncognito.com",
  CLIENT_ID: "5ug2nmcgs04ilrieqqj9p3e4us",
  REDIRECT_URI: "https://blanketrun-f0a0mx.amplify.app/",
  LOGOUT_URI: "https://blanketrun-f0a0mx.amplify.app/"
};

const $ = id => document.getElementById(id);

let currentProfile = null;
let boardData = {
  points: [],
  shelters: [],
  bundles: []
};

// ============================================
// HELPERS
// ============================================

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function toast(message) {
  const element = $("toast");
  if (!element) return;

  element.textContent = message;
  element.classList.add("show");

  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    element.classList.remove("show");
  }, 3500);
}

function setText(id, value) {
  const element = $(id);
  if (element) element.textContent = value ?? "—";
}

function getRole() {
  return currentProfile?.role || "";
}

function isAdmin() {
  return getRole() === "admin";
}

function isVolunteer() {
  return getRole() === "volunteer";
}

// ============================================
// COGNITO PKCE AUTHENTICATION
// ============================================

function randomString(length = 64) {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";

  const values = crypto.getRandomValues(new Uint8Array(length));

  return Array.from(values, value =>
    chars[value % chars.length]
  ).join("");
}

async function sha256(value) {
  const data = new TextEncoder().encode(value);
  return crypto.subtle.digest("SHA-256", data);
}

function base64URL(buffer) {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

async function login() {
  const verifier = randomString(64);
  const challenge = base64URL(await sha256(verifier));
  const state = randomString(32);

  sessionStorage.setItem("pkce_verifier", verifier);
  sessionStorage.setItem("oauth_state", state);

  const params = new URLSearchParams({
    response_type: "code",
    client_id: CONFIG.CLIENT_ID,
    redirect_uri: CONFIG.REDIRECT_URI,
    scope: "openid email profile",
    code_challenge_method: "S256",
    code_challenge: challenge,
    state
  });

  window.location.href =
    `${CONFIG.COGNITO_DOMAIN}/oauth2/authorize?${params}`;
}

async function handleCallback() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");

  if (!code) return;

  const returnedState = params.get("state");
  const savedState = sessionStorage.getItem("oauth_state");

  if (!returnedState || returnedState !== savedState) {
    throw new Error("Login security check failed. Please sign in again.");
  }

  const verifier = sessionStorage.getItem("pkce_verifier");

  if (!verifier) {
    throw new Error("Login session expired. Please sign in again.");
  }

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: CONFIG.CLIENT_ID,
    code,
    redirect_uri: CONFIG.REDIRECT_URI,
    code_verifier: verifier
  });

  const response = await fetch(
    `${CONFIG.COGNITO_DOMAIN}/oauth2/token`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body
    }
  );

  const tokens = await response.json();

  if (!response.ok || !tokens.access_token) {
    throw new Error(tokens.error_description || "Login failed.");
  }

  localStorage.setItem("access_token", tokens.access_token);

  if (tokens.id_token) {
    localStorage.setItem("id_token", tokens.id_token);
  }

  sessionStorage.removeItem("pkce_verifier");
  sessionStorage.removeItem("oauth_state");

  window.history.replaceState({}, document.title, "/");
}

function logout() {
  localStorage.removeItem("access_token");
  localStorage.removeItem("id_token");

  currentProfile = null;

  const params = new URLSearchParams({
    client_id: CONFIG.CLIENT_ID,
    logout_uri: CONFIG.LOGOUT_URI
  });

  window.location.href =
    `${CONFIG.COGNITO_DOMAIN}/logout?${params}`;
}

// ============================================
// API CONNECTION
// ============================================

async function api(action, method = "POST", extra = {}) {
  const token = localStorage.getItem("access_token");

  if (!token) {
    throw new Error("Please sign in first.");
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json"
  };

  let url = CONFIG.API_URL;
  const options = {
    method,
    headers
  };

  if (method === "GET") {
    const params = new URLSearchParams({
      action,
      ...Object.fromEntries(
        Object.entries(extra).map(([key, value]) => [
          key,
          String(value)
        ])
      )
    });

    url += `?${params}`;
  } else {
    options.body = JSON.stringify({
      action,
      ...extra
    });
  }

  let response;

  try {
    response = await fetch(url, options);
  } catch (error) {
    console.error("API network error:", error);

    throw new Error(
      "Cannot connect to the API. Check the AWS API Gateway CORS configuration."
    );
  }

  let result;

  try {
    result = await response.json();
  } catch {
    throw new Error("The API returned an invalid response.");
  }

  if (!response.ok || result.success === false) {
    throw new Error(
      result.message || `API request failed (${response.status}).`
    );
  }

  return result;
}

// ============================================
// PROFILE AND ACCOUNT STATUS
// ============================================

async function loadProfile() {
  const result = await api("getMyProfile");

  if (!result.registered) {
    currentProfile = null;
    showAccessRequest();
    return false;
  }

  currentProfile = result.profile;

  if (currentProfile.status !== "active") {
    showPendingStatus();
    return false;
  }

  return true;
}

function showAccessRequest() {
  const area = getWorkspace();

  area.innerHTML = `
    <div class="panel">
      <div class="eyebrow">JOIN BLANKETRUN</div>
      <h2>Request account access</h2>
      <p class="panel-sub">
        Select the role you want to register for.
        An administrator must approve your request.
      </p>

      <form id="access-form" class="action-form">
        <label>Your name
          <input name="name" required placeholder="Enter your name">
        </label>

        <label>Requested role
          <select name="requestedRole" required>
            <option value="volunteer">Volunteer</option>
            <option value="shelter">Shelter</option>
            <option value="collection_point">Collection point</option>
          </select>
        </label>

        <label>Shelter ID (for shelter accounts)
          <input name="shelterId" placeholder="Optional">
        </label>

        <label>Collection point ID (for collection point accounts)
          <input name="pointId" placeholder="Optional">
        </label>

        <button class="btn btn-orange" type="submit">
          Submit access request
        </button>
      </form>
    </div>
  `;

  $("access-form").addEventListener("submit", async event => {
    event.preventDefault();

    const form = new FormData(event.target);

    try {
      await api("requestAccess", "POST", {
        name: form.get("name"),
        requestedRole: form.get("requestedRole"),
        shelterId: form.get("shelterId"),
        pointId: form.get("pointId")
      });

      toast("Access request submitted successfully.");
      await refresh();
    } catch (error) {
      toast(error.message);
    }
  });
}

function showPendingStatus() {
  const area = getWorkspace();

  area.innerHTML = `
    <div class="panel">
      <div class="eyebrow">ACCOUNT STATUS</div>
      <h2>Your request is awaiting approval</h2>
      <p class="panel-sub">
        Your account has been registered. An administrator
        must activate it before you can use the dashboard.
      </p>
      <button class="btn btn-outline" id="check-profile">
        Check status again
      </button>
    </div>
  `;

  $("check-profile").addEventListener("click", refresh);
}

// ============================================
// DYNAMIC WORKSPACE
// ============================================

function getWorkspace() {
  let area = $("role-workspace");

  if (!area) {
    area = document.createElement("section");
    area.id = "role-workspace";

    const hero = document.querySelector(".hero");

    if (hero) {
      hero.insertAdjacentElement("afterend", area);
    } else {
      document.querySelector(".main")?.prepend(area);
    }
  }

  return area;
}

function renderRoleWorkspace() {
  const role = getRole();
  const area = getWorkspace();

  setText("user-label", currentProfile?.name || "BlanketRun user");
  setText("auth-status", role.replace("_", " "));

  if (role === "collection_point") {
    renderCollectionPointTools(area);
  } else if (role === "volunteer") {
    renderVolunteerTools(area);
  } else if (role === "shelter") {
    renderShelterTools(area);
  } else if (role === "admin") {
    renderAdminTools(area);
  } else {
    area.innerHTML = "";
  }
}

// ============================================
// COLLECTION POINT
// ============================================

function renderCollectionPointTools(area) {
  area.innerHTML = `
    <div class="panel">
      <div class="panel-heading">
        <div>
          <div class="eyebrow">COLLECTION POINT</div>
          <h2>Manage donations</h2>
        </div>
      </div>

      <div id="inventory-box">
        <p class="muted">Loading inventory...</p>
      </div>

      <form id="bundle-form" class="action-form">
        <h3>Create donation bundle</h3>

        <label>Blankets
          <input type="number" name="blankets" min="1" required>
        </label>

        <label>Jackets
          <input type="number" name="jackets" min="0" required>
        </label>

        <label>Notes
          <input name="notes" placeholder="Optional notes">
        </label>

        <button class="btn btn-orange">Create bundle</button>
      </form>
    </div>
  `;

  loadInventory();

  $("bundle-form").addEventListener("submit", async event => {
    event.preventDefault();

    const form = new FormData(event.target);

    try {
      await api("createBundle", "POST", {
        blankets: Number(form.get("blankets")),
        jackets: Number(form.get("jackets")),
        notes: form.get("notes")
      });

      toast("Donation bundle created.");
      event.target.reset();
      await refresh();
      await loadInventory();
    } catch (error) {
      toast(error.message);
    }
  });
}

async function loadInventory() {
  const box = $("inventory-box");
  if (!box) return;

  try {
    const result = await api("getPointInventory", "GET");

    const inventory = result.inventory || {};

    box.innerHTML = `
      <div class="stats-grid">
        <article class="stat-card">
          <span>Blankets available</span>
          <strong>${escapeHTML(inventory.blanketsAvailable ?? 0)}</strong>
        </article>
        <article class="stat-card">
          <span>Jackets available</span>
          <strong>${escapeHTML(inventory.jacketsAvailable ?? 0)}</strong>
        </article>
      </div>
    `;
  } catch (error) {
    box.innerHTML = `<p class="muted">${escapeHTML(error.message)}</p>`;
  }
}

// ============================================
// VOLUNTEER
// ============================================

function renderVolunteerTools(area) {
  area.innerHTML = `
    <div class="panel">
      <div class="eyebrow">VOLUNTEER WORKSPACE</div>
      <h2>Delivery actions</h2>
      <p class="panel-sub">
        Claim available bundles, collect them and confirm delivery.
      </p>

      <div id="volunteer-actions" class="action-form">
        <label>Bundle ID
          <input id="action-bundle-id" placeholder="Enter bundle ID">
        </label>

        <label>Shelter
          <select id="action-shelter-id">
            <option value="">Choose shelter</option>
          </select>
        </label>

        <button class="btn btn-orange" id="claim-action">
          Claim bundle
        </button>

        <button class="btn btn-outline" id="pickup-action">
          Mark picked up
        </button>

        <label>Handover code
          <input id="handover-code" placeholder="Enter handover code">
        </label>

        <button class="btn btn-dark" id="deliver-action">
          Confirm delivery
        </button>

        <button class="btn btn-outline" id="release-action">
          Release claim
        </button>
      </div>
    </div>
  `;

  const select = $("action-shelter-id");

  boardData.shelters.forEach(shelter => {
    const option = document.createElement("option");
    option.value = shelter.shelterId || shelter.id;
    option.textContent = shelter.name || option.value;
    select.appendChild(option);
  });

  $("claim-action").addEventListener("click", async () => {
    try {
      await api("claimBundle", "POST", {
        bundleId: $("action-bundle-id").value.trim(),
        shelterId: $("action-shelter-id").value
      });

      toast("Bundle claimed successfully.");
      await refresh();
    } catch (error) {
      toast(error.message);
    }
  });

  $("pickup-action").addEventListener("click", async () => {
    try {
      await api("markPickedUp", "POST", {
        bundleId: $("action-bundle-id").value.trim()
      });

      toast("Bundle marked as picked up.");
      await refresh();
    } catch (error) {
      toast(error.message);
    }
  });

  $("deliver-action").addEventListener("click", async () => {
    try {
      await api("markDelivered", "POST", {
        bundleId: $("action-bundle-id").value.trim(),
        handoverCode: $("handover-code").value.trim()
      });

      toast("Delivery confirmed successfully.");
      await refresh();
    } catch (error) {
      toast(error.message);
    }
  });

  $("release-action").addEventListener("click", async () => {
    try {
      await api("releaseClaim", "POST", {
        bundleId: $("action-bundle-id").value.trim()
      });

      toast("Claim released.");
      await refresh();
    } catch (error) {
      toast(error.message);
    }
  });
}

// ============================================
// SHELTER
// ============================================

function renderShelterTools(area) {
  area.innerHTML = `
    <div class="panel">
      <div class="eyebrow">SHELTER WORKSPACE</div>
      <h2>Update shelter requirements</h2>

      <form id="need-form" class="action-form">
        <label>Blankets required
          <input type="number" name="needBlankets" min="0" required>
        </label>

        <label>Jackets required
          <input type="number" name="needJackets" min="0" required>
        </label>

        <label>People
          <input type="number" name="people" min="0" required>
        </label>

        <label>
          <input type="checkbox" name="urgent">
          Mark as urgent
        </label>

        <button class="btn btn-orange">Update requirements</button>
      </form>
    </div>
  `;

  $("need-form").addEventListener("submit", async event => {
    event.preventDefault();

    const form = new FormData(event.target);

    try {
      await api("updateNeed", "POST", {
        needBlankets: Number(form.get("needBlankets")),
        needJackets: Number(form.get("needJackets")),
        people: Number(form.get("people")),
        urgent: form.get("urgent") === "on"
      });

      toast("Shelter requirements updated.");
      await refresh();
    } catch (error) {
      toast(error.message);
    }
  });
}

// ============================================
// ADMIN
// ============================================

function renderAdminTools(area) {
  area.innerHTML = `
    <div class="panel">
      <div class="eyebrow">ADMIN WORKSPACE</div>
      <h2>Support request management</h2>
      <button class="btn btn-outline" id="support-load">
        Load support requests
      </button>
      <div id="support-list"></div>
    </div>
  `;

  $("support-load").addEventListener("click", loadSupportRequests);
}

async function loadSupportRequests() {
  const box = $("support-list");

  try {
    const result = await api("getAllSupportRequests");

    const requests = result.requests || [];

    if (!requests.length) {
      box.innerHTML = `<p class="muted">No support requests found.</p>`;
      return;
    }

    box.innerHTML = requests.map(request => `
      <div class="need-row">
        <strong>${escapeHTML(request.subject || request.requestId)}</strong>
        <small>${escapeHTML(request.category || "")}</small>
        <p>${escapeHTML(request.description || "")}</p>
        <small>Status: ${escapeHTML(request.status || "Pending")}</small>
      </div>
    `).join("");

  } catch (error) {
    box.textContent = error.message;
  }
}

// ============================================
// DASHBOARD RENDERING
// ============================================

function renderBundles(bundles) {
  const container = $("bundle-list");
  if (!container) return;

  setText("bundle-count", `${bundles.length} bundles`);

  if (!bundles.length) {
    container.innerHTML = `
      <div class="empty-state">
        <strong>No bundles available</strong>
        <p>New donation bundles will appear here.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = bundles.map(bundle => {
    const id = bundle.bundleId || bundle.id;
    const status = bundle.status || "available";

    return `
      <div class="bundle-row">
        <div>
          <strong>${escapeHTML(id)}</strong>
          <small>
            ${escapeHTML(bundle.pointName || bundle.pointId || "Collection point")}
          </small>
          <span class="status ${escapeHTML(status)}">
            ${escapeHTML(status.replace("_", " "))}
          </span>
        </div>

        <div class="bundle-qty">
          <b>${escapeHTML(bundle.blankets ?? 0)} blankets</b>
          ${escapeHTML(bundle.jackets ?? 0)} jackets
        </div>
      </div>
    `;
  }).join("");
}

function renderShelters(shelters) {
  const container = $("shelter-list");
  if (!container) return;

  if (!shelters.length) {
    container.innerHTML = `
      <div class="empty-state compact">
        <strong>No shelter data</strong>
      </div>
    `;
    return;
  }

  container.innerHTML = shelters.map(shelter => `
    <div class="need-row">
      ${shelter.urgent ? '<span class="urgent">URGENT</span>' : ""}
      <strong>${escapeHTML(shelter.name || shelter.shelterId)}</strong>
      <small>${escapeHTML(shelter.area || "")}</small>
      <small>
        Blankets needed: ${escapeHTML(shelter.needBlankets ?? 0)}
        · Jackets needed: ${escapeHTML(shelter.needJackets ?? 0)}
      </small>
      <small>People: ${escapeHTML(shelter.people ?? 0)}</small>
    </div>
  `).join("");
}

function renderActivity(logs) {
  const container = $("activity-list");
  if (!container) return;

  if (!logs.length) {
    container.innerHTML = `
      <div class="empty-state compact">
        <strong>No recent activity</strong>
      </div>
    `;
    return;
  }

  container.innerHTML = logs.map(log => `
    <div class="activity-row">
      <span class="activity-dot"></span>
      <div>
        <strong>${escapeHTML(log.action || log.event || "Activity")}</strong>
        <small>
          ${escapeHTML(log.description || log.message || log.timestamp || "")}
        </small>
      </div>
    </div>
  `).join("");
}

// ============================================
// STATISTICS
// ============================================

function renderStats(statistics) {
  setText("stat-total", statistics.totalBundles ?? 0);
  setText("stat-available", statistics.availableBundles ?? 0);
  setText("stat-delivered", statistics.deliveredBundles ?? 0);
  setText("stat-urgent", statistics.urgentShelters ?? 0);
}

// ============================================
// SMART MATCHING
// ============================================

async function findMatches() {
  const container = $("match-results");

  try {
    if (!isAdmin() && !isVolunteer()) {
      throw new Error("Smart matching is available to admins and volunteers.");
    }

    container.innerHTML = `<span class="muted">Finding matches...</span>`;

    const result = await api("getMatches");

    const recommendations = result.recommendations || [];

    if (!recommendations.length) {
      container.innerHTML =
        `<span class="muted">No matching recommendations available.</span>`;
      return;
    }

    container.innerHTML = recommendations.map(item => `
      <div class="match-item">
        <div>
          <strong>${escapeHTML(item.bundleId)}</strong>
          <p>
            Recommended shelter:
            ${escapeHTML(item.recommendedShelter || item.shelterId)}
          </p>
          <small>${escapeHTML(item.priority || "")}</small>
        </div>

        <div>
          <strong>Score: ${escapeHTML(item.score ?? "—")}</strong>
          <p>
            ${escapeHTML(item.recommendedQuantities?.blankets ?? 0)}
            blankets ·
            ${escapeHTML(item.recommendedQuantities?.jackets ?? 0)}
            jackets
          </p>
        </div>
      </div>
    `).join("");

  } catch (error) {
    container.textContent = error.message;
  }
}

// ============================================
// MAIN REFRESH
// ============================================

async function refresh() {
  const token = localStorage.getItem("access_token");

  if (!token) {
    setText("user-label", "Guest volunteer");
    setText("auth-status", "Not signed in");

    $("login-btn")?.classList.remove("hidden");
    $("logout-btn")?.classList.add("hidden");

    return;
  }

  $("login-btn")?.classList.add("hidden");
  $("logout-btn")?.classList.remove("hidden");

  try {
    const active = await loadProfile();

    if (!active) return;

    renderRoleWorkspace();

    const board = await api("getBoard", "GET");

    // IMPORTANT:
    // Backend returns separate arrays, not board.items.
    boardData = {
      points: board.points || [],
      shelters: board.shelters || [],
      bundles: board.bundles || []
    };

    renderBundles(boardData.bundles);
    renderShelters(boardData.shelters);

    // Admin-only endpoints
    if (isAdmin()) {
      try {
        const stats = await api("getStats", "GET");
        renderStats(stats.statistics || {});
      } catch (error) {
        console.error("Statistics error:", error);
      }

      try {
        const activity = await api("getActivityLogs", "GET");
        renderActivity(activity.logs || []);
      } catch (error) {
        console.error("Activity error:", error);
      }
    } else {
      setText("stat-total", board.totalBundles ?? boardData.bundles.length);
      setText(
        "stat-available",
        boardData.bundles.filter(item => item.status === "available").length
      );
      setText(
        "stat-delivered",
        boardData.bundles.filter(item => item.status === "delivered").length
      );
      setText(
        "stat-urgent",
        boardData.shelters.filter(item => item.urgent).length
      );

      renderActivity([]);
    }

    toast("Dashboard updated.");

  } catch (error) {
    console.error("Dashboard error:", error);
    toast(error.message);
  }
}

// ============================================
// EVENT LISTENERS
// ============================================

$("login-btn")?.addEventListener("click", login);
$("logout-btn")?.addEventListener("click", logout);
$("refresh-btn")?.addEventListener("click", refresh);
$("match-btn")?.addEventListener("click", findMatches);

// ============================================
// START APPLICATION
// ============================================

async function startApp() {
  try {
    await handleCallback();
  } catch (error) {
    console.error(error);
    toast(error.message);
  }

  await refresh();
}

startApp();
