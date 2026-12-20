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
    const area = getWorkspace();

    area.innerHTML = `
        <div class="panel">
            <span class="eyebrow">ACCOUNT STATUS</span>
            <h2>Your account is awaiting approval</h2>
            <p id="approval-message" class="panel-sub">
                Your request is waiting for administrator approval.
            </p>
            <button class="btn btn-primary" id="check-profile">
                Check status again
            </button>
        </div>
    `;

    $("check-profile").onclick = async function(){
        const button = $("check-profile");
        const message = $("approval-message");

        button.disabled = true;
        button.textContent = "Checking...";

        try {
            const result = await api("getMyProfile", "POST");

            if (!result.registered) {
                showAccessRequest();
                return;
            }

            currentProfile = result.profile;

            if (currentProfile.status === "active") {
                await refresh();
            } else {
                message.textContent =
                    "Your account is still waiting for administrator approval.";
            }

        } catch(error) {
            message.textContent = "Error: " + error.message;
        } finally {
            if ($("check-profile")) {
                $("check-profile").disabled = false;
                $("check-profile").textContent = "Check status again";
            }
        }
    };
}

async function loadProfile(){
    try {
        const result = await api("getMyProfile", "POST");

        if (!result.registered) {
            currentProfile = null;
            showAccessRequest();
            return false;
        }

        currentProfile = result.profile;

        if (!currentProfile || currentProfile.status !== "active") {
            showPendingStatus();
            return false;
        }

        return true;

    } catch(error) {
        console.error("Profile loading error:", error);
        throw error;
    }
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
function activityTime(x){const raw=x.createdAt||x.timestamp||x.time;if(!raw)return "";let d;if(typeof raw==="number"||/^\d+$/.test(String(raw)))d=new Date(Number(raw)<1e12?Number(raw)*1000:Number(raw));else d=new Date(raw);return Number.isNaN(d.getTime())?String(raw):d.toLocaleString([],{dateStyle:"medium",timeStyle:"short"});}
function renderActivity(items){const c=$("activity-list");if(!c)return;const list=Array.isArray(items)?items:[];if(!list.length){c.innerHTML='<div class="empty-state compact">No recent activity found for this account yet.</div>';return;}c.innerHTML=list.map(x=>{const actor=x.actorName||x.name||"A BlanketRun member";const role=x.actorRole?String(x.actorRole).replaceAll("_"," "):"";const bundle=x.bundleId?` · Bundle ${escapeHTML(x.bundleId)}`:"";const shelter=x.shelterId?` · Shelter ${escapeHTML(x.shelterId)}`:"";const details=typeof x.details==="string"?x.details:(x.description||x.message||"");const meta=[role,activityTime(x)].filter(Boolean).join(" · ");return `<article class="activity-row"><span class="activity-dot"></span><div class="activity-copy"><strong>${escapeHTML(activityActionLabel(x.action||x.event))}</strong><small>By ${escapeHTML(actor)}${meta?` · ${escapeHTML(meta)}`:""}${bundle}${shelter}</small>${details?`<small>${escapeHTML(details)}</small>`:""}</div></article>`;}).join("");}
async function loadActivity(){const action=isAdmin()?"getActivityLogs":"getMyActivity";try{const result=await api(action,"GET",{limit:50});renderActivity(result.logs||result.activities||[]);}catch(e){console.warn("Activity feed:",e.message);const c=$("activity-list");if(c)c.innerHTML=`<div class="empty-state compact">Activity could not be loaded: ${escapeHTML(e.message)}</div>`;}}
function renderStats(s){setText("stat-total",s.totalBundles??0);setText("stat-available",s.availableBundles??0);setText("stat-delivered",s.deliveredBundles??0);setText("stat-urgent",s.urgentShelters??0);}
async function findMatches(){const c=$("match-results");if(!c)return;try{if(!isAdmin()&&!isVolunteer())throw Error("Smart matching is available to admins and volunteers.");c.innerHTML='<p class="muted">Finding the best matches…</p>';const r=await api("getMatches"),items=r.recommendations||[];if(!items.length){c.innerHTML='<div class="empty-state">No matching recommendations available right now.</div>';return;}c.innerHTML=items.map(x=>`<article class="match-item"><div><strong>${escapeHTML(x.bundleId)}</strong><p>Recommended shelter: ${escapeHTML(x.recommendedShelter||x.shelterId)}</p><small>${escapeHTML(x.priority||"Suggested match")}</small></div><div><strong>Match score: ${escapeHTML(x.score??"—")}</strong><p>${escapeHTML(x.recommendedQuantities?.blankets??0)} blankets · ${escapeHTML(x.recommendedQuantities?.jackets??0)} jackets</p></div></article>`).join("");}catch(e){c.textContent=e.message;}}
async function refresh(){const token=localStorage.getItem("access_token");if(!token){setText("user-label","Guest volunteer");setText("auth-status","Not signed in");$("login-btn")?.classList.remove("hidden");$("logout-btn")?.classList.add("hidden");renderActivity([]);return;}$("login-btn")?.classList.add("hidden");$("logout-btn")?.classList.remove("hidden");try{const active=await loadProfile();if(!active)return;const board=await api("getBoard","GET");boardData={points:board.points||[],shelters:board.shelters||[],bundles:board.bundles||[]};renderRoleWorkspace();renderBundles(boardData.bundles);renderShelters(boardData.shelters);if(isAdmin()){try{const s=await api("getStats","GET");renderStats(s.statistics||{});}catch(e){console.warn("Stats:",e.message);}}else{renderStats({totalBundles:board.totalBundles??boardData.bundles.length,availableBundles:boardData.bundles.filter(x=>x.status==="available").length,deliveredBundles:boardData.bundles.filter(x=>x.status==="delivered").length,urgentShelters:boardData.shelters.filter(x=>x.urgent).length});}await loadActivity();}catch(e){console.error("Dashboard:",e);toast(e.message);}}

// ---- Workspace helpers ----
function timeLabel(value){if(!value)return "—";const d=new Date(typeof value==="number"?(value<1e12?value*1000:value):value);return Number.isNaN(d.getTime())?String(value):d.toLocaleString();}
function renderHistoryList(items,kind="bundle"){if(!Array.isArray(items)||!items.length)return '<div class="empty-state compact">No history available yet.</div>';return items.map(x=>{const id=x.bundleId||x.requestId||x.sk||"Record";const qty=kind==="donation"?`${escapeHTML(x.details?.blankets??x.blankets??0)} blankets · ${escapeHTML(x.details?.jackets??x.jackets??0)} jackets`:`${escapeHTML(x.blankets??0)} blankets · ${escapeHTML(x.jackets??0)} jackets`;const status=x.status?`<span class="status ${escapeHTML(String(x.status).toLowerCase().replaceAll(" ","_"))}">${escapeHTML(x.status)}</span>`:"";return `<article class="need-row"><strong>${escapeHTML(id)}</strong><small>${qty}</small><small>${escapeHTML(x.shelterId||x.pointId||"")}</small><small>${escapeHTML(timeLabel(x.createdAt||x.timestamp||x.deliveredAt))}</small>${status}</article>`;}).join("");}
async function loadDonationHistory(){const box=$("donation-history");if(!box)return;box.innerHTML='<p class="muted">Loading donation history…</p>';try{const r=await api("getDonationHistory","GET");box.innerHTML=renderHistoryList(r.history||[],"donation");}catch(e){box.innerHTML=`<div class="empty-state compact">${escapeHTML(e.message)}</div>`;}}
async function loadDeliveryHistory(){const box=$("delivery-history");if(!box)return;box.innerHTML='<p class="muted">Loading delivery history…</p>';try{const r=await api("getDeliveryHistory","GET");box.innerHTML=renderHistoryList(r.history||[],"bundle");}catch(e){box.innerHTML=`<div class="empty-state compact">${escapeHTML(e.message)}</div>`;}}
function renderCollectionPoint(area){
 area.innerHTML=`<div class="panel"><span class="eyebrow">COLLECTION POINT</span><h2>Manage donations & inventory</h2><div id="inventory-box"><p class="muted">Loading inventory…</p></div><form id="stock-form" class="action-form"><h3>Record incoming donation</h3><label>Blankets received<input type="number" name="blankets" min="0" value="0" required></label><label>Jackets received<input type="number" name="jackets" min="0" value="0" required></label><button class="btn btn-primary">Add stock</button></form><form id="bundle-form" class="action-form"><h3>Create a donation bundle</h3><label>Blankets<input type="number" name="blankets" min="0" value="0" required></label><label>Jackets<input type="number" name="jackets" min="0" value="0" required></label><label>Notes<input name="notes" maxlength="1000" placeholder="Optional details"></label><button class="btn btn-primary">Create bundle</button></form></div><div class="panel"><div class="panel-heading"><div><span class="eyebrow">RECORDS</span><h2>Donation history</h2></div><button class="btn btn-outline" id="history-refresh">Refresh</button></div><div id="donation-history" class="shelter-list"></div></div>`;
 loadInventory();loadDonationHistory();$("history-refresh").onclick=loadDonationHistory;
 $("stock-form").onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target),blankets=Number(f.get("blankets")),jackets=Number(f.get("jackets"));if(blankets+jackets<=0){toast("Enter at least one donation item.");return;}try{await api("recordDonation","POST",{blankets,jackets});toast("Donation stock added to inventory.");e.target.reset();await loadInventory();await loadDonationHistory();}catch(err){toast(err.message);}};
 $("bundle-form").onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target),blankets=Number(f.get("blankets")),jackets=Number(f.get("jackets"));if(blankets+jackets<=0){toast("Enter at least one item for the bundle.");return;}try{await api("createBundle","POST",{blankets,jackets,notes:f.get("notes")});toast("Donation bundle created.");e.target.reset();await refresh();}catch(err){toast(err.message);}};
}
function renderVolunteer(area){
 const options=boardData.shelters.map(s=>`<option value="${escapeHTML(s.shelterId||s.id)}">${escapeHTML(s.name||s.shelterId||s.id)}${s.area?" — "+escapeHTML(s.area):""}</option>`).join("");
 area.innerHTML=`<div class="panel"><span class="eyebrow">VOLUNTEER WORKSPACE</span><h2>Delivery actions</h2><p class="panel-sub">Choose an available bundle, assign it to a shelter, collect it and verify handover using the shelter's code.</p><div class="action-form"><label>Bundle ID<input id="action-bundle-id" placeholder="Paste bundle ID" required></label><label>Delivery shelter<select id="action-shelter-id"><option value="">Choose a shelter</option>${options}</select></label><button class="btn btn-primary" id="claim-action">Claim bundle</button><button class="btn btn-outline" id="pickup-action">Mark picked up</button><label>Handover code<input id="handover-code" inputmode="numeric" maxlength="6" placeholder="6-digit code"></label><button class="btn btn-dark" id="deliver-action">Confirm delivery</button><button class="btn btn-outline" id="release-action">Release claim</button></div></div><div class="panel"><div class="panel-heading"><div><span class="eyebrow">YOUR RECORDS</span><h2>Delivery history</h2></div><button class="btn btn-outline" id="delivery-refresh">Refresh</button></div><div id="delivery-history" class="shelter-list"></div></div>`;
 const bid=()=>$("action-bundle-id").value.trim();
 $("claim-action").onclick=async()=>{try{await api("claimBundle","POST",{bundleId:bid(),shelterId:$("action-shelter-id").value});toast("Bundle claimed.");await refresh();}catch(e){toast(e.message);}};
 $("pickup-action").onclick=async()=>{try{await api("markPickedUp","POST",{bundleId:bid()});toast("Bundle marked as picked up.");await refresh();}catch(e){toast(e.message);}};
 $("deliver-action").onclick=async()=>{try{await api("markDelivered","POST",{bundleId:bid(),handoverCode:$("handover-code").value.trim()});toast("Delivery confirmed.");await refresh();}catch(e){toast(e.message);}};
 $("release-action").onclick=async()=>{if(!confirm("Release this bundle claim? Confirm that any picked-up items have been returned."))return;try{await api("releaseClaim","POST",{bundleId:bid(),itemsReturned:true});toast("Bundle claim released.");await refresh();}catch(e){toast(e.message);}};
 $("delivery-refresh").onclick=loadDeliveryHistory;loadDeliveryHistory();
}
// ---- Shelter workspace ----

