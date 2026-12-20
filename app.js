// ============================================
// BLANKETRUN FRONTEND
// Cognito PKCE + AWS API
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
// GENERAL HELPERS
// ============================================

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    }[char]));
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

// ============================================
// COGNITO LOGIN — PKCE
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

    location.href =
        `${CONFIG.COGNITO_DOMAIN}/oauth2/authorize?${params}`;
}

async function handleCallback() {
    const params = new URLSearchParams(location.search);
    const code = params.get("code");

    if (!code) return;

    const state = params.get("state");

    if (!state || state !== sessionStorage.getItem("oauth_state")) {
        throw Error("Login security check failed. Please sign in again.");
    }

    const verifier = sessionStorage.getItem("pkce_verifier");

    if (!verifier) {
        throw Error("Login session expired. Please sign in again.");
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
        throw Error(tokens.error_description || "Login failed.");
    }

    localStorage.setItem("access_token", tokens.access_token);

    if (tokens.id_token) {
        localStorage.setItem("id_token", tokens.id_token);
    }

    sessionStorage.removeItem("pkce_verifier");
    sessionStorage.removeItem("oauth_state");

    history.replaceState({}, document.title, "/");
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

    location.href = `${CONFIG.COGNITO_DOMAIN}/logout?${params}`;
}

// ============================================
// AWS API CONNECTION
// ============================================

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
        throw Error("The API returned an invalid response.");
    }

    if (!response.ok || data.success === false) {
        throw Error(
            data.message || `API request failed (${response.status}).`
        );
    }

    return data;
}

// ============================================
// WORKSPACE CONTAINER
// ============================================

function getWorkspace() {
    let element = $("role-workspace");

    if (!element) {
        element = document.createElement("section");
        element.id = "role-workspace";

        $("activity")?.insertAdjacentElement("afterend", element);
    }

    return element;
}

