// BlanketRun frontend — Cognito PKCE + AWS API
const CONFIG={API_URL:"https://nbre7nz8x9.execute-api.ap-southeast-2.amazonaws.com/",COGNITO_DOMAIN:"https://ap-southeast-2yetd3wlij.auth.ap-southeast-2.amazoncognito.com",CLIENT_ID:"5ug2nmcgs04ilrieqqj9p3e4us",REDIRECT_URI:"https://blanketrun-f0a0mx.amplify.app/",LOGOUT_URI:"https://blanketrun-f0a0mx.amplify.app/"};
const $=id=>document.getElementById(id);
let currentProfile=null;
let boardData={points:[],shelters:[],bundles:[]};

function escapeHTML(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[c]));}
function toast(message){const el=$("toast");if(!el)return;el.textContent=message;el.classList.add("show");clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove("show"),3500);}
function setText(id,v){if($(id))$(id).textContent=v??"—";}
function getRole(){return currentProfile?.role||"";}
function isAdmin(){return getRole()==="admin";}
function isVolunteer(){return getRole()==="volunteer";}

function randomString(n=64){const chars="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~",v=crypto.getRandomValues(new Uint8Array(n));return Array.from(v,x=>chars[x%chars.length]).join("");}
async function sha256(v){return crypto.subtle.digest("SHA-256",new TextEncoder().encode(v));}
function base64URL(b){return btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=/g,"");}

async function login(){
 const verifier=randomString(),challenge=base64URL(await sha256(verifier)),state=randomString(32);
 sessionStorage.setItem("pkce_verifier",verifier);
 sessionStorage.setItem("oauth_state",state);
 const p=new URLSearchParams({response_type:"code",client_id:CONFIG.CLIENT_ID,redirect_uri:CONFIG.REDIRECT_URI,scope:"openid email profile",code_challenge_method:"S256",code_challenge:challenge,state});
 location.href=`${CONFIG.COGNITO_DOMAIN}/oauth2/authorize?${p}`;
}

async function handleCallback(){
 const p=new URLSearchParams(location.search),code=p.get("code");
 if(!code)return;
 const state=p.get("state");
 if(!state||state!==sessionStorage.getItem("oauth_state"))throw Error("Login security check failed. Please sign in again.");
 const verifier=sessionStorage.getItem("pkce_verifier");
 if(!verifier)throw Error("Login session expired. Please sign in again.");
 const body=new URLSearchParams({grant_type:"authorization_code",client_id:CONFIG.CLIENT_ID,code,redirect_uri:CONFIG.REDIRECT_URI,code_verifier:verifier});
 const r=await fetch(`${CONFIG.COGNITO_DOMAIN}/oauth2/token`,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body});
 const t=await r.json();
 if(!r.ok||!t.access_token)throw Error(t.error_description||"Login failed.");
 localStorage.setItem("access_token",t.access_token);
 if(t.id_token)localStorage.setItem("id_token",t.id_token);
 sessionStorage.removeItem("pkce_verifier");
 sessionStorage.removeItem("oauth_state");
 history.replaceState({},document.title,"/");
}

function logout(){
 localStorage.removeItem("access_token");
 localStorage.removeItem("id_token");
 currentProfile=null;
 const p=new URLSearchParams({client_id:CONFIG.CLIENT_ID,logout_uri:CONFIG.LOGOUT_URI});
 location.href=`${CONFIG.COGNITO_DOMAIN}/logout?${p}`;
}