function renderShelter(area){
 const sid=currentProfile.shelterId||currentProfile.shelterID||"";
 const shelter=boardData.shelters.find(s=>(s.shelterId||s.id)===sid);

 area.innerHTML=`
 <div class="panel">
  <span class="eyebrow">SHELTER WORKSPACE</span>
  <h2>Update shelter requirements</h2>
  ${shelter?`<p class="panel-sub">${escapeHTML(shelter.name||sid)} · ${escapeHTML(shelter.area||"")}</p>`:""}
  <form id="need-form" class="action-form">
   <label>Blankets required<input type="number" name="needBlankets" min="0" value="${escapeHTML(shelter?.needBlankets??0)}" required></label>
   <label>Jackets required<input type="number" name="needJackets" min="0" value="${escapeHTML(shelter?.needJackets??0)}" required></label>
   <label>People to support<input type="number" name="people" min="0" value="${escapeHTML(shelter?.people??0)}" required></label>
   <label class="check-label"><span>Priority</span><span><input type="checkbox" name="urgent" ${shelter?.urgent?"checked":""}> Mark as urgent</span></label>
   <button class="btn btn-primary">Save requirements</button>
  </form>
 </div>
 <div class="panel">
  <div class="panel-heading">
   <div><span class="eyebrow">DELIVERY TRACKING</span><h2>Incoming & delivered donations</h2></div>
   <button class="btn btn-outline" id="shelter-refresh">Refresh</button>
  </div>
  <div id="shelter-deliveries" class="shelter-list"></div>
 </div>
 <div class="panel">
  <h2>Contact support</h2>
  <form id="support-form" class="action-form">
   <label>Category<select name="category"><option value="contact">General contact</option><option value="problem">Report a problem</option><option value="complaint">Complaint</option></select></label>
   <label>Subject<input name="subject" maxlength="120" required></label>
   <label class="full-field">Description<input name="description" maxlength="2000" required></label>
   <button class="btn btn-primary">Submit request</button>
  </form>
 </div>`;

 $("need-form").onsubmit=async e=>{
  e.preventDefault();
  if(!sid){toast("Your shelter account has no shelter ID assigned. Contact an administrator.");return;}
  const f=new FormData(e.target);
  try{
   await api("updateNeed","POST",{
    shelterId:sid,
    needBlankets:Number(f.get("needBlankets")),
    needJackets:Number(f.get("needJackets")),
    people:Number(f.get("people")),
    urgent:f.get("urgent")==="on"
   });
   toast("Shelter requirements updated.");
   await refresh();
  }catch(err){toast(err.message);}
 };

 $("shelter-refresh").onclick=loadShelterDetails;

 $("support-form").onsubmit=async e=>{
  e.preventDefault();
  const f=new FormData(e.target);
  try{
   await api("submitSupportRequest","POST",{
    category:f.get("category"),
    subject:f.get("subject"),
    description:f.get("description")
   });
   toast("Support request submitted.");
   e.target.reset();
  }catch(err){toast(err.message);}
 };

 loadShelterDetails();
}