// ============================================
// ACCOUNT ACCESS REQUEST
// ============================================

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
                        placeholder="Enter your name"
                    >
                </label>

                <label>
                    Requested role

                    <select name="requestedRole">
                        <option value="volunteer">Volunteer</option>
                        <option value="shelter">Shelter</option>
                        <option value="collection_point">
                            Collection point
                        </option>
                    </select>
                </label>

                <label>
                    Shelter ID (if applicable)

                    <input
                        name="shelterId"
                        placeholder="Enter shelter ID"
                    >
                </label>

                <label>
                    Collection point ID (if applicable)

                    <input
                        name="pointId"
                        placeholder="Enter point ID"
                    >
                </label>

                <button class="btn btn-primary" type="submit">
                    Submit access request
                </button>

            </form>

        </div>
    `;

    $("access-form").addEventListener("submit", async event => {
        event.preventDefault();

        const form = new FormData(event.target);
        const button = event.target.querySelector("button");

        const requestedRole = form.get("requestedRole");

        const payload = {
            name: form.get("name").trim(),
            requestedRole
        };

        if (requestedRole === "shelter") {
            payload.shelterId = form.get("shelterId").trim();
        }

        if (requestedRole === "collection_point") {
            payload.pointId = form.get("pointId").trim();
        }

        button.disabled = true;
        button.textContent = "Submitting...";

        try {
            await api("requestAccess", "POST", payload);

            toast("Access request submitted successfully.");

            await loadProfile();

        } catch (error) {
            toast(error.message);
        } finally {
            if (button.isConnected) {
                button.disabled = false;
                button.textContent = "Submit access request";
            }
        }
    });
}

// ============================================
// PENDING / REJECTED ACCOUNT STATUS
// ============================================

function showPendingStatus(profile = currentProfile) {
    const area = getWorkspace();

    const rejected = profile?.status === "rejected";

    area.innerHTML = `
        <div class="panel">

            <span class="eyebrow">ACCOUNT STATUS</span>

            <h2>
                ${rejected
                    ? "Your account request was rejected"
                    : "Your account is awaiting approval"}
            </h2>

            <p id="approval-message" class="panel-sub">
                ${rejected
                    ? "Please contact the administrator for more information."
                    : "Your request is waiting for administrator approval."}
            </p>

            ${rejected && profile?.rejectionReason
                ? `<p><strong>Reason:</strong>
                    ${escapeHTML(profile.rejectionReason)}</p>`
                : ""}

            <button class="btn btn-primary" id="check-profile">
                Check status again
            </button>

        </div>
    `;

    $("check-profile").onclick = async function () {
        const button = $("check-profile");
        const message = $("approval-message");

        button.disabled = true;
        button.textContent = "Checking...";

        try {
            const result = await api("getMyProfile", "POST");

            if (!result.registered) {
                currentProfile = null;
                showAccessRequest();
                return;
            }

            currentProfile = result.profile;

            if (currentProfile.status === "active") {
                await refresh();
                return;
            }

            if (currentProfile.status === "rejected") {
                showPendingStatus(currentProfile);
                return;
            }

            message.textContent =
                "Your account is still waiting for administrator approval.";

        } catch (error) {
            message.textContent = "Error: " + error.message;

        } finally {
            if ($("check-profile")) {
                $("check-profile").disabled = false;
                $("check-profile").textContent = "Check status again";
            }
        }
    };
}

// ============================================
// LOAD USER PROFILE
// ============================================

async function loadProfile() {
    try {
        const result = await api("getMyProfile", "POST");

        if (!result.registered) {
            currentProfile = null;
            showAccessRequest();
            return false;
        }

        currentProfile = result.profile;

        if (
            !currentProfile ||
            currentProfile.status !== "active"
        ) {
            showPendingStatus(currentProfile);
            return false;
        }

        return true;

    } catch (error) {
        console.error("Profile loading error:", error);
        throw error;
    }
}

// ============================================
// ROLE WORKSPACE ROUTING
// ============================================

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

    } else if (role === "volunteer") {
        renderVolunteer(area);

    } else if (role === "shelter") {
        renderShelter(area);

    } else if (role === "admin") {
        renderAdmin(area);

    } else {
        area.innerHTML = "";
    }
}

// ============================================
// ACTIVITY HELPERS
// ============================================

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
                        : ""}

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
        const result = await api(action, "GET", {
            limit: 50
        });

        renderActivity(
            result.logs || result.activities || []
        );

    } catch (error) {
        console.warn("Activity feed:", error.message);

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

// ============================================
// STATISTICS
// ============================================

function renderStats(stats) {
    setText("stat-total", stats.totalBundles ?? 0);
    setText("stat-available", stats.availableBundles ?? 0);
    setText("stat-delivered", stats.deliveredBundles ?? 0);
    setText("stat-urgent", stats.urgentShelters ?? 0);
}

// ============================================
// SMART MATCHING
// ============================================

async function findMatches() {
    const container = $("match-results");

    if (!container) return;

    try {
        if (!isAdmin() && !isVolunteer()) {
            throw Error(
                "Smart matching is available to admins and volunteers."
            );
        }

        container.innerHTML =
            '<p class="muted">Finding the best matches…</p>';

        const result = await api("getMatches", "POST");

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
                    <strong>${escapeHTML(item.bundleId)}</strong>

                    <p>
                        Recommended shelter:
                        ${escapeHTML(
                            item.recommendedShelter || item.shelterId
                        )}
                    </p>

                    <small>
                        ${escapeHTML(item.priority || "Suggested match")}
                    </small>
                </div>

                <div>
                    <strong>
                        Match score: ${escapeHTML(item.score ?? "—")}
                    </strong>

                    <p>
                        ${escapeHTML(
                            item.recommendedQuantities?.blankets ?? 0
                        )} blankets ·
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

// ============================================
// DASHBOARD REFRESH
// ============================================

async function refresh() {
    const token = localStorage.getItem("access_token");

    if (!token) {
        currentProfile = null;

        setText("user-label", "Guest volunteer");
        setText("auth-status", "Not signed in");

        $("login-btn")?.classList.remove("hidden");
        $("logout-btn")?.classList.add("hidden");

        getWorkspace().innerHTML = "";

        renderActivity([]);

        return;
    }

    $("login-btn")?.classList.add("hidden");
    $("logout-btn")?.classList.remove("hidden");

    try {
        const active = await loadProfile();

        if (!active) return;

        const board = await api("getBoard", "GET");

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
                const stats = await api("getStats", "GET");

                renderStats(stats.statistics || {});

            } catch (error) {
                console.warn("Stats:", error.message);
            }

        } else {
            renderStats({
                totalBundles:
                    board.totalBundles ?? boardData.bundles.length,

                availableBundles:
                    boardData.bundles.filter(
                        item => item.status === "available"
                    ).length,

                deliveredBundles:
                    boardData.bundles.filter(
                        item => item.status === "delivered"
                    ).length,

                urgentShelters:
                    boardData.shelters.filter(
                        item => item.urgent
                    ).length
            });
        }

        await loadActivity();

    } catch (error) {
        console.error("Dashboard:", error);
        toast(error.message);
    }
}

// ============================================
// END OF PART 1
// PART 2 CONTINUES BELOW
// ============================================
// ============================================
// BLANKETRUN FRONTEND
// PART 2 OF 2
// ============================================


// ============================================
// COMMON HISTORY HELPERS
// ============================================

function timeLabel(value) {
    if (!value) return "—";

    const date = typeof value === "number"
        ? new Date(value * 1000)
        : new Date(value);

    return Number.isNaN(date.getTime())
        ? "—"
        : date.toLocaleString();
}


function renderHistoryList(items, emptyMessage = "No records found.") {
    if (!Array.isArray(items) || items.length === 0) {
        return `<p class="empty-state">${emptyMessage}</p>`;
    }

    return `
        <div class="history-list">
            ${items.map(item => `
                <div class="history-item">
                    <strong>${escapeHTML(item.action || item.type || item.status || "Activity")}</strong>
                    <p>${escapeHTML(item.description || item.notes || item.message || "")}</p>
                    <small>${escapeHTML(timeLabel(item.createdAt || item.timestamp))}</small>
                </div>
            `).join("")}
        </div>
    `;
}


async function loadDonationHistory() {
    try {
        const result = await api("getDonationHistory", "GET");

        const container = document.getElementById("donationHistory");
        if (!container) return;

        container.innerHTML = renderHistoryList(
            result.donations || result.history || result.items || [],
            "No donation history yet."
        );
    } catch (error) {
        console.error("Donation history:", error);
    }
}


async function loadDeliveryHistory() {
    try {
        const result = await api("getDeliveryHistory", "GET");

        const container = document.getElementById("deliveryHistory");
        if (!container) return;

        container.innerHTML = renderHistoryList(
            result.deliveries || result.history || result.items || [],
            "No delivery history yet."
        );
    } catch (error) {
        console.error("Delivery history:", error);
    }
}


// ============================================
// COLLECTION POINT WORKSPACE
// ============================================

function renderCollectionPoint(area) {
    area.innerHTML = `
        <section class="dashboard-section">
            <h2>Collection Point Dashboard</h2>
            <p>Manage collected blankets and jackets.</p>

            <div class="dashboard-grid">
                <div class="dashboard-card">
                    <h3>Record Donation</h3>

                    <form id="donationForm">
                        <label>Blankets received</label>
                        <input type="number" id="donationBlankets" min="0" value="0" required>

                        <label>Jackets received</label>
                        <input type="number" id="donationJackets" min="0" value="0" required>

                        <button type="submit">Add Donation</button>
                    </form>
                </div>

                <div class="dashboard-card">
                    <h3>Create Bundle</h3>

                    <form id="bundleForm">
                        <label>Blankets</label>
                        <input type="number" id="bundleBlankets" min="1" required>

                        <label>Jackets</label>
                        <input type="number" id="bundleJackets" min="0" required>

                        <label>Notes (optional)</label>
                        <textarea id="bundleNotes" placeholder="Add bundle details"></textarea>

                        <button type="submit">Create Bundle</button>
                    </form>
                </div>
            </div>

            <div class="dashboard-card">
                <h3>Current Inventory</h3>
                <div id="inventoryContainer">Loading inventory...</div>
            </div>

            <div class="dashboard-card">
                <h3>Donation History</h3>
                <div id="donationHistory">Loading history...</div>
            </div>
        </section>
    `;

    document.getElementById("donationForm").addEventListener("submit", async event => {
        event.preventDefault();

        const blankets = Number(document.getElementById("donationBlankets").value);
        const jackets = Number(document.getElementById("donationJackets").value);

        if (blankets < 0 || jackets < 0 || blankets + jackets === 0) {
            showMessage("Enter a valid donation quantity.");
            return;
        }

        try {
            const result = await api("recordDonation", "POST", {
                blankets,
                jackets
            });

            showMessage(result.message || "Donation recorded successfully.");
            event.target.reset();

            await loadInventory();
            await loadDonationHistory();
            await refresh();
        } catch (error) {
            showMessage(error.message || "Could not record donation.");
        }
    });


    document.getElementById("bundleForm").addEventListener("submit", async event => {
        event.preventDefault();

        const blankets = Number(document.getElementById("bundleBlankets").value);
        const jackets = Number(document.getElementById("bundleJackets").value);
        const notes = document.getElementById("bundleNotes").value.trim();

        if (blankets <= 0 || jackets < 0) {
            showMessage("Enter valid bundle quantities.");
            return;
        }

        try {
            const result = await api("createBundle", "POST", {
                blankets,
                jackets,
                notes
            });

            showMessage(result.message || "Bundle created successfully.");
            event.target.reset();

            await loadInventory();
            await refresh();
        } catch (error) {
            showMessage(error.message || "Could not create bundle.");
        }
    });

    loadInventory();
    loadDonationHistory();
}


// ============================================
// VOLUNTEER WORKSPACE
// ============================================

function renderVolunteer(area) {
    area.innerHTML = `
        <section class="dashboard-section">
            <h2>Volunteer Dashboard</h2>
            <p>Help deliver essential winter supplies to shelters.</p>

            <div class="dashboard-card">
                <h3>Available Bundles</h3>
                <div id="volunteerBundles">Loading bundles...</div>
            </div>

            <div class="dashboard-card">
                <h3>Delivery History</h3>
                <div id="deliveryHistory">Loading history...</div>
            </div>
        </section>
    `;

    renderBundles();
    loadDeliveryHistory();
}


async function claimBundle(bundleId, shelterId) {
    if (!shelterId) {
        showMessage("Please select a shelter first.");
        return;
    }

    if (!confirm("Do you want to claim this bundle?")) return;

    try {
        const result = await api("claimBundle", "POST", {
            bundleId,
            shelterId
        });

        showMessage(
            result.message ||
            `Bundle claimed. Handover code: ${result.handoverCode || "Check your delivery details."}`
        );

        await refresh();
    } catch (error) {
        showMessage(error.message || "Could not claim bundle.");
    }
}


async function markBundlePickedUp(bundleId) {
    if (!confirm("Confirm that you have picked up this bundle?")) return;

    try {
        const result = await api("markPickedUp", "POST", {
            bundleId
        });

        showMessage(result.message || "Bundle marked as picked up.");
        await refresh();
    } catch (error) {
        showMessage(error.message || "Could not update pickup status.");
    }
}


async function releaseBundle(bundleId) {
    if (!confirm("Are you sure you want to release this bundle?")) return;

    try {
        const result = await api("releaseClaim", "POST", {
            bundleId,
            itemsReturned: true
        });

        showMessage(result.message || "Bundle released successfully.");
        await refresh();
    } catch (error) {
        showMessage(error.message || "Could not release bundle.");
    }
}


async function deliverBundle(bundleId) {
    const handoverCode = prompt("Enter the shelter handover code:");

    if (!handoverCode) return;

    try {
        const result = await api("markDelivered", "POST", {
            bundleId,
            handoverCode: handoverCode.trim()
        });

        showMessage(result.message || "Delivery completed successfully.");

        await refresh();
        await loadDeliveryHistory();
    } catch (error) {
        showMessage(error.message || "Could not complete delivery.");
    }
}


// ============================================
// SHELTER WORKSPACE
// ============================================

function renderShelter(area) {
    area.innerHTML = `
        <section class="dashboard-section">
            <h2>Shelter Dashboard</h2>

            <div class="dashboard-card">
                <h3>Update Shelter Requirements</h3>

                <form id="needForm">
                    <label>People requiring assistance</label>
                    <input type="number" id="needPeople" min="0" required>

                    <label>Blankets needed</label>
                    <input type="number" id="needBlankets" min="0" required>

                    <label>Jackets needed</label>
                    <input type="number" id="needJackets" min="0" required>

                    <label>
                        <input type="checkbox" id="needUrgent">
                        Mark as urgent
                    </label>

                    <button type="submit">Update Requirements</button>
                </form>
            </div>

            <div class="dashboard-card">
                <h3>Request Additional Support</h3>

                <form id="supportForm">
                    <label>Category</label>
                    <select id="supportCategory" required>
                        <option value="Blankets">Blankets</option>
                        <option value="Jackets">Jackets</option>
                        <option value="Food">Food</option>
                        <option value="Medical">Medical</option>
                        <option value="Other">Other</option>
                    </select>

                    <label>Subject</label>
                    <input type="text" id="supportSubject" required>

                    <label>Description</label>
                    <textarea id="supportDescription" required></textarea>

                    <button type="submit">Submit Support Request</button>
                </form>
            </div>

            <div class="dashboard-card">
                <h3>Shelter Information</h3>
                <div id="shelterDetails">Loading shelter information...</div>
            </div>

            <div class="dashboard-card">
                <h3>My Support Requests</h3>
                <div id="mySupportRequests">Loading requests...</div>
            </div>
        </section>
    `;


    document.getElementById("needForm").addEventListener("submit", async event => {
        event.preventDefault();

        const profile = currentProfile || {};
        const shelterId = profile.shelterId || profile.shelterID;

        if (!shelterId) {
            showMessage("Your account does not have an assigned shelter ID.");
            return;
        }

        try {
            const result = await api("updateNeed", "POST", {
                shelterId,
                people: Number(document.getElementById("needPeople").value),
                needBlankets: Number(document.getElementById("needBlankets").value),
                needJackets: Number(document.getElementById("needJackets").value),
                urgent: document.getElementById("needUrgent").checked
            });

            showMessage(result.message || "Shelter requirements updated.");
            await loadShelterDetails();
        } catch (error) {
            showMessage(error.message || "Could not update requirements.");
        }
    });


    document.getElementById("supportForm").addEventListener("submit", async event => {
        event.preventDefault();

        try {
            const result = await api("submitSupportRequest", "POST", {
                category: document.getElementById("supportCategory").value,
                subject: document.getElementById("supportSubject").value.trim(),
                description: document.getElementById("supportDescription").value.trim()
            });

            showMessage(result.message || "Support request submitted.");
            event.target.reset();

            await loadMySupportRequests();
        } catch (error) {
            showMessage(error.message || "Could not submit support request.");
        }
    });

    loadShelterDetails();
    loadMySupportRequests();
}


async function loadShelterDetails() {
    try {
        const result = await api("getShelter", "GET");

        const container = document.getElementById("shelterDetails");
        if (!container) return;

        const shelter = result.shelter || {};

        container.innerHTML = `
            <h4>${escapeHTML(shelter.name || "Shelter")}</h4>
            <p>Area: ${escapeHTML(shelter.area || "—")}</p>
            <p>People: ${escapeHTML(String(shelter.people ?? 0))}</p>
            <p>Blankets needed: ${escapeHTML(String(shelter.needBlankets ?? 0))}</p>
            <p>Jackets needed: ${escapeHTML(String(shelter.needJackets ?? 0))}</p>
            <p>Urgent: ${shelter.urgent ? "Yes" : "No"}</p>

            <h4>Incoming Donations</h4>
            ${renderHistoryList(
                result.incomingDonations || [],
                "No incoming donations."
            )}

            <h4>Delivered Donations</h4>
            ${renderHistoryList(
                result.deliveredDonations || [],
                "No delivered donations yet."
            )}
        `;

        const peopleInput = document.getElementById("needPeople");
        const blanketsInput = document.getElementById("needBlankets");
        const jacketsInput = document.getElementById("needJackets");
        const urgentInput = document.getElementById("needUrgent");

        if (peopleInput) peopleInput.value = shelter.people ?? 0;
        if (blanketsInput) blanketsInput.value = shelter.needBlankets ?? 0;
        if (jacketsInput) jacketsInput.value = shelter.needJackets ?? 0;
        if (urgentInput) urgentInput.checked = Boolean(shelter.urgent);

    } catch (error) {
        console.error("Shelter details:", error);

        const container = document.getElementById("shelterDetails");
        if (container) {
            container.textContent = error.message || "Could not load shelter details.";
        }
    }
}


async function loadMySupportRequests() {
    try {
        const result = await api("getMySupportRequests", "GET");

        const container = document.getElementById("mySupportRequests");
        if (!container) return;

        container.innerHTML = renderHistoryList(
            result.requests || result.items || [],
            "You have not submitted any support requests."
        );
    } catch (error) {
        console.error("My support requests:", error);
    }
}


// ============================================
// BUNDLE AND SHELTER DISPLAY
// ============================================

async function renderBundles() {
    const container =
        document.getElementById("volunteerBundles") ||
        document.getElementById("bundlesContainer");

    if (!container) return;

    try {
        const result = await api("getBoard", "GET");
        const bundles = result.bundles || [];
        const shelters = result.shelters || [];

        if (bundles.length === 0) {
            container.innerHTML = "<p>No bundles are available right now.</p>";
            return;
        }

        container.innerHTML = bundles.map(bundle => {
            const status = bundle.status || "available";

            let actions = "";

            if (status === "available") {
                actions = `
                    <select id="shelter-${escapeHTML(bundle.bundleId || bundle.id)}">
                        <option value="">Select shelter</option>
                        ${shelters.map(shelter => `
                            <option value="${escapeHTML(shelter.shelterId || shelter.id || "")}">
                                ${escapeHTML(shelter.name || "Shelter")}
                            </option>
                        `).join("")}
                    </select>

                    <button onclick="claimBundle(
                        '${escapeHTML(bundle.bundleId || bundle.id)}',
                        document.getElementById('shelter-${escapeHTML(bundle.bundleId || bundle.id)}').value
                    )">
                        Claim Bundle
                    </button>
                `;
            } else if (status === "claimed") {
                actions = `
                    <button onclick="markBundlePickedUp('${escapeHTML(bundle.bundleId || bundle.id)}')">
                        Mark Picked Up
                    </button>
                    <button onclick="releaseBundle('${escapeHTML(bundle.bundleId || bundle.id)}')">
                        Release
                    </button>
                `;
            } else if (status === "picked_up") {
                actions = `
                    <button onclick="deliverBundle('${escapeHTML(bundle.bundleId || bundle.id)}')">
                        Mark Delivered
                    </button>
                    <button onclick="releaseBundle('${escapeHTML(bundle.bundleId || bundle.id)}')">
                        Return and Release
                    </button>
                `;
            }

            return `
                <div class="bundle-card">
                    <h4>Bundle ${escapeHTML(bundle.bundleId || bundle.id || "")}</h4>
                    <p>Blankets: ${escapeHTML(String(bundle.blankets ?? 0))}</p>
                    <p>Jackets: ${escapeHTML(String(bundle.jackets ?? 0))}</p>
                    <p>Status: ${escapeHTML(status)}</p>
                    ${actions}
                </div>
            `;
        }).join("");

    } catch (error) {
        container.innerHTML = `<p>${escapeHTML(error.message || "Could not load bundles.")}</p>`;
    }
}


async function renderShelters() {
    const container = document.getElementById("sheltersContainer");
    if (!container) return;

    try {
        const result = await api("getBoard", "GET");
        const shelters = result.shelters || [];

        if (!shelters.length) {
            container.innerHTML = "<p>No shelters found.</p>";
            return;
        }

        container.innerHTML = shelters.map(shelter => `
            <div class="shelter-card">
                <h4>${escapeHTML(shelter.name || "Shelter")}</h4>
                <p>Area: ${escapeHTML(shelter.area || "—")}</p>
                <p>People: ${escapeHTML(String(shelter.people ?? 0))}</p>
                <p>Blankets needed: ${escapeHTML(String(shelter.needBlankets ?? 0))}</p>
                <p>Jackets needed: ${escapeHTML(String(shelter.needJackets ?? 0))}</p>
                <p>Urgent: ${shelter.urgent ? "Yes" : "No"}</p>
            </div>
        `).join("");

    } catch (error) {
        container.innerHTML = `<p>${escapeHTML(error.message || "Could not load shelters.")}</p>`;
    }
}


// ============================================
// INVENTORY
// ============================================

async function loadInventory() {
    const container = document.getElementById("inventoryContainer");
    if (!container) return;

    try {
        // Correct backend action name: getPointInventory
        const result = await api("getPointInventory", "GET");

        const inventory = result.inventory || result.items || [];

        if (Array.isArray(inventory)) {
            container.innerHTML = renderHistoryList(
                inventory.map(item => ({
                    action: item.item || item.type || "Inventory",
                    description: `Quantity: ${item.quantity ?? item.total ?? 0}`
                })),
                "No inventory records found."
            );
        } else {
            container.innerHTML = `
                <p>Blankets: ${escapeHTML(String(inventory.blankets ?? 0))}</p>
                <p>Jackets: ${escapeHTML(String(inventory.jackets ?? 0))}</p>
            `;
        }

    } catch (error) {
        container.innerHTML = `<p>${escapeHTML(error.message || "Could not load inventory.")}</p>`;
    }
}


// ============================================
// ADMIN WORKSPACE
// ============================================

function renderAdmin(area) {
    area.innerHTML = `
        <section class="dashboard-section">
            <h2>Admin Dashboard</h2>

            <div class="dashboard-card">
                <h3>Pending Account Requests</h3>
                <div id="pendingUsersContainer">Loading pending users...</div>
            </div>

            <div class="dashboard-card">
                <h3>Support Requests</h3>
                <div id="adminSupportContainer">Loading support requests...</div>
            </div>
        </section>
    `;

    loadPendingUsers();
    loadAdminSupport();
}


// ============================================
// PENDING USER APPROVAL
// ============================================

async function loadPendingUsers() {
    const container = document.getElementById("pendingUsersContainer");
    if (!container) return;

    try {
        const result = await api("getPendingUsers", "GET");
        const users = result.users || result.pendingUsers || result.items || [];

        if (!users.length) {
            container.innerHTML = "<p>No pending account requests.</p>";
            return;
        }

        container.innerHTML = users.map(user => {
            const userId = user.userId || user.id;
            const requestedRole = user.requestedRole || user.role || "volunteer";

            return `
                <div class="pending-user-card">
                    <h4>${escapeHTML(user.name || "Unnamed user")}</h4>

                    <p>Email: ${escapeHTML(user.email || "—")}</p>
                    <p>Requested role: ${escapeHTML(requestedRole)}</p>
                    <p>Shelter ID: ${escapeHTML(user.shelterId || "Not provided")}</p>
                    <p>Collection point ID: ${escapeHTML(user.pointId || "Not provided")}</p>

                    <label>Assign role</label>
                    <select id="role-${escapeHTML(userId)}">
                        <option value="volunteer" ${requestedRole === "volunteer" ? "selected" : ""}>Volunteer</option>
                        <option value="shelter" ${requestedRole === "shelter" ? "selected" : ""}>Shelter</option>
                        <option value="collection_point" ${requestedRole === "collection_point" ? "selected" : ""}>Collection Point</option>
                    </select>

                    <label>Shelter ID (required for shelter accounts)</label>
                    <input
                        id="shelter-${escapeHTML(userId)}"
                        value="${escapeHTML(user.shelterId || "")}"
                        placeholder="Enter shelter ID"
                    >

                    <label>Collection Point ID (required for collection point accounts)</label>
                    <input
                        id="point-${escapeHTML(userId)}"
                        value="${escapeHTML(user.pointId || "")}"
                        placeholder="Enter collection point ID"
                    >

                    <div class="button-row">
                        <button onclick="approveAccount('${escapeHTML(userId)}')">
                            Approve
                        </button>

                        <button class="danger-button" onclick="rejectAccount('${escapeHTML(userId)}')">
                            Reject
                        </button>
                    </div>
                </div>
            `;
        }).join("");

    } catch (error) {
        container.innerHTML = `<p>${escapeHTML(error.message || "Could not load pending users.")}</p>`;
    }
}


async function approveAccount(userId) {
    const role = document.getElementById(`role-${userId}`)?.value;

    const shelterId = document.getElementById(`shelter-${userId}`)?.value.trim();
    const pointId = document.getElementById(`point-${userId}`)?.value.trim();

    if (!role) {
        showMessage("Please select a role.");
        return;
    }

    if (role === "shelter" && !shelterId) {
        showMessage("Enter the shelter ID before approving this account.");
        return;
    }

    if (role === "collection_point" && !pointId) {
        showMessage("Enter the collection point ID before approving this account.");
        return;
    }

    if (!confirm(`Approve this account as ${role.replace("_", " ")}?`)) {
        return;
    }

    const payload = {
        userId,
        role,
        status: "active"
    };

    if (role === "shelter") {
        payload.shelterId = shelterId;
    }

    if (role === "collection_point") {
        payload.pointId = pointId;
    }

    try {
        const result = await api("approveUser", "POST", payload);

        showMessage(result.message || "Account approved successfully.");
        await loadPendingUsers();

    } catch (error) {
        showMessage(error.message || "Could not approve account.");
    }
}


async function rejectAccount(userId) {
    if (!confirm("Are you sure you want to reject this account request?")) {
        return;
    }

    const reason = prompt("Optional: Enter a rejection reason.") || "";

    try {
        const result = await api("rejectUser", "POST", {
            userId,
            rejectionReason: reason.trim()
        });

        showMessage(result.message || "Account request rejected.");
        await loadPendingUsers();

    } catch (error) {
        showMessage(error.message || "Could not reject account.");
    }
}


// ============================================
// ADMIN SUPPORT REQUESTS
// ============================================

async function loadAdminSupport() {
    const container = document.getElementById("adminSupportContainer");
    if (!container) return;

    try {
        // Correct backend action name: getAllSupportRequests
        const result = await api("getAllSupportRequests", "GET");

        const requests = result.requests || result.items || [];

        if (!requests.length) {
            container.innerHTML = "<p>No support requests found.</p>";
            return;
        }

        container.innerHTML = requests.map(request => {
            const requestId = request.requestId || request.id;

            return `
                <div class="support-request-card">
                    <h4>${escapeHTML(request.subject || "Support request")}</h4>

                    <p>Category: ${escapeHTML(request.category || "—")}</p>
                    <p>Description: ${escapeHTML(request.description || "—")}</p>
                    <p>Status: ${escapeHTML(request.status || "open")}</p>

                    <label>Update status</label>
                    <select id="support-status-${escapeHTML(requestId)}">
                        <option value="open" ${request.status === "open" ? "selected" : ""}>Open</option>
                        <option value="in_progress" ${request.status === "in_progress" ? "selected" : ""}>In Progress</option>
                        <option value="resolved" ${request.status === "resolved" ? "selected" : ""}>Resolved</option>
                        <option value="closed" ${request.status === "closed" ? "selected" : ""}>Closed</option>
                    </select>

                    <label>Admin response</label>
                    <textarea
                        id="support-response-${escapeHTML(requestId)}"
                        placeholder="Write a response to the shelter"
                    >${escapeHTML(request.adminResponse || "")}</textarea>

                    <button onclick="updateSupportStatus('${escapeHTML(requestId)}')">
                        Save Update
                    </button>
                </div>
            `;
        }).join("");

    } catch (error) {
        container.innerHTML = `<p>${escapeHTML(error.message || "Could not load support requests.")}</p>`;
    }
}


async function updateSupportStatus(requestId) {
    const status = document.getElementById(`support-status-${requestId}`)?.value;
    const adminResponse = document.getElementById(`support-response-${requestId}`)?.value.trim() || "";

    if (!status) {
        showMessage("Select a support request status.");
        return;
    }

    try {
        const result = await api("updateSupportRequest", "POST", {
            requestId,
            status,
            adminResponse
        });

        showMessage(result.message || "Support request updated.");
        await loadAdminSupport();

    } catch (error) {
        showMessage(error.message || "Could not update support request.");
    }
}


// ============================================
// ACTIVITY LABELS
// ============================================

function activityActionLabel(action) {
    const labels = {
        createBundle: "Bundle created",
        claimBundle: "Bundle claimed",
        markPickedUp: "Bundle picked up",
        markDelivered: "Bundle delivered",
        releaseClaim: "Bundle released",
        recordDonation: "Donation recorded",
        updateNeed: "Shelter requirements updated",
        submitSupportRequest: "Support request submitted"
    };

    return labels[action] || action || "Activity";
}


// ============================================
// APP STARTUP
// ============================================

async function startApp() {
    try {
        await handleCallback();
    } catch (error) {
        console.error("Login callback error:", error);
        showMessage(error.message || "Login could not be completed.");
    }

    const loginButton = document.getElementById("loginButton");
    if (loginButton) {
        loginButton.addEventListener("click", login);
    }

    const logoutButton = document.getElementById("logoutButton");
    if (logoutButton) {
        logoutButton.addEventListener("click", logout);
    }

    await refresh();
}


// ============================================
// START BLANKETRUN
// ============================================

startApp();


// ============================================
// END OF PART 2
// ============================================