async function api(action,method="POST",extra={}){
 const token=localStorage.getItem("access_token");
 if(!token)throw Error("Please sign in first.");
 const options={method,headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"}};
 let url=CONFIG.API_URL;
 if(method==="GET")url+=`?${new URLSearchParams({action,...Object.fromEntries(Object.entries(extra).map(([k,v])=>[k,String(v)]))})}`;
 else options.body=JSON.stringify({action,...extra});
 let r;
 try{r=await fetch(url,options);}
 catch(e){console.error(e);throw Error("Cannot connect to BlanketRun API. Please check your internet connection.");}
 let data;
 try{data=await r.json();}
 catch{throw Error("The API returned an invalid response.");}
 if(!r.ok||data.success===false)throw Error(data.message||`API request failed (${r.status}).`);
 return data;
}

function getWorkspace(){
 let el=$("role-workspace");
 if(!el){
  el=document.createElement("section");
  el.id="role-workspace";
  $("activity")?.insertAdjacentElement("afterend",el);
 }
 return el;
}

function showAccessRequest(){
 const area=getWorkspace();
 area.innerHTML=`<div class="panel"><span class="eyebrow">JOIN BLANKETRUN</span><h2>Request account access</h2><p class="panel-sub">Choose the account type you need. An administrator must approve your request.</p><form id="access-form" class="action-form"><label>Your name<input name="name" required placeholder="Enter your name"></label><label>Requested role<select name="requestedRole"><option value="volunteer">Volunteer</option><option value="shelter">Shelter</option><option value="collection_point">Collection point</option></select></label><label>Shelter ID (if applicable)<input name="shelterId" placeholder="Enter shelter ID"></label><label>Collection point ID (if applicable)<input name="pointId" placeholder="Enter point ID"></label><button class="btn btn-primary">Submit access request</button></form></div>`;
 $("access-form").addEventListener("submit",async e=>{
  e.preventDefault();
  const f=new FormData(e.target);
  try{
   await api("requestAccess","POST",{name:f.get("name"),requestedRole:f.get("requestedRole"),shelterId:f.get("shelterId"),pointId:f.get("pointId")});
   toast("Access request submitted.");
   e.target.reset();
  }catch(err){toast(err.message);}
 });
}

function showPendingStatus(){
 const a=getWorkspace();
 a.innerHTML=`<div class="panel"><span class="eyebrow">ACCOUNT STATUS</span><h2>Your account is awaiting approval</h2><p class="panel-sub">An administrator must activate your account before you can use the dashboard.</p><button class="btn btn-outline" id="check-profile">Check status again</button></div>`;
 $("check-profile").onclick=refresh;
}

async function loadProfile(){
 const r=await api("getMyProfile");
 if(!r.registered){currentProfile=null;showAccessRequest();return false;}
 currentProfile=r.profile;
 if(currentProfile.status!=="active"){showPendingStatus();return false;}
 return true;
}

function renderRoleWorkspace(){
 const role=getRole(),area=getWorkspace();
 setText("user-label",currentProfile?.name||"BlanketRun user");
 setText("auth-status",role.replaceAll("_"," "));
 if(role==="collection_point")renderCollectionPoint(area);
 else if(role==="volunteer")renderVolunteer(area);
 else if(role==="shelter")renderShelter(area);
 else if(role==="admin")renderAdmin(area);
 else area.innerHTML="";
}

function renderCollectionPoint(area){
 area.innerHTML=`<div class="panel"><span class="eyebrow">COLLECTION POINT</span><h2>Manage donations</h2><div id="inventory-box"><p class="muted">Loading inventory…</p></div><form id="bundle-form" class="action-form"><h3>Create a donation bundle</h3><label>Blankets<input type="number" name="blankets" min="1" required></label><label>Jackets<input type="number" name="jackets" min="0" value="0" required></label><label>Notes<input name="notes" placeholder="Optional details"></label><button class="btn btn-primary">Create bundle</button></form></div>`;
 loadInventory();
 $("bundle-form").onsubmit=async e=>{
  e.preventDefault();
  const f=new FormData(e.target);
  try{
   await api("createBundle","POST",{blankets:Number(f.get("blankets")),jackets:Number(f.get("jackets")),notes:f.get("notes")});
   toast("Donation bundle created.");
   e.target.reset();
   await refresh();
  }catch(err){toast(err.message);}
 };
}

async function loadInventory(){
 const box=$("inventory-box");
 if(!box)return;
 try{
  const r=await api("getPointInventory","GET"),i=r.inventory||{};
  box.innerHTML=`<div class="inventory-grid"><div class="inventory-tile"><small>Blankets available</small><b>${escapeHTML(i.blanketsAvailable??0)}</b></div><div class="inventory-tile"><small>Jackets available</small><b>${escapeHTML(i.jacketsAvailable??0)}</b></div></div>`;
 }catch(e){box.innerHTML=`<p class="muted">${escapeHTML(e.message)}</p>`;}
}

function renderVolunteer(area){
 const options=boardData.shelters.map(s=>`<option value="${escapeHTML(s.shelterId||s.id)}">${escapeHTML(s.name||s.shelterId||s.id)}${s.area?" — "+escapeHTML(s.area):""}</option>`).join("");
 area.innerHTML=`<div class="panel"><span class="eyebrow">VOLUNTEER WORKSPACE</span><h2>Delivery actions</h2><p class="panel-sub">Use a bundle ID from the list above. Select the shelter before claiming.</p><div class="action-form"><label>Bundle ID<input id="action-bundle-id" placeholder="Paste bundle ID"></label><label>Delivery shelter<select id="action-shelter-id"><option value="">Choose a shelter</option>${options}</select></label><button class="btn btn-primary" id="claim-action">Claim bundle</button><button class="btn btn-outline" id="pickup-action">Mark picked up</button><label>Handover code<input id="handover-code" inputmode="numeric" placeholder="Enter code from shelter"></label><button class="btn btn-dark" id="deliver-action">Confirm delivery</button><button class="btn btn-outline" id="release-action">Release claim</button></div></div>`;
 $("claim-action").onclick=async()=>{
  try{
   await api("claimBundle","POST",{bundleId:$("action-bundle-id").value.trim(),shelterId:$("action-shelter-id").value});
   toast("Bundle claimed. Coordinate collection with the shelter.");
   await refresh();
  }catch(e){toast(e.message);}
 };
 $("pickup-action").onclick=async()=>{
  try{
   await api("markPickedUp","POST",{bundleId:$("action-bundle-id").value.trim()});
   toast("Bundle marked as picked up.");
   await refresh();
  }catch(e){toast(e.message);}
 };
 $("deliver-action").onclick=async()=>{
  try{
   await api("markDelivered","POST",{bundleId:$("action-bundle-id").value.trim(),handoverCode:$("handover-code").value.trim()});
   toast("Delivery confirmed.");
   await refresh();
  }catch(e){toast(e.message);}
 };
 $("release-action").onclick=async()=>{
  const ok=confirm("Release this bundle claim? If you have already picked it up, confirm that all items are returned to inventory.");
  if(!ok)return;
  try{
   await api("releaseClaim","POST",{bundleId:$("action-bundle-id").value.trim(),itemsReturned:true});
   toast("Bundle claim released.");
   await refresh();
  }catch(e){toast(e.message);}
 };
}

function renderShelter(area){
 const shelterId=currentProfile.shelterId||currentProfile.shelterID||"";
 const shelter=boardData.shelters.find(s=>(s.shelterId||s.id)===shelterId);
 area.innerHTML=`<div class="panel"><span class="eyebrow">SHELTER WORKSPACE</span><h2>Update shelter requirements</h2>${shelter?`<p class="panel-sub">${escapeHTML(shelter.name||shelterId)} · ${escapeHTML(shelter.area||"")}</p>`:""}<form id="need-form" class="action-form"><label>Blankets required<input type="number" name="needBlankets" min="0" value="${escapeHTML(shelter?.needBlankets??0)}" required></label><label>Jackets required<input type="number" name="needJackets" min="0" value="${escapeHTML(shelter?.needJackets??0)}" required></label><label>People to support<input type="number" name="people" min="0" value="${escapeHTML(shelter?.people??0)}" required></label><label><span>Priority</span><span><input type="checkbox" name="urgent" ${shelter?.urgent?"checked":""}> Mark as urgent</span></label><button class="btn btn-primary">Save requirements</button></form></div>`;
 $("need-form").onsubmit=async e=>{
  e.preventDefault();
  if(!shelterId){toast("Your shelter account has no shelter ID assigned. Please contact an administrator.");return;}
  const f=new FormData(e.target);
  try{
   await api("updateNeed","POST",{shelterId,needBlankets:Number(f.get("needBlankets")),needJackets:Number(f.get("needJackets")),people:Number(f.get("people")),urgent:f.get("urgent")==="on"});
   toast("Shelter requirements updated.");
   await refresh();
  }catch(err){toast(err.message);}
 };
}

function renderAdmin(area){
 area.innerHTML=`<div class="panel"><span class="eyebrow">ADMIN WORKSPACE</span><h2>Support request management</h2><p class="panel-sub">Review incoming questions, problems and complaints.</p><button class="btn btn-primary" id="support-load">Load support requests</button><div id="support-list" class="shelter-list" style="margin-top:15px"></div></div>`;
 $("support-load").onclick=loadSupportRequests;
}

async function loadSupportRequests(){
 const box=$("support-list");
 box.innerHTML='<p class="muted">Loading requests…</p>';
 try{
  const r=await api("getAllSupportRequests"),items=r.requests||[];
  if(!items.length){box.innerHTML='<div class="empty-state">No support requests found.</div>';return;}
  box.innerHTML=items.map(x=>`<article class="need-row"><strong>${escapeHTML(x.subject||x.requestId)}</strong><small>${escapeHTML(x.category||"")} · ${escapeHTML(x.status||"Pending")}</small><p>${escapeHTML(x.description||"")}</p><label class="muted">Update status<select data-request="${escapeHTML(x.requestId)}" class="support-status"><option>Pending</option><option>Under Review</option><option>Resolved</option><option>Rejected</option></select></label><button class="btn btn-outline support-update" data-id="${escapeHTML(x.requestId)}" style="margin-top:9px">Save status</button></article>`).join("");
  box.querySelectorAll(".support-update").forEach(b=>b.onclick=async()=>{
   const id=b.dataset.id,status=box.querySelector(`[data-request="${CSS.escape(id)}"]`).value;
   try{
    await api("updateSupportRequest","POST",{requestId:id,status});
    toast("Support request updated.");
    await loadSupportRequests();
   }catch(e){toast(e.message);}
  });
 }catch(e){box.textContent=e.message;}
}

function renderBundles(items){
 const c=$("bundle-list");
 if(!c)return;
 setText("bundle-count",`${items.length} bundles`);
 if(!items.length){c.innerHTML='<div class="empty-state"><strong>No bundles yet</strong><p>New donation bundles will appear here.</p></div>';return;}
 c.innerHTML=items.map(b=>{
  const id=b.bundleId||b.id,status=b.status||"available";
  return `<article class="bundle-row"><div><strong>${escapeHTML(id)}</strong><small>${escapeHTML(b.pointName||b.pointId||"Collection point")}</small><span class="status ${escapeHTML(status)}">${escapeHTML(status.replaceAll("_"," "))}</span></div><div class="bundle-qty"><b>${escapeHTML(b.blankets??0)} blankets</b>${escapeHTML(b.jackets??0)} jackets</div></article>`;
 }).join("");
}

function renderShelters(items){
 const c=$("shelter-list");
 if(!c)return;
 if(!items.length){c.innerHTML='<div class="empty-state compact">No shelter data available.</div>';return;}
 c.innerHTML=items.map(s=>`<article class="need-row">${s.urgent?'<span class="urgent">URGENT PRIORITY</span>':""}<strong>${escapeHTML(s.name||s.shelterId||s.id)}</strong><small>${escapeHTML(s.area||"")}</small><small>Blankets: ${escapeHTML(s.needBlankets??0)} · Jackets: ${escapeHTML(s.needJackets??0)}</small><small>People: ${escapeHTML(s.people??0)}</small></article>`).join("");
}

/* ACTIVITY FEED FIX */

function activityActionLabel(value){
 const labels={
  bundle_created:"Donation bundle created",
  claim_bundle:"Bundle claimed",
  bundle_claimed:"Bundle claimed",
  mark_picked_up:"Bundle picked up",
  bundle_picked_up:"Bundle picked up",
  mark_delivered:"Bundle delivered",
  bundle_delivered:"Bundle delivered",
  release_claim:"Bundle claim released",
  claim_released:"Bundle claim released",
  update_need:"Shelter needs updated",
  shelter_need_updated:"Shelter needs updated",
  donation_recorded:"Donation recorded"
 };
 const key=String(value||"").toLowerCase().replace(/[\s-]+/g,"_");
 return labels[key]||String(value||"Activity").replaceAll("_"," ").replace(/\b\w/g,ch=>ch.toUpperCase());
}

function activityTime(x){
 const raw=x.createdAt||x.timestamp||x.time;
 if(!raw)return "";
 let d;
 if(typeof raw==="number"||/^\d+$/.test(String(raw)))d=new Date(Number(raw)<1e12?Number(raw)*1000:Number(raw));
 else d=new Date(raw);
 return Number.isNaN(d.getTime())?String(raw):d.toLocaleString([], {dateStyle:"medium",timeStyle:"short"});
}

function renderActivity(items){
 const c=$("activity-list");
 if(!c)return;
 const list=Array.isArray(items)?items:[];
 if(!list.length){
  c.innerHTML='<div class="empty-state compact">No recent activity found for this account yet.</div>';
  return;
 }
 c.innerHTML=list.map(x=>{
  const actor=x.actorName||x.name||"A BlanketRun member";
  const role=x.actorRole?String(x.actorRole).replaceAll("_"," "):"";
  const bundle=x.bundleId?` · Bundle ${escapeHTML(x.bundleId)}`:"";
  const shelter=x.shelterId?` · Shelter ${escapeHTML(x.shelterId)}`:"";
  const details=typeof x.details==="string"?x.details:(x.description||x.message||"");
  const meta=[role,activityTime(x)].filter(Boolean).join(" · ");
  return `<article class="activity-row"><span class="activity-dot"></span><div class="activity-copy"><strong>${escapeHTML(activityActionLabel(x.action||x.event))}</strong><small>By ${escapeHTML(actor)}${meta?` · ${escapeHTML(meta)}`:""}${bundle}${shelter}</small>${details?`<small>${escapeHTML(details)}</small>`:""}</div></article>`;
 }).join("");
}

async function loadActivity(){
 const action=isAdmin()?"getActivityLogs":"getMyActivity";
 try{
  const result=await api(action,"GET",{limit:50});
  renderActivity(result.logs||result.activities||[]);
 }catch(e){
  console.warn("Activity feed:",e.message);
  const c=$("activity-list");
  if(c)c.innerHTML=`<div class="empty-state compact">Activity could not be loaded: ${escapeHTML(e.message)}</div>`;
 }
}

function renderStats(s){
 setText("stat-total",s.totalBundles??0);
 setText("stat-available",s.availableBundles??0);
 setText("stat-delivered",s.deliveredBundles??0);
 setText("stat-urgent",s.urgentShelters??0);
}

async function findMatches(){
 const c=$("match-results");
 if(!c)return;
 try{
  if(!isAdmin()&&!isVolunteer())throw Error("Smart matching is available to admins and volunteers.");
  c.innerHTML='<p class="muted">Finding the best matches…</p>';
  const r=await api("getMatches"),items=r.recommendations||[];
  if(!items.length){c.innerHTML='<div class="empty-state">No matching recommendations available right now.</div>';return;}
  c.innerHTML=items.map(x=>`<article class="match-item"><div><strong>${escapeHTML(x.bundleId)}</strong><p>Recommended shelter: ${escapeHTML(x.recommendedShelter||x.shelterId)}</p><small>${escapeHTML(x.priority||"Suggested match")}</small></div><div><strong>Match score: ${escapeHTML(x.score??"—")}</strong><p>${escapeHTML(x.recommendedQuantities?.blankets??0)} blankets · ${escapeHTML(x.recommendedQuantities?.jackets??0)} jackets</p></div></article>`).join("");
 }catch(e){c.textContent=e.message;}
}

async function refresh(){
 const token=localStorage.getItem("access_token");
 if(!token){
  setText("user-label","Guest volunteer");
  setText("auth-status","Not signed in");
  $("login-btn")?.classList.remove("hidden");
  $("logout-btn")?.classList.add("hidden");
  renderActivity([]);
  return;
 }
 $("login-btn")?.classList.add("hidden");
 $("logout-btn")?.classList.remove("hidden");
 try{
  const active=await loadProfile();
  if(!active)return;
  const board=await api("getBoard","GET");
  boardData={points:board.points||[],shelters:board.shelters||[],bundles:board.bundles||[]};
  renderRoleWorkspace();
  renderBundles(boardData.bundles);
  renderShelters(boardData.shelters);
  if(isAdmin()){
   try{
    const s=await api("getStats","GET");
    renderStats(s.statistics||{});
   }catch(e){console.warn("Stats:",e.message);}
  }else{
   renderStats({
    totalBundles:board.totalBundles??boardData.bundles.length,
    availableBundles:boardData.bundles.filter(x=>x.status==="available").length,
    deliveredBundles:boardData.bundles.filter(x=>x.status==="delivered").length,
    urgentShelters:boardData.shelters.filter(x=>x.urgent).length
   });
  }
  await loadActivity();
 }catch(e){
  console.error("Dashboard:",e);
  toast(e.message);
 }
}

$("login-btn")?.addEventListener("click",login);
$("logout-btn")?.addEventListener("click",logout);
$("refresh-btn")?.addEventListener("click",refresh);
$("match-btn")?.addEventListener("click",findMatches);

document.querySelectorAll(".nav-link").forEach(a=>a.addEventListener("click",()=>{
 document.querySelectorAll(".nav-link").forEach(x=>x.classList.remove("active"));
 a.classList.add("active");
}));

async function startApp(){
 try{await handleCallback();}
 catch(e){console.error(e);toast(e.message);}
 await refresh();
}

startApp();
/* =========================================
   BLANKETRUN — SIDEBAR CONTROLS
========================================= */

(function setupSidebar() {
  const toggle = $("sidebar-toggle");
  const close = $("sidebar-close");
  const backdrop = $("sidebar-backdrop");

  function isMobile() {
    return window.innerWidth <= 760;
  }

  function openSidebar() {
    if (isMobile()) {
      document.body.classList.add("mobile-sidebar-open");
    } else {
      document.body.classList.remove("sidebar-collapsed");
    }
    toggle?.setAttribute("aria-expanded", "true");
  }

  function closeSidebar() {
    document.body.classList.remove("mobile-sidebar-open");

    if (!isMobile()) {
      document.body.classList.add("sidebar-collapsed");
    }

    toggle?.setAttribute("aria-expanded", "false");
  }

  toggle?.addEventListener("click", () => {
    if (isMobile()) {
      document.body.classList.toggle("mobile-sidebar-open");
      toggle.setAttribute(
        "aria-expanded",
        document.body.classList.contains("mobile-sidebar-open")
      );
    } else {
      document.body.classList.toggle("sidebar-collapsed");
      toggle.setAttribute(
        "aria-expanded",
        !document.body.classList.contains("sidebar-collapsed")
      );
    }
  });

  close?.addEventListener("click", closeSidebar);
  backdrop?.addEventListener("click", closeSidebar);

  document.querySelectorAll(".nav-link").forEach(link => {
    link.addEventListener("click", () => {
      if (isMobile()) closeSidebar();
    });
  });

  document.addEventListener("keydown", event => {
    if (event.key === "Escape") closeSidebar();
  });

  window.addEventListener("resize", () => {
    if (!isMobile()) {
      document.body.classList.remove("mobile-sidebar-open");
    }
  });
})();


/* =========================================
   BLANKETRUN — ADMIN USER APPROVAL SYSTEM
========================================= */

// Replace the original admin workspace with this expanded version.
function renderAdmin(area) {
  area.innerHTML = `
    <div class="panel">
      <span class="eyebrow">ADMIN WORKSPACE</span>
      <h2>User approval management</h2>
      <p class="panel-sub">
        Review new account requests and approve or reject access.
      </p>

      <button class="btn btn-primary" id="pending-load">
        Load pending users
      </button>

      <div id="pending-users-list" class="shelter-list"
           style="margin-top:15px"></div>
    </div>

    <div class="panel" style="margin-top:20px">
      <span class="eyebrow">SUPPORT</span>
      <h2>Support request management</h2>
      <p class="panel-sub">
        Review incoming questions, problems and complaints.
      </p>

      <button class="btn btn-primary" id="support-load">
        Load support requests
      </button>

      <div id="support-list" class="shelter-list"
           style="margin-top:15px"></div>
    </div>
  `;

  $("pending-load").onclick = loadPendingUsers;
  $("support-load").onclick = loadSupportRequests;

  loadPendingUsers();
}


// Load accounts waiting for admin approval.
async function loadPendingUsers() {
  const box = $("pending-users-list");
  if (!box) return;

  box.innerHTML = '<p class="muted">Loading pending accounts…</p>';

  try {
    const result = await api("getPendingUsers", "GET");
    const users = result.users || [];

    if (!users.length) {
      box.innerHTML =
        '<div class="empty-state">No pending account requests.</div>';
      return;
    }

    box.innerHTML = users.map(user => {
      const id = user.userId || "";
      const requestedRole = user.requestedRole || "volunteer";

      return `
        <article class="need-row">
          <strong>${escapeHTML(user.name || "New user")}</strong>

          <small>Email: ${escapeHTML(user.email || "Not provided")}</small>
          <small>Requested role: ${escapeHTML(requestedRole)}</small>
          <small>User ID: ${escapeHTML(id)}</small>

          <label style="display:block;margin-top:12px">
            Account role
            <select class="approval-role"
                    data-user="${escapeHTML(id)}">
              <option value="volunteer"
                ${requestedRole === "volunteer" ? "selected" : ""}>
                Volunteer
              </option>
              <option value="shelter"
                ${requestedRole === "shelter" ? "selected" : ""}>
                Shelter
              </option>
              <option value="collection_point"
                ${requestedRole === "collection_point" ? "selected" : ""}>
                Collection Point
              </option>
            </select>
          </label>

          <label style="display:block;margin-top:10px">
            Shelter ID (required for shelter accounts)
            <input class="approval-shelter"
                   data-user="${escapeHTML(id)}"
                   value="${escapeHTML(user.shelterId || "")}"
                   placeholder="Enter shelter ID">
          </label>

          <label style="display:block;margin-top:10px">
            Collection Point ID (required for collection point accounts)
            <input class="approval-point"
                   data-user="${escapeHTML(id)}"
                   value="${escapeHTML(user.pointId || "")}"
                   placeholder="Enter collection point ID">
          </label>

          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px">
            <button class="btn btn-primary approve-user"
                    data-id="${escapeHTML(id)}">
              Approve
            </button>

            <button class="btn btn-outline reject-user"
                    data-id="${escapeHTML(id)}">
              Reject
            </button>
          </div>
        </article>
      `;
    }).join("");

    box.querySelectorAll(".approve-user").forEach(button => {
      button.onclick = async () => {
        const id = button.dataset.id;
        const role = box.querySelector(
          `.approval-role[data-user="${CSS.escape(id)}"]`
        ).value;

        const shelterId = box.querySelector(
          `.approval-shelter[data-user="${CSS.escape(id)}"]`
        ).value.trim();

        const pointId = box.querySelector(
          `.approval-point[data-user="${CSS.escape(id)}"]`
        ).value.trim();

        if (role === "shelter" && !shelterId) {
          toast("Enter the shelter ID before approving.");
          return;
        }

        if (role === "collection_point" && !pointId) {
          toast("Enter the collection point ID before approving.");
          return;
        }

        if (!confirm("Approve this user's account?")) return;

        button.disabled = true;

        try {
          const payload = {
            userId: id,
            role: role,
            status: "active"
          };

          if (role === "shelter") payload.shelterId = shelterId;
          if (role === "collection_point") payload.pointId = pointId;

          await api("approveUser", "POST", payload);

          toast("User approved successfully.");
          await loadPendingUsers();
        } catch (error) {
          toast(error.message);
          button.disabled = false;
        }
      };
    });

    box.querySelectorAll(".reject-user").forEach(button => {
      button.onclick = async () => {
        const id = button.dataset.id;

        if (!confirm("Are you sure you want to reject this request?")) {
          return;
        }

        const reason = prompt(
          "Optional rejection reason:",
          ""
        );

        if (reason === null) return;

        button.disabled = true;

        try {
          await api("rejectUser", "POST", {
            userId: id,
            rejectionReason: reason
          });

          toast("Account request rejected.");
          await loadPendingUsers();
        } catch (error) {
          toast(error.message);
          button.disabled = false;
        }
      };
    });

  } catch (error) {
    box.innerHTML =
      `<div class="empty-state">${escapeHTML(error.message)}</div>`;
  }
}