async function loadShelterDetails(){
 const box=$("shelter-deliveries");
 if(!box)return;

 box.innerHTML='<p class="muted">Loading delivery information…</p>';

 try{
  const r=await api("getShelter","GET");
  const incoming=r.incomingDonations||[];
  const delivered=r.deliveredDonations||[];

  box.innerHTML=`
   <h3>Incoming donations</h3>
   ${incoming.length?incoming.map(b=>`
    <article class="need-row">
     <strong>${escapeHTML(b.bundleId)}</strong>
     <small>${escapeHTML(b.status||"")}</small>
     <small>${escapeHTML(b.blankets??0)} blankets · ${escapeHTML(b.jackets??0)} jackets</small>
     <div class="handover-code">Handover code: <b>${escapeHTML(b.handoverCode||"Not available")}</b></div>
    </article>`).join(""):'<div class="empty-state compact">No incoming deliveries right now.</div>'}
   <h3>Delivered donations</h3>
   ${renderHistoryList(delivered,"bundle")}
  `;
 }catch(e){
  box.innerHTML=`<div class="empty-state compact">${escapeHTML(e.message)}</div>`;
 }
}

// ---- Public dashboard lists ----

function renderBundles(items){
 const box=$("bundle-list");
 if(!box)return;

 if(!items.length){
  box.innerHTML='<div class="empty-state">No donation bundles available yet.</div>';
  return;
 }

 box.innerHTML=items.map(b=>`
  <article class="bundle-card">
   <div class="bundle-top">
    <strong>${escapeHTML(b.bundleId||"Bundle")}</strong>
    <span class="status ${escapeHTML(String(b.status||"available").toLowerCase())}">${escapeHTML(b.status||"Available")}</span>
   </div>
   <p>${escapeHTML(b.blankets??0)} blankets · ${escapeHTML(b.jackets??0)} jackets</p>
   <small>Collection point: ${escapeHTML(b.pointId||"Not specified")}</small>
   ${b.shelterId?`<small>Assigned shelter: ${escapeHTML(b.shelterId)}</small>`:""}
  </article>
 `).join("");
}

