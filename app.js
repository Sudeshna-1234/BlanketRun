// BlanketRun frontend — Cognito PKCE + AWS API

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

function escapeHTML(v) {
  return String(v ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  }[c]));
}

function toast(message) {
  const el = $("toast");
  if (!el) return;

  el.textContent = message;
  el.classList.add("show");

  clearTimeout(toast.timer);

  toast.timer = setTimeout(
    () => el.classList.remove("show"),
    3500
  );
}

function setText(id, value) {
  if ($(id)) {
    $(id).textContent = value ?? "—";
  }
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


// ---------------- AUTHENTICATION ----------------

function randomString(n = 64) {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";

  const v = crypto.getRandomValues(new Uint8Array(n));

  return Array.from(v, x => chars[x % chars.length]).join("");
}

async function sha256(value) {
  return crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
}

function base64URL(buffer) {
  return btoa(
    String.fromCharCode(...new Uint8Array(buffer))
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

async function login() {

  const verifier = randomString();

  const challenge = base64URL(
    await sha256(verifier)
  );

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

  location.href =
    `${CONFIG.COGNITO_DOMAIN}/oauth2/authorize?${params}`;
}

async function handleCallback() {

  const params = new URLSearchParams(location.search);

  const code = params.get("code");

  if (!code) return;

  const state = params.get("state");

  if (
    !state ||
    state !== sessionStorage.getItem("oauth_state")
  ) {
    throw Error(
      "Login security check failed. Please sign in again."
    );
  }

  const verifier =
    sessionStorage.getItem("pkce_verifier");

  if (!verifier) {
    throw Error(
      "Login session expired. Please sign in again."
    );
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

  const result = await response.json();

  if (!response.ok || !result.access_token) {
    throw Error(
      result.error_description || "Login failed."
    );
  }

  localStorage.setItem(
    "access_token",
    result.access_token
  );

  if (result.id_token) {
    localStorage.setItem(
      "id_token",
      result.id_token
    );
  }

  sessionStorage.removeItem("pkce_verifier");
  sessionStorage.removeItem("oauth_state");

  history.replaceState(
    {},
    document.title,
    "/"
  );
}

function logout() {

  localStorage.removeItem("access_token");
  localStorage.removeItem("id_token");

  sessionStorage.removeItem("pkce_verifier");
  sessionStorage.removeItem("oauth_state");

  currentProfile = null;

  const params = new URLSearchParams({
    client_id: CONFIG.CLIENT_ID,
    logout_uri: CONFIG.LOGOUT_URI
  });

  location.href =
    `${CONFIG.COGNITO_DOMAIN}/logout?${params}`;
}


// ---------------- API CONNECTION ----------------

async function api(action, method = "POST", extra = {}) {

  const token = localStorage.getItem("access_token");

  if (!token) {
    throw Error("Please sign in first.");
  }

  const options = {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    }
  };

  let url = CONFIG.API_URL;

  if (method === "GET") {

    url += `?${new URLSearchParams({
      action,
      ...Object.fromEntries(
        Object.entries(extra).map(([key, value]) => [
          key,
          String(value)
        ])
      )
    })}`;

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

    console.error(error);

    throw Error(
      "Cannot connect to BlanketRun API. Please check your internet connection."
    );

  }

  let data;

  try {

    data = await response.json();

  } catch {

    throw Error(
      "The API returned an invalid response."
    );

  }

  if (!response.ok || data.success === false) {

    throw Error(
      data.message || `API request failed (${response.status}).`
    );

  }

  return data;
}


// ---------------- WORKSPACE ----------------

function getWorkspace() {

  let element = $("role-workspace");

  if (!element) {

    element = document.createElement("section");

    element.id = "role-workspace";

    $("activity")?.insertAdjacentElement(
      "afterend",
      element
    );

  }

  return element;
}


// ---------------- ACCESS REQUEST ----------------

function showAccessRequest() {

  const area = getWorkspace();

  area.innerHTML = `
    <div class="panel">

      <span class="eyebrow">JOIN BLANKETRUN</span>

      <h2>Request account access</h2>

      <p class="panel-sub">
        Choose the account type you need.
        An administrator must approve your request.
      </p>

      <form id="access-form" class="action-form">

        <label>
          Your name
          <input
            name="name"
            required
            maxlength="100"
            placeholder="Enter your name"
          >
        </label>

        <label>
          Requested role

          <select name="requestedRole">
            <option value="volunteer">Volunteer</option>
            <option value="shelter">Shelter</option>
            <option value="collection_point">Collection point</option>
          </select>
        </label>

        <label>
          Shelter ID (if applicable)
          <input
            name="shelterId"
            placeholder="Optional shelter ID"
          >
        </label>

        <label>
          Collection point ID (if applicable)
          <input
            name="pointId"
            placeholder="Optional collection point ID"
          >
        </label>

        <button class="btn btn-primary" type="submit">
          Submit access request
        </button>

      </form>

    </div>
  `;

  const form = $("access-form");

  form.addEventListener("submit", async event => {

    event.preventDefault();

    const button = form.querySelector(
      'button[type="submit"]'
    );

    button.disabled = true;

    const f = new FormData(form);

    const role = f.get("requestedRole");

    const payload = {
      name: String(f.get("name") || "").trim(),
      requestedRole: role
    };

    if (
      role === "shelter" &&
      String(f.get("shelterId") || "").trim()
    ) {
      payload.shelterId =
        String(f.get("shelterId")).trim();
    }

    if (
      role === "collection_point" &&
      String(f.get("pointId") || "").trim()
    ) {
      payload.pointId =
        String(f.get("pointId")).trim();
    }

    try {

      const result = await api(
        "requestAccess",
        "POST",
        payload
      );

      toast(
        result.message || "Access request submitted."
      );

      await loadProfile();

    } catch (error) {

      toast(error.message);

      button.disabled = false;

    }

  });

}


// ---------------- ACCOUNT STATUS ----------------

function showPendingStatus(profile = currentProfile) {

  const area = getWorkspace();

  const status = String(
    profile?.status || "pending"
  ).toLowerCase();

  if (status === "rejected") {

    area.innerHTML = `
      <div class="panel">

        <span class="eyebrow">ACCOUNT STATUS</span>

        <h2>Access request not approved</h2>

        <p class="panel-sub">
          ${escapeHTML(
            profile?.rejectionReason ||
            "Your request was rejected by an administrator. Please contact the BlanketRun administrator if you need clarification."
          )}
        </p>

        <button class="btn btn-outline" id="check-profile">
          Check status again
        </button>

      </div>
    `;

  } else {

    area.innerHTML = `
      <div class="panel">

        <span class="eyebrow">ACCOUNT STATUS</span>

        <h2>Your account is awaiting approval</h2>

        <p class="panel-sub">
          Requested role:
          ${escapeHTML(profile?.requestedRole || "Not specified")}.
          An administrator must activate your account before
          you can use the dashboard.
        </p>

        <button class="btn btn-outline" id="check-profile">
          Check status again
        </button>

      </div>
    `;

  }

  $("check-profile").onclick = async () => {

    const button = $("check-profile");

    button.disabled = true;
    button.textContent = "Checking…";

    try {

      await loadProfile();

      if (currentProfile?.status === "active") {
        await refresh();
      }

    } catch (error) {

      toast(error.message);

      button.disabled = false;
      button.textContent = "Check status again";

    }

  };

}

async function loadProfile() {

  const result = await api(
    "getMyProfile",
    "POST"
  );

  if (!result.registered) {

    currentProfile = null;

    showAccessRequest();

    return false;

  }

  currentProfile = result.profile || null;

  if (!currentProfile) {

    throw Error(
      "The API did not return your account profile. Please refresh."
    );

  }

  if (
    String(currentProfile.status || "").toLowerCase() !== "active"
  ) {

    showPendingStatus(currentProfile);

    return false;

  }

  return true;
}


// ---------------- ROLE WORKSPACE ROUTING ----------------

function renderRoleWorkspace() {

  const role = getRole();

  const area = getWorkspace();

  setText(
    "user-label",
    currentProfile?.name || "BlanketRun user"
  );

  setText(
    "auth-status",
    role.replaceAll("_", " ")
  );

  if (role === "collection_point") {
    renderCollectionPoint(area);
  }

  else if (role === "volunteer") {
    renderVolunteer(area);
  }

  else if (role === "shelter") {
    renderShelter(area);
  }

  else if (role === "admin") {
    renderAdmin(area);
  }

  else {
    area.innerHTML = "";
  }

}


// ---------------- INVENTORY ----------------

async function loadInventory() {

  const box = $("inventory-box");

  if (!box) return;

  try {

    const result = await api(
      "getPointInventory",
      "GET"
    );

    const inventory = result.inventory || {};

    box.innerHTML = `
      <div class="inventory-grid">

        <div class="inventory-tile">
          <small>Blankets available</small>
          <b>${escapeHTML(inventory.blanketsAvailable ?? 0)}</b>
        </div>

        <div class="inventory-tile">
          <small>Jackets available</small>
          <b>${escapeHTML(inventory.jacketsAvailable ?? 0)}</b>
        </div>

      </div>
    `;

  } catch (error) {

    box.innerHTML = `
      <p class="muted">
        ${escapeHTML(error.message)}
      </p>
    `;

  }

}


// ---------------- DASHBOARD RENDERING ----------------

function renderBundles(items) {

  const container = $("bundle-list");

  if (!container) return;

  setText(
    "bundle-count",
    `${items.length} bundles`
  );

  if (!items.length) {

    container.innerHTML = `
      <div class="empty-state">
        <strong>No bundles yet</strong>
        <p>New donation bundles will appear here.</p>
      </div>
    `;

    return;
  }

  container.innerHTML = items.map(bundle => {

    const id = bundle.bundleId || bundle.id;

    const status = bundle.status || "available";

    return `
      <article class="bundle-row">

        <div>

          <strong>${escapeHTML(id)}</strong>

          <small>
            ${escapeHTML(
              bundle.pointName ||
              bundle.pointId ||
              "Collection point"
            )}
          </small>

          <span class="status ${escapeHTML(status)}">
            ${escapeHTML(status.replaceAll("_", " "))}
          </span>

        </div>

        <div class="bundle-qty">

          <b>
            ${escapeHTML(bundle.blankets ?? 0)} blankets
          </b>

          ${escapeHTML(bundle.jackets ?? 0)} jackets

        </div>

      </article>
    `;

  }).join("");

}

function renderShelters(items) {

  const container = $("shelter-list");

  if (!container) return;

  if (!items.length) {

    container.innerHTML = `
      <div class="empty-state compact">
        No shelter data available.
      </div>
    `;

    return;
  }

  container.innerHTML = items.map(shelter => `

    <article class="need-row">

      ${shelter.urgent
        ? '<span class="urgent">URGENT PRIORITY</span>'
        : ""
      }

      <strong>
        ${escapeHTML(
          shelter.name ||
          shelter.shelterId ||
          shelter.id
        )}
      </strong>

      <small>${escapeHTML(shelter.area || "")}</small>

      <small>
        Blankets: ${escapeHTML(shelter.needBlankets ?? 0)}
        ·
        Jackets: ${escapeHTML(shelter.needJackets ?? 0)}
      </small>

      <small>
        People: ${escapeHTML(shelter.people ?? 0)}
      </small>

    </article>

  `).join("");

}


// ---------------- ACTIVITY ----------------

function activityActionLabel(value) {

  const labels = {
    bundle_created: "Donation bundle created",
    claim_bundle: "Bundle claimed",
    bundle_claimed: "Bundle claimed",
    mark_picked_up: "Bundle picked up",
    bundle_picked_up: "Bundle picked up",
    mark_delivered: "Bundle delivered",
    bundle_delivered: "Bundle delivered",
    release_claim: "Bundle claim released",
    claim_released: "Bundle claim released",
    update_need: "Shelter needs updated",
    shelter_need_updated: "Shelter needs updated",
    donation_recorded: "Donation recorded"
  };

  const key = String(value || "")
    .toLowerCase()
    .replace(/[\s-]+/g, "_");

  return labels[key] ||
    String(value || "Activity")
      .replaceAll("_", " ")
      .replace(/\b\w/g, ch => ch.toUpperCase());

}

function activityTime(item) {

  const raw =
    item.createdAt ||
    item.timestamp ||
    item.time;

  if (!raw) return "";

  let date;

  if (
    typeof raw === "number" ||
    /^\d+$/.test(String(raw))
  ) {

    date = new Date(
      Number(raw) < 1e12
        ? Number(raw) * 1000
        : Number(raw)
    );

  } else {

    date = new Date(raw);

  }

  return Number.isNaN(date.getTime())
    ? String(raw)
    : date.toLocaleString([], {
        dateStyle: "medium",
        timeStyle: "short"
      });

}

function renderActivity(items) {

  const container = $("activity-list");

  if (!container) return;

  const list = Array.isArray(items) ? items : [];

  if (!list.length) {

    container.innerHTML = `
      <div class="empty-state compact">
        No recent activity found for this account yet.
      </div>
    `;

    return;
  }

  container.innerHTML = list.map(item => {

    const actor =
      item.actorName ||
      item.name ||
      "A BlanketRun member";

    const role = item.actorRole
      ? String(item.actorRole).replaceAll("_", " ")
      : "";

    const bundle = item.bundleId
      ? ` · Bundle ${escapeHTML(item.bundleId)}`
      : "";

    const shelter = item.shelterId
      ? ` · Shelter ${escapeHTML(item.shelterId)}`
      : "";

    const details =
      typeof item.details === "string"
        ? item.details
        : (item.description || item.message || "");

    const meta = [
      role,
      activityTime(item)
    ].filter(Boolean).join(" · ");

    return `
      <article class="activity-row">

        <span class="activity-dot"></span>

        <div class="activity-copy">

          <strong>
            ${escapeHTML(
              activityActionLabel(item.action || item.event)
            )}
          </strong>

          <small>
            By ${escapeHTML(actor)}
            ${meta ? ` · ${escapeHTML(meta)}` : ""}
            ${bundle}
            ${shelter}
          </small>

          ${details
            ? `<small>${escapeHTML(details)}</small>`
            : ""
          }

        </div>

      </article>
    `;

  }).join("");

}

async function loadActivity() {

  const action = isAdmin()
    ? "getActivityLogs"
    : "getMyActivity";

  try {

    const result = await api(
      action,
      "GET",
      { limit: 50 }
    );

    renderActivity(
      result.logs ||
      result.activities ||
      []
    );

  } catch (error) {

    console.warn(
      "Activity feed:",
      error.message
    );

    const container = $("activity-list");

    if (container) {

      container.innerHTML = `
        <div class="empty-state compact">
          Activity could not be loaded:
          ${escapeHTML(error.message)}
        </div>
      `;

    }

  }

}


// ---------------- STATISTICS ----------------

function renderStats(stats) {

  setText(
    "stat-total",
    stats.totalBundles ?? 0
  );

  setText(
    "stat-available",
    stats.availableBundles ?? 0
  );

  setText(
    "stat-delivered",
    stats.deliveredBundles ?? 0
  );

  setText(
    "stat-urgent",
    stats.urgentShelters ?? 0
  );

}


// ---------------- SMART MATCHING ----------------

async function findMatches() {

  const container = $("match-results");

  if (!container) return;

  try {

    if (!isAdmin() && !isVolunteer()) {

      throw Error(
        "Smart matching is available to admins and volunteers."
      );

    }

    container.innerHTML = `
      <p class="muted">
        Finding the best matches…
      </p>
    `;

    const result = await api("getMatches");

    const items = result.recommendations || [];

    if (!items.length) {

      container.innerHTML = `
        <div class="empty-state">
          No matching recommendations available right now.
        </div>
      `;

      return;
    }

    container.innerHTML = items.map(item => `

      <article class="match-item">

        <div>

          <strong>
            ${escapeHTML(item.bundleId)}
          </strong>

          <p>
            Recommended shelter:
            ${escapeHTML(
              item.recommendedShelter ||
              item.shelterId
            )}
          </p>

          <small>
            ${escapeHTML(
              item.priority || "Suggested match"
            )}
          </small>

        </div>

        <div>

          <strong>
            Match score:
            ${escapeHTML(item.score ?? "—")}
          </strong>

          <p>
            ${escapeHTML(
              item.recommendedQuantities?.blankets ?? 0
            )} blankets
            ·
            ${escapeHTML(
              item.recommendedQuantities?.jackets ?? 0
            )} jackets
          </p>

        </div>

      </article>

    `).join("");

  } catch (error) {

    container.textContent = error.message;

  }

}


// ---------------- MAIN REFRESH ----------------

async function refresh() {

  const token = localStorage.getItem("access_token");

  if (!token) {

    setText("user-label", "Guest volunteer");
    setText("auth-status", "Not signed in");

    $("login-btn")?.classList.remove("hidden");
    $("logout-btn")?.classList.add("hidden");

    renderActivity([]);

    getWorkspace().innerHTML = "";

    return;
  }

  $("login-btn")?.classList.add("hidden");
  $("logout-btn")?.classList.remove("hidden");

  try {

    const active = await loadProfile();

    if (!active) return;

    const board = await api(
      "getBoard",
      "GET"
    );

    boardData = {
      points: board.points || [],
      shelters: board.shelters || [],
      bundles: board.bundles || []
    };

    renderRoleWorkspace();

    renderBundles(boardData.bundles);

    renderShelters(boardData.shelters);

    if (isAdmin()) {

      try {

        const stats = await api(
          "getStats",
          "GET"
        );

        renderStats(
          stats.statistics || {}
        );

      } catch (error) {

        console.warn(
          "Stats:",
          error.message
        );

      }

    } else {

      renderStats({

        totalBundles:
          board.totalBundles ??
          boardData.bundles.length,

        availableBundles:
          boardData.bundles.filter(
            x => x.status === "available"
          ).length,

        deliveredBundles:
          boardData.bundles.filter(
            x => x.status === "delivered"
          ).length,

        urgentShelters:
          boardData.shelters.filter(
            x => x.urgent
          ).length

      });

    }

    await loadActivity();

  } catch (error) {

    console.error("Dashboard:", error);

    toast(error.message);

  }

}


// ---------------- HISTORY HELPERS ----------------

function timeLabel(value) {

  if (!value) return "—";

  const date = new Date(
    typeof value === "number"
      ? (value < 1e12 ? value * 1000 : value)
      : value
  );

  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleString();

}

function renderHistoryList(items, kind = "bundle") {

  if (!Array.isArray(items) || !items.length) {

    return `
      <div class="empty-state compact">
        No history available yet.
      </div>
    `;

  }

  return items.map(item => {

    const id =
      item.bundleId ||
      item.requestId ||
      item.sk ||
      "Record";

    const quantity = kind === "donation"

      ? `${escapeHTML(
          item.details?.blankets ??
          item.blankets ??
          0
        )} blankets · ${escapeHTML(
          item.details?.jackets ??
          item.jackets ??
          0
        )} jackets`

      : `${escapeHTML(item.blankets ?? 0)} blankets · ${escapeHTML(item.jackets ?? 0)} jackets`;

    const status = item.status

      ? `<span class="status ${escapeHTML(
          String(item.status)
            .toLowerCase()
            .replaceAll(" ", "_")
        )}">
          ${escapeHTML(item.status)}
        </span>`

      : "";

    return `
      <article class="need-row">

        <strong>${escapeHTML(id)}</strong>

        <small>${quantity}</small>

        <small>
          ${escapeHTML(
            item.shelterId ||
            item.pointId ||
            ""
          )}
        </small>

        <small>
          ${escapeHTML(
            timeLabel(
              item.createdAt ||
              item.timestamp ||
              item.deliveredAt
            )
          )}
        </small>

        ${status}

      </article>
    `;

  }).join("");

}

async function loadDonationHistory() {

  const box = $("donation-history");

  if (!box) return;

  box.innerHTML = `
    <p class="muted">
      Loading donation history…
    </p>
  `;

  try {

    const result = await api(
      "getDonationHistory",
      "GET"
    );

    box.innerHTML = renderHistoryList(
      result.history || [],
      "donation"
    );

  } catch (error) {

    box.innerHTML = `
      <div class="empty-state compact">
        ${escapeHTML(error.message)}
      </div>
    `;

  }

}

async function loadDeliveryHistory() {

  const box = $("delivery-history");

  if (!box) return;

  box.innerHTML = `
    <p class="muted">
      Loading delivery history…
    </p>
  `;

  try {

    const result = await api(
      "getDeliveryHistory",
      "GET"
    );

    box.innerHTML = renderHistoryList(
      result.history || [],
      "bundle"
    );

  } catch (error) {

    box.innerHTML = `
      <div class="empty-state compact">
        ${escapeHTML(error.message)}
      </div>
    `;

  }

}
// ---------------- COLLECTION POINT WORKSPACE ----------------

function renderCollectionPoint(area) {

  area.innerHTML = `

    <div class="panel">

      <span class="eyebrow">COLLECTION POINT</span>

      <h2>Manage donations & inventory</h2>

      <div id="inventory-box">
        <p class="muted">Loading inventory…</p>
      </div>

      <form id="stock-form" class="action-form">

        <h3>Record incoming donation</h3>

        <label>
          Blankets received
          <input
            type="number"
            name="blankets"
            min="0"
            value="0"
            required
          >
        </label>

        <label>
          Jackets received
          <input
            type="number"
            name="jackets"
            min="0"
            value="0"
            required
          >
        </label>

        <button class="btn btn-primary">
          Add stock
        </button>

      </form>

      <form id="bundle-form" class="action-form">

        <h3>Create a donation bundle</h3>

        <label>
          Blankets
          <input
            type="number"
            name="blankets"
            min="0"
            value="0"
            required
          >
        </label>

        <label>
          Jackets
          <input
            type="number"
            name="jackets"
            min="0"
            value="0"
            required
          >
        </label>

        <label>
          Notes
          <input
            name="notes"
            maxlength="1000"
            placeholder="Optional details"
          >
        </label>

        <button class="btn btn-primary">
          Create bundle
        </button>

      </form>

    </div>

    <div class="panel">

      <div class="panel-heading">

        <div>
          <span class="eyebrow">RECORDS</span>
          <h2>Donation history</h2>
        </div>

        <button class="btn btn-outline" id="history-refresh">
          Refresh
        </button>

      </div>

      <div id="donation-history" class="shelter-list"></div>

    </div>

  `;

  loadInventory();
  loadDonationHistory();

  $("history-refresh").onclick = loadDonationHistory;

  $("stock-form").onsubmit = async event => {

    event.preventDefault();

    const form = new FormData(event.target);

    const blankets = Number(form.get("blankets"));
    const jackets = Number(form.get("jackets"));

    if (blankets + jackets <= 0) {

      toast("Enter at least one donation item.");

      return;

    }

    try {

      await api(
        "recordDonation",
        "POST",
        {
          blankets,
          jackets
        }
      );

      toast("Donation stock added to inventory.");

      event.target.reset();

      await loadInventory();
      await loadDonationHistory();

    } catch (error) {

      toast(error.message);

    }

  };

  $("bundle-form").onsubmit = async event => {

    event.preventDefault();

    const form = new FormData(event.target);

    const blankets = Number(form.get("blankets"));
    const jackets = Number(form.get("jackets"));

    if (blankets + jackets <= 0) {

      toast("Enter at least one item for the bundle.");

      return;

    }

    try {

      await api(
        "createBundle",
        "POST",
        {
          blankets,
          jackets,
          notes: form.get("notes")
        }
      );

      toast("Donation bundle created.");

      event.target.reset();

      await refresh();

    } catch (error) {

      toast(error.message);

    }

  };

}


// ---------------- VOLUNTEER WORKSPACE ----------------

function renderVolunteer(area) {

  const options = boardData.shelters.map(shelter => `

    <option value="${escapeHTML(
      shelter.shelterId || shelter.id
    )}">

      ${escapeHTML(
        shelter.name ||
        shelter.shelterId ||
        shelter.id
      )}

      ${shelter.area
        ? " — " + escapeHTML(shelter.area)
        : ""
      }

    </option>

  `).join("");

  area.innerHTML = `

    <div class="panel">

      <span class="eyebrow">VOLUNTEER WORKSPACE</span>

      <h2>Delivery actions</h2>

      <p class="panel-sub">
        Choose an available bundle, assign it to a shelter,
        collect it and verify handover using the shelter's code.
      </p>

      <div class="action-form">

        <label>
          Bundle ID
          <input
            id="action-bundle-id"
            placeholder="Paste bundle ID"
            required
          >
        </label>

        <label>
          Delivery shelter

          <select id="action-shelter-id">
            <option value="">Choose a shelter</option>
            ${options}
          </select>

        </label>

        <button class="btn btn-primary" id="claim-action">
          Claim bundle
        </button>

        <button class="btn btn-outline" id="pickup-action">
          Mark picked up
        </button>

        <label>
          Handover code
          <input
            id="handover-code"
            inputmode="numeric"
            maxlength="6"
            placeholder="6-digit code"
          >
        </label>

        <button class="btn btn-dark" id="deliver-action">
          Confirm delivery
        </button>

        <button class="btn btn-outline" id="release-action">
          Release claim
        </button>

      </div>

    </div>

    <div class="panel">

      <div class="panel-heading">

        <div>
          <span class="eyebrow">YOUR RECORDS</span>
          <h2>Delivery history</h2>
        </div>

        <button class="btn btn-outline" id="delivery-refresh">
          Refresh
        </button>

      </div>

      <div id="delivery-history" class="shelter-list"></div>

    </div>

  `;

  const bundleId = () =>
    $("action-bundle-id").value.trim();

  $("claim-action").onclick = async () => {

    if (
      !bundleId() ||
      !$("action-shelter-id").value
    ) {

      toast("Enter a bundle ID and choose a shelter.");

      return;

    }

    try {

      const result = await api(
        "claimBundle",
        "POST",
        {
          bundleId: bundleId(),
          shelterId: $("action-shelter-id").value
        }
      );

      toast(
        result.message || "Bundle claimed."
      );

      await refresh();

    } catch (error) {

      toast(error.message);

    }

  };

  $("pickup-action").onclick = async () => {

    if (!bundleId()) {

      toast("Enter a bundle ID.");

      return;

    }

    try {

      await api(
        "markPickedUp",
        "POST",
        {
          bundleId: bundleId()
        }
      );

      toast("Bundle marked as picked up.");

      await refresh();

    } catch (error) {

      toast(error.message);

    }

  };

  $("deliver-action").onclick = async () => {

    const code = $("handover-code").value.trim();

    if (!bundleId() || !code) {

      toast("Enter the bundle ID and handover code.");

      return;

    }

    try {

      await api(
        "markDelivered",
        "POST",
        {
          bundleId: bundleId(),
          handoverCode: code
        }
      );

      toast("Delivery verified successfully.");

      $("handover-code").value = "";

      await refresh();

    } catch (error) {

      toast(error.message);

    }

  };

  $("release-action").onclick = async () => {

    if (!bundleId()) {

      toast("Enter a bundle ID.");

      return;

    }

    if (!confirm(
      "Release this bundle claim? If already picked up, confirm that all items are returned to inventory."
    )) {
      return;
    }

    try {

      await api(
        "releaseClaim",
        "POST",
        {
          bundleId: bundleId(),
          itemsReturned: true
        }
      );

      toast("Bundle claim released.");

      await refresh();

    } catch (error) {

      toast(error.message);

    }

  };

  $("delivery-refresh").onclick = loadDeliveryHistory;

  loadDeliveryHistory();

}


// ---------------- SHELTER DELIVERY DETAILS ----------------

async function loadShelterDetails() {

  const box = $("shelter-deliveries");

  if (!box) return;

  const shelterId =
    currentProfile?.shelterId ||
    currentProfile?.shelterID;

  if (!shelterId) {

    box.innerHTML = `
      <div class="empty-state">
        No shelter ID is assigned to this account.
        Ask an administrator to assign one.
      </div>
    `;

    return;

  }

  box.innerHTML = `
    <p class="muted">
      Loading incoming deliveries…
    </p>
  `;

  try {

    const result = await api(
      "getShelter",
      "GET",
      {
        shelterId
      }
    );

    const summary = result.summary || {};

    const incoming = result.incomingDonations || [];

    const delivered = result.deliveredDonations || [];

    box.innerHTML = `

      <div class="inventory-grid">

        <div class="inventory-tile">
          <small>Blankets delivered</small>
          <b>${escapeHTML(summary.deliveredBlankets ?? 0)}</b>
        </div>

        <div class="inventory-tile">
          <small>Jackets delivered</small>
          <b>${escapeHTML(summary.deliveredJackets ?? 0)}</b>
        </div>

        <div class="inventory-tile">
          <small>Blankets incoming</small>
          <b>${escapeHTML(summary.incomingBlankets ?? 0)}</b>
        </div>

        <div class="inventory-tile">
          <small>Jackets incoming</small>
          <b>${escapeHTML(summary.incomingJackets ?? 0)}</b>
        </div>

      </div>

      <h3>Incoming deliveries & handover codes</h3>

      ${
        incoming.length

          ? incoming.map(bundle => `

              <article class="need-row">

                <strong>
                  ${escapeHTML(bundle.bundleId)}
                </strong>

                <small>
                  ${escapeHTML(bundle.status || "")}
                </small>

                <small>
                  ${escapeHTML(bundle.blankets ?? 0)} blankets
                  ·
                  ${escapeHTML(bundle.jackets ?? 0)} jackets
                </small>

                <div class="handover-code">
                  Handover code:
                  <b>
                    ${escapeHTML(
                      bundle.handoverCode || "Not available"
                    )}
                  </b>
                </div>

              </article>

            `).join("")

          : `
              <div class="empty-state compact">
                No incoming deliveries right now.
              </div>
            `
      }

      <h3>Delivered donations</h3>

      ${renderHistoryList(delivered, "bundle")}

    `;

  } catch (error) {

    box.innerHTML = `
      <div class="empty-state compact">
        ${escapeHTML(error.message)}
      </div>
    `;

  }

}


// ---------------- SHELTER WORKSPACE ----------------

function renderShelter(area) {

  const shelterId =
    currentProfile.shelterId ||
    currentProfile.shelterID ||
    "";

  const shelter = boardData.shelters.find(
    s => (s.shelterId || s.id) === shelterId
  );

  area.innerHTML = `

    <div class="panel">

      <span class="eyebrow">SHELTER WORKSPACE</span>

      <h2>Update shelter requirements</h2>

      ${
        shelter
          ? `
              <p class="panel-sub">
                ${escapeHTML(shelter.name || shelterId)}
                ·
                ${escapeHTML(shelter.area || "")}
              </p>
            `
          : ""
      }

      <form id="need-form" class="action-form">

        <label>
          Blankets required
          <input
            type="number"
            name="needBlankets"
            min="0"
            value="${escapeHTML(shelter?.needBlankets ?? 0)}"
            required
          >
        </label>

        <label>
          Jackets required
          <input
            type="number"
            name="needJackets"
            min="0"
            value="${escapeHTML(shelter?.needJackets ?? 0)}"
            required
          >
        </label>

        <label>
          People to support
          <input
            type="number"
            name="people"
            min="0"
            value="${escapeHTML(shelter?.people ?? 0)}"
            required
          >
        </label>

        <label class="check-label">

          <span>Priority</span>

          <span>
            <input
              type="checkbox"
              name="urgent"
              ${shelter?.urgent ? "checked" : ""}
            >
            Mark as urgent
          </span>

        </label>

        <button class="btn btn-primary">
          Save requirements
        </button>

      </form>

    </div>

    <div class="panel">

      <div class="panel-heading">

        <div>
          <span class="eyebrow">DELIVERY TRACKING</span>
          <h2>Incoming & delivered donations</h2>
        </div>

        <button class="btn btn-outline" id="shelter-refresh">
          Refresh
        </button>

      </div>

      <div id="shelter-deliveries" class="shelter-list"></div>

    </div>

    <div class="panel">

      <h2>Contact support</h2>

      <form id="support-form" class="action-form">

        <label>
          Category

          <select name="category">
            <option value="contact">General contact</option>
            <option value="problem">Report a problem</option>
            <option value="complaint">Complaint</option>
          </select>

        </label>

        <label>
          Subject
          <input
            name="subject"
            maxlength="120"
            required
          >
        </label>

        <label class="full-field">
          Description
          <input
            name="description"
            maxlength="2000"
            required
          >
        </label>

        <button class="btn btn-primary">
          Submit request
        </button>

      </form>

    </div>

  `;

  $("need-form").onsubmit = async event => {

    event.preventDefault();

    if (!shelterId) {

      toast(
        "Your shelter account has no shelter ID assigned. Contact an administrator."
      );

      return;

    }

    const form = new FormData(event.target);

    try {

      await api(
        "updateNeed",
        "POST",
        {
          shelterId,
          needBlankets: Number(form.get("needBlankets")),
          needJackets: Number(form.get("needJackets")),
          people: Number(form.get("people")),
          urgent: form.get("urgent") === "on"
        }
      );

      toast("Shelter requirements updated.");

      await refresh();

    } catch (error) {

      toast(error.message);

    }

  };

  $("shelter-refresh").onclick = loadShelterDetails;

  $("support-form").onsubmit = async event => {

    event.preventDefault();

    const form = new FormData(event.target);

    try {

      await api(
        "submitSupportRequest",
        "POST",
        {
          category: form.get("category"),
          subject: form.get("subject"),
          description: form.get("description")
        }
      );

      toast("Support request submitted.");

      event.target.reset();

    } catch (error) {

      toast(error.message);

    }

  };

  loadShelterDetails();

}


// ---------------- ADMIN: PENDING USERS ----------------

async function loadPendingUsers() {

  const box = $("pending-users");

  if (!box) return;

  box.innerHTML = `
    <p class="muted">
      Loading pending accounts…
    </p>
  `;

  try {

    const result = await api(
      "getPendingUsers",
      "GET"
    );

    const users = result.users || [];

    if (!users.length) {

      box.innerHTML = `
        <div class="empty-state compact">
          No pending account requests.
        </div>
      `;

      return;

    }

    box.innerHTML = users.map(user => {

      const id = String(user.userId || "");

      return `

        <article class="need-row admin-user">

          <strong>
            ${escapeHTML(
              user.name ||
              user.email ||
              id
            )}
          </strong>

          <small>
            ${escapeHTML(user.email || "")}
            · Requested:
            ${escapeHTML(user.requestedRole || "volunteer")}
          </small>

          <small>
            Requested shelter:
            ${escapeHTML(
              user.requestedShelterId ||
              user.shelterId ||
              "Not specified"
            )}

            · Requested point:
            ${escapeHTML(
              user.requestedPointId ||
              user.pointId ||
              "Not specified"
            )}
          </small>

          <div class="action-form">

            <label>
              Approve as

              <select
                class="approve-role"
                data-user="${escapeHTML(id)}"
              >

                <option
                  value="volunteer"
                  ${user.requestedRole === "volunteer" ? "selected" : ""}
                >
                  Volunteer
                </option>

                <option
                  value="shelter"
                  ${user.requestedRole === "shelter" ? "selected" : ""}
                >
                  Shelter
                </option>

                <option
                  value="collection_point"
                  ${user.requestedRole === "collection_point" ? "selected" : ""}
                >
                  Collection point
                </option>

              </select>

            </label>

            <label>
              Shelter ID (required for shelter)

              <input
                class="approve-shelter"
                data-user="${escapeHTML(id)}"
                value="${escapeHTML(
                  user.requestedShelterId ||
                  user.shelterId ||
                  ""
                )}"
                placeholder="Exact existing shelter ID"
              >

            </label>

            <label>
              Collection point ID (required for collection point)

              <input
                class="approve-point"
                data-user="${escapeHTML(id)}"
                value="${escapeHTML(
                  user.requestedPointId ||
                  user.pointId ||
                  ""
                )}"
                placeholder="Exact existing point ID"
              >

            </label>

          </div>

          <button
            class="btn btn-primary approve-user"
            data-user="${escapeHTML(id)}"
          >
            Approve account
          </button>

          <button
            class="btn btn-outline reject-user"
            data-user="${escapeHTML(id)}"
          >
            Reject
          </button>

        </article>

      `;

    }).join("");


    // APPROVE ACCOUNT

    box.querySelectorAll(".approve-user").forEach(button => {

      button.onclick = async () => {

        const id = button.dataset.user;

        const role = box.querySelector(
          `.approve-role[data-user="${CSS.escape(id)}"]`
        ).value;

        const payload = {
          userId: id,
          role,
          status: "active"
        };

        if (role === "shelter") {

          payload.shelterId = box.querySelector(
            `.approve-shelter[data-user="${CSS.escape(id)}"]`
          ).value.trim();

          if (!payload.shelterId) {

            toast(
              "Enter the exact existing shelter ID before approving."
            );

            return;

          }

        }

        if (role === "collection_point") {

          payload.pointId = box.querySelector(
            `.approve-point[data-user="${CSS.escape(id)}"]`
          ).value.trim();

          if (!payload.pointId) {

            toast(
              "Enter the exact existing collection point ID before approving."
            );

            return;

          }

        }

        button.disabled = true;
        button.textContent = "Approving…";

        try {

          const result = await api(
            "approveUser",
            "POST",
            payload
          );

          toast(
            result.message || "Account approved."
          );

          await Promise.all([
            loadPendingUsers(),
            loadApprovedUsers()
          ]);

        } catch (error) {

          toast(error.message);

          button.disabled = false;
          button.textContent = "Approve account";

        }

      };

    });


    // REJECT ACCOUNT

    box.querySelectorAll(".reject-user").forEach(button => {

      button.onclick = async () => {

        const reason = prompt(
          "Optional rejection reason (maximum 500 characters):"
        );

        if (reason === null) return;

        if (reason.length > 500) {

          toast(
            "Rejection reason must be 500 characters or fewer."
          );

          return;

        }

        if (!confirm(
          "Reject this pending access request?"
        )) {
          return;
        }

        button.disabled = true;

        try {

          const result = await api(
            "rejectUser",
            "POST",
            {
              userId: button.dataset.user,
              rejectionReason: reason
            }
          );

          toast(
            result.message || "Account request rejected."
          );

          await loadPendingUsers();

        } catch (error) {

          toast(error.message);

          button.disabled = false;

        }

      };

    });

  } catch (error) {

    box.innerHTML = `
      <div class="empty-state compact">
        ${escapeHTML(error.message)}
      </div>
    `;

  }

}


// ---------------- ADMIN: APPROVED USERS ----------------

async function loadApprovedUsers() {

  const box = $("approved-users");

  if (!box) return;

  box.innerHTML = `
    <p class="muted">
      Loading approved accounts…
    </p>
  `;

  try {

    const result = await api(
      "getApprovedUsers",
      "GET"
    );

    const users = result.users || [];

    box.innerHTML = users.length

      ? users.map(user => `

          <article class="need-row">

            <strong>
              ${escapeHTML(
                user.name ||
                user.email ||
                user.userId
              )}
            </strong>

            <small>
              ${escapeHTML(user.email || "")}
              ·
              ${escapeHTML(user.role || "")}
              ·
              ${escapeHTML(user.status || "")}
            </small>

            <small>
              ${escapeHTML(
                user.shelterId
                  ? "Shelter: " + user.shelterId
                  : user.pointId
                    ? "Collection point: " + user.pointId
                    : ""
              )}
            </small>

          </article>

        `).join("")

      : `
          <div class="empty-state compact">
            No approved accounts found.
          </div>
        `;

  } catch (error) {

    box.innerHTML = `
      <div class="empty-state compact">
        ${escapeHTML(error.message)}
      </div>
    `;

  }

}


// ---------------- ADMIN WORKSPACE ----------------

function renderAdmin(area) {

  area.innerHTML = `

    <div class="panel">

      <span class="eyebrow">ADMIN WORKSPACE</span>

      <h2>Account approval</h2>

      <p class="panel-sub">
        Review new access requests and assign the correct role
        and existing shelter or collection point.
      </p>

      <div class="panel-heading">

        <h3>Pending requests</h3>

        <button class="btn btn-outline" id="pending-refresh">
          Refresh
        </button>

      </div>

      <div id="pending-users" class="shelter-list"></div>

    </div>

    <div class="panel">

      <div class="panel-heading">

        <div>
          <span class="eyebrow">ACTIVE MEMBERS</span>
          <h2>Approved accounts</h2>
        </div>

        <button class="btn btn-outline" id="approved-refresh">
          Refresh
        </button>

      </div>

      <div id="approved-users" class="shelter-list"></div>

    </div>

    <div class="panel">

      <div class="panel-heading">

        <div>
          <span class="eyebrow">HELP DESK</span>
          <h2>Support requests</h2>
        </div>

        <button class="btn btn-outline" id="support-load">
          Load requests
        </button>

      </div>

      <div id="support-list" class="shelter-list"></div>

    </div>

  `;

  $("pending-refresh").onclick = loadPendingUsers;

  $("approved-refresh").onclick = loadApprovedUsers;

  $("support-load").onclick = loadSupportRequests;

  loadPendingUsers();

  loadApprovedUsers();

}


// ---------------- ADMIN: SUPPORT REQUESTS ----------------

async function loadSupportRequests() {

  const box = $("support-list");

  if (!box) return;

  box.innerHTML = `
    <p class="muted">
      Loading requests…
    </p>
  `;

  try {

    const result = await api(
      "getAllSupportRequests",
      "GET"
    );

    const items = result.requests || [];

    if (!items.length) {

      box.innerHTML = `
        <div class="empty-state">
          No support requests found.
        </div>
      `;

      return;

    }

    box.innerHTML = items.map(item => `

      <article class="need-row">

        <strong>
          ${escapeHTML(
            item.subject ||
            item.requestId
          )}
        </strong>

        <small>
          ${escapeHTML(item.userName || "User")}
          ·
          ${escapeHTML(item.userEmail || "")}
          ·
          ${escapeHTML(item.category || "")}
        </small>

        <p>
          ${escapeHTML(item.description || "")}
        </p>

        <small>
          Current status:
          ${escapeHTML(item.status || "Pending")}
        </small>

        <label>
          Update status

          <select
            class="support-status"
            data-request="${escapeHTML(item.requestId)}"
          >

            <option ${item.status === "Pending" ? "selected" : ""}>
              Pending
            </option>

            <option ${item.status === "Under Review" ? "selected" : ""}>
              Under Review
            </option>

            <option ${item.status === "In Progress" ? "selected" : ""}>
              In Progress
            </option>

            <option ${item.status === "Resolved" ? "selected" : ""}>
              Resolved
            </option>

            <option ${item.status === "Rejected" ? "selected" : ""}>
              Rejected
            </option>

          </select>

        </label>

        <label>
          Admin response

          <input
            class="support-response"
            data-request="${escapeHTML(item.requestId)}"
            maxlength="2000"
            value="${escapeHTML(item.adminResponse || "")}"
            placeholder="Optional response to user"
          >

        </label>

        <button
          class="btn btn-outline support-update"
          data-id="${escapeHTML(item.requestId)}"
        >
          Save update
        </button>

      </article>

    `).join("");


    box.querySelectorAll(".support-update").forEach(button => {

      button.onclick = async () => {

        const id = button.dataset.id;

        const status = box.querySelector(
          `.support-status[data-request="${CSS.escape(id)}"]`
        ).value;

        const adminResponse = box.querySelector(
          `.support-response[data-request="${CSS.escape(id)}"]`
        ).value;

        try {

          await api(
            "updateSupportRequest",
            "POST",
            {
              requestId: id,
              status,
              adminResponse
            }
          );

          toast("Support request updated.");

          await loadSupportRequests();

        } catch (error) {

          toast(error.message);

        }

      };

    });

  } catch (error) {

    box.innerHTML = `
      <div class="empty-state compact">
        ${escapeHTML(error.message)}
      </div>
    `;

  }

}


// ---------------- EVENT LISTENERS ----------------

$("login-btn")?.addEventListener(
  "click",
  login
);

$("logout-btn")?.addEventListener(
  "click",
  logout
);

$("refresh-btn")?.addEventListener(
  "click",
  refresh
);

$("match-btn")?.addEventListener(
  "click",
  findMatches
);

document.querySelectorAll(".nav-link").forEach(link => {

  link.addEventListener("click", () => {

    document.querySelectorAll(".nav-link").forEach(item => {
      item.classList.remove("active");
    });

    link.classList.add("active");

  });

});


// ---------------- START APPLICATION ----------------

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