function renderShelters(items){
 const box=$("shelter-list");
 if(!box)return;

 if(!items.length){
  box.innerHTML='<div class="empty-state">No shelters have been added yet.</div>';
  return;
 }

 box.innerHTML=items.map(s=>`
  <article class="shelter-card">
   <div class="bundle-top">
    <strong>${escapeHTML(s.name||s.shelterId||s.id)}</strong>
    ${s.urgent?'<span class="status urgent">Urgent</span>':""}
   </div>
   <small>${escapeHTML(s.area||"Area not specified")}</small>
   <p>${escapeHTML(s.people??0)} people need support</p>
   <p>${escapeHTML(s.needBlankets??0)} blankets · ${escapeHTML(s.needJackets??0)} jackets needed</p>
  </article>
 `).join("");
}

function activityActionLabel(action){
 const labels={
  bundle_created:"Donation bundle created",
  bundle_claimed:"Bundle claimed by volunteer",
  bundle_picked_up:"Bundle picked up",
  bundle_delivered:"Bundle delivered",
  bundle_released:"Bundle claim released",
  donation_recorded:"New donation recorded",
  shelter_need_updated:"Shelter requirements updated",
  user_approved:"Account approved",
  support_request_submitted:"Support request submitted"
 };
 return labels[action]||String(action||"Activity").replaceAll("_"," ");
}
// ---- Collection point inventory ----

async function loadInventory(){
 const box=$("inventory-box");
 if(!box)return;

 box.innerHTML='<p class="muted">Loading inventory…</p>';

 try{
  const r=await api("getInventory","GET");
  const inventory=r.inventory||r.items||[];

  if(!inventory.length){
   box.innerHTML='<div class="empty-state compact">No inventory recorded yet.</div>';
   return;
  }

  box.innerHTML=`
   <h3>Current stock</h3>
   ${inventory.map(item=>`
    <article class="need-row">
     <strong>${escapeHTML(item.itemType||item.item||item.name||"Item")}</strong>
     <span>${escapeHTML(item.quantity??item.available??0)} available</span>
    </article>
   `).join("")}
  `;
 }catch(e){
  box.innerHTML=`<div class="empty-state compact">${escapeHTML(e.message)}</div>`;
 }
}

// ---- Admin workspace ----

function renderAdmin(area){
 area.innerHTML=`
  <div class="panel">
   <span class="eyebrow">ADMINISTRATION</span>
   <h2>Account approval centre</h2>
   <p class="panel-sub">Review new account requests and approve or reject access.</p>
   <button class="btn btn-outline" id="pending-refresh">Refresh requests</button>
   <div id="pending-users"><p class="muted">Loading requests…</p></div>
  </div>

  <div class="panel">
   <span class="eyebrow">SUPPORT</span>
   <h2>Support requests</h2>
   <button class="btn btn-outline" id="support-refresh">Refresh requests</button>
   <div id="admin-support-list"><p class="muted">Load support requests to view them.</p></div>
  </div>
 `;

 $("pending-refresh").onclick=loadPendingUsers;
 $("support-refresh").onclick=loadAdminSupport;
 loadPendingUsers();
}

// ---- Pending account requests ----

async function loadPendingUsers(){
 const box=$("pending-users");
 if(!box)return;

 box.innerHTML='<p class="muted">Loading pending accounts…</p>';

 try{
  const r=await api("getPendingUsers","GET");
  const users=r.users||[];

  if(!users.length){
   box.innerHTML='<div class="empty-state compact">There are no pending account requests.</div>';
   return;
  }

  box.innerHTML=users.map(u=>`
   <article class="admin-user-card">
    <div>
     <strong>${escapeHTML(u.name||u.email||u.userId)}</strong>
     <small>${escapeHTML(u.email||"")}</small>
     <small>Requested role: ${escapeHTML(u.requestedRole||u.role||"Not specified")}</small>
     <small>User ID: ${escapeHTML(u.userId)}</small>
    </div>

    <div class="action-form">
     <label>Assign role
      <select class="admin-role" data-user="${escapeHTML(u.userId)}">
       <option value="volunteer">Volunteer</option>
       <option value="shelter">Shelter</option>
       <option value="collection_point">Collection point</option>
       <option value="admin">Admin</option>
      </select>
     </label>

     <label>Shelter ID
      <input class="admin-shelter" data-user="${escapeHTML(u.userId)}" placeholder="Required for shelter">
     </label>

     <label>Collection point ID
      <input class="admin-point" data-user="${escapeHTML(u.userId)}" placeholder="Required for collection point">
     </label>

     <button class="btn btn-primary approve-user" data-user="${escapeHTML(u.userId)}">Approve</button>
     <button class="btn btn-outline reject-user" data-user="${escapeHTML(u.userId)}">Reject</button>
    </div>
   </article>
  `).join("");

  box.querySelectorAll(".approve-user").forEach(button=>{
   button.onclick=()=>approveAccount(button.dataset.user);
  });

  box.querySelectorAll(".reject-user").forEach(button=>{
   button.onclick=()=>rejectAccount(button.dataset.user);
  });

 }catch(e){
  box.innerHTML=`<div class="empty-state compact">Could not load pending accounts: ${escapeHTML(e.message)}</div>`;
 }
}

async function approveAccount(userId){
 const role=document.querySelector(`.admin-role[data-user="${CSS.escape(userId)}"]`)?.value;
 const shelterId=document.querySelector(`.admin-shelter[data-user="${CSS.escape(userId)}"]`)?.value.trim();
 const pointId=document.querySelector(`.admin-point[data-user="${CSS.escape(userId)}"]`)?.value.trim();

 if(!role){
  toast("Please select a role.");
  return;
 }

 if(role==="shelter"&&!shelterId){
  toast("Enter the shelter ID.");
  return;
 }

 if(role==="collection_point"&&!pointId){
  toast("Enter the collection point ID.");
  return;
 }

 if(!confirm(`Approve this account as ${role.replaceAll("_"," ")}?`))return;

 try{
  await api("approveUser","POST",{
   userId,
   role,
   status:"active",
   ...(role==="shelter"?{shelterId}:{}),
   ...(role==="collection_point"?{pointId}:{})
  });

  toast("Account approved successfully.");
  await loadPendingUsers();
 }catch(e){
  toast(e.message);
 }
}

async function rejectAccount(userId){
 if(!confirm("Are you sure you want to reject this account request?"))return;

 const reason=prompt("Optional rejection reason:")||"";

 try{
  await api("rejectUser","POST",{userId,rejectionReason:reason});
  toast("Account request rejected.");
  await loadPendingUsers();
 }catch(e){
  toast(e.message);
 }
}

// ---- Admin support request management ----

async function loadAdminSupport(){
 const box=$("admin-support-list");
 if(!box)return;

 box.innerHTML='<p class="muted">Loading support requests…</p>';

 try{
  const r=await api("getSupportRequests","GET");
  const requests=r.requests||[];

  if(!requests.length){
   box.innerHTML='<div class="empty-state compact">No support requests found.</div>';
   return;
  }

  box.innerHTML=requests.map(x=>`
   <article class="admin-user-card">
    <div>
     <strong>${escapeHTML(x.subject||"Support request")}</strong>
     <small>${escapeHTML(x.category||"General")}</small>
     <p>${escapeHTML(x.description||x.message||"")}</p>
     <small>Status: ${escapeHTML(x.status||"open")}</small>
     <small>Request ID: ${escapeHTML(x.requestId||x.id||"")}</small>
    </div>
    <div class="action-form">
     <select class="support-status" data-request="${escapeHTML(x.requestId||x.id||"")}">
      <option value="open">Open</option>
      <option value="in_progress">In progress</option>
      <option value="resolved">Resolved</option>
      <option value="closed">Closed</option>
     </select>
     <button class="btn btn-primary update-support" data-request="${escapeHTML(x.requestId||x.id||"")}">Update status</button>
    </div>
   </article>
  `).join("");

  box.querySelectorAll(".update-support").forEach(button=>{
   button.onclick=async()=>{
    const requestId=button.dataset.request;
    const status=box.querySelector(`.support-status[data-request="${CSS.escape(requestId)}"]`)?.value;

    try{
     await api("updateSupportRequest","POST",{requestId,status});
     toast("Support request updated.");
     await loadAdminSupport();
    }catch(e){
     toast(e.message);
    }
   };
  });

 }catch(e){
  box.innerHTML=`<div class="empty-state compact">Could not load support requests: ${escapeHTML(e.message)}</div>`;
 }
}

// ---- App startup ----

async function startApp(){
 try{
  await handleCallback();
 }catch(e){
  console.error(e);
  toast(e.message);
 }

 $("login-btn")?.addEventListener("click",login);
 $("logout-btn")?.addEventListener("click",logout);

 if(localStorage.getItem("access_token")){
  await refresh();
 }else{
  await refresh();
 }

}

// Start BlanketRun
startApp();
