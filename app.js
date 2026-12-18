/*
  BlanketRun frontend configuration.
  1) Paste your Lambda Function URL into API_URL.
  2) Paste your Cognito User Pool ID, SPA App Client ID and Cognito domain after creating
     a SPA app client (do NOT put a Traditional web app client secret in browser code).
  3) The current Lambda Function URL is public (Auth NONE). Cognito sign-in in this UI
     does not secure the API until the backend validates Cognito JWTs.
*/
const CONFIG = {
  API_URL: "PASTE_YOUR_BLANKETRUN_LAMBDA_FUNCTION_URL_HERE",
  COGNITO_DOMAIN: "", // e.g. https://your-domain.auth.ap-southeast-2.amazoncognito.com
  CLIENT_ID: "",      // Use a SPA app client ID, no client secret
  REDIRECT_URI: window.location.origin + window.location.pathname,
  LOGOUT_URI: window.location.origin + window.location.pathname
};

const $ = (id) => document.getElementById(id);
const toast = (message) => { const el=$("toast"); el.textContent=message; el.classList.add("show"); setTimeout(()=>el.classList.remove("show"),3200); };
const configuredApi = () => CONFIG.API_URL.startsWith("https://") && !CONFIG.API_URL.includes("PASTE_");
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function api(action, method="POST", extra={}) {
  if (!configuredApi()) throw new Error("API URL not configured yet. Add your Lambda Function URL in app.js.");
  const opts = method === "GET" ? {} : {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...extra})};
  const url = method === "GET" ? CONFIG.API_URL : CONFIG.API_URL;
  const res = await fetch(url, opts);
  const data = await res.json();
  if (!res.ok || data.success === false) throw new Error(data.message || `Request failed (${res.status})`);
  return data;
}
function stat(id,value){$(id).textContent=value ?? 0;}
function renderBundles(items=[]){
  $("bundle-count").textContent=`${items.length} bundles`;
  $("bundle-list").innerHTML=items.length?items.map(b=>{
    const id=b.bundleId || (b.sk||"").replace("BUNDLE#","");
    const status=b.status||"available";
    return `<div class="bundle-row"><div><strong>${esc(id)}</strong><small>${esc(b.collectionPointName||b.collectionPoint||"Collection point")}</small><span class="status ${esc(status)}">${esc(status.replace("_"," "))}</span></div><div class="bundle-qty"><b>${Number(b.blankets||0)} blankets</b>${Number(b.jackets||0)} jackets</div></div>`;
  }).join(""):`<div class="empty-state compact"><strong>No bundles found</strong><p>Add donation bundles to your board to see them here.</p></div>`;
}
function renderShelters(items=[]){
  $("shelter-list").innerHTML=items.length?items.map(s=>{
    const id=s.shelterId||(s.sk||"").replace("SHELTER#","");
    return `<div class="need-row">${s.urgent?'<span class="urgent">URGENT</span>':""}<strong>${esc(s.name||s.shelterName||id)}</strong><small>${Number(s.needBlankets||0)} blankets needed · ${Number(s.needJackets||0)} jackets needed</small></div>`;
  }).join(""):`<div class="empty-state compact"><strong>No shelters found</strong><p>Shelter records will appear here.</p></div>`;
}
function renderActivity(items=[]){
  $("activity-list").innerHTML=items.length?items.slice(0,8).map(a=>`<div class="activity-row"><i class="activity-dot"></i><div><strong>${esc((a.action||"Update").replaceAll("_"," "))}</strong><small>${esc(a.bundleId||a.shelterId||"BlanketRun")} · ${esc(a.createdAt||a.timestamp||"")}</small></div></div>`).join(""):`<div class="empty-state compact"><strong>No activity yet</strong><p>New actions will be listed here.</p></div>`;
}
async function refresh(){
  if(!configuredApi()){toast("Add your Lambda Function URL in app.js first.");return;}
  $("refresh-btn").textContent="Loading…";
  try{
    const [board,stats,logs]=await Promise.all([
      api("getBoard"), api("getStats"), api("getActivityLogs")
    ]);
    const boardItems=board.items||board.board||board.data||[];
    const statsObj=stats.statistics||{};
    const points=boardItems.filter(x=>(x.sk||"").startsWith("POINT#"));
    const shelters=boardItems.filter(x=>(x.sk||"").startsWith("SHELTER#"));
    const bundles=boardItems.filter(x=>(x.sk||"").startsWith("BUNDLE#"));
    stat("stat-total",statsObj.totalBundles);stat("stat-available",statsObj.availableBundles);stat("stat-delivered",statsObj.deliveredBundles);stat("stat-urgent",statsObj.urgentShelters);
    renderBundles(bundles);renderShelters(shelters);renderActivity(logs.logs||logs.activities||[]);
    toast("Dashboard refreshed.");
  }catch(e){toast(e.message);console.error(e);}
  finally{$("refresh-btn").textContent="↻ Refresh data";}
}
async function findMatches(){
  try{
    const data=await api("getMatches");
    const matches=data.recommendations||data.matches||[];
    $("match-results").innerHTML=matches.length?matches.map(m=>`<div class="match-item"><span><b>${esc(m.bundleId||m.bundle?.bundleId||"Bundle")}</b> → ${esc(m.shelterName||m.shelterId||"Shelter")}</span><span>${esc(m.reason||"Recommended allocation")}</span></div>`).join(""):`<span class="muted">No matching recommendations returned.</span>`;
  }catch(e){toast(e.message);}
}
function randomString(n=64){const a=new Uint8Array(n);crypto.getRandomValues(a);return Array.from(a,b=>String.fromCharCode(b)).join("");}
function b64url(s){return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");}
async function sha256(s){return new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)));}
async function login(){
  if(!CONFIG.COGNITO_DOMAIN||!CONFIG.CLIENT_ID){toast("Cognito SPA settings are not configured yet.");return;}
  const verifier=b64url(randomString(64));sessionStorage.setItem("pkce_verifier",verifier);
  const challenge=b64url(String.fromCharCode(...await sha256(verifier)));
  const url=new URL(CONFIG.COGNITO_DOMAIN.replace(/\/$/,"")+"/oauth2/authorize");
  url.search=new URLSearchParams({client_id:CONFIG.CLIENT_ID,response_type:"code",scope:"openid email profile",redirect_uri:CONFIG.REDIRECT_URI,code_challenge_method:"S256",code_challenge:challenge});
  location.href=url.toString();
}
async function handleCallback(){
  const params=new URLSearchParams(location.search),code=params.get("code");
  if(!code)return;
  if(!CONFIG.COGNITO_DOMAIN||!CONFIG.CLIENT_ID){toast("Cognito configuration missing.");return;}
  const verifier=sessionStorage.getItem("pkce_verifier");
  try{
    const res=await fetch(CONFIG.COGNITO_DOMAIN.replace(/\/$/,"")+"/oauth2/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"authorization_code",client_id:CONFIG.CLIENT_ID,code,redirect_uri:CONFIG.REDIRECT_URI,code_verifier:verifier||""})});
    const data=await res.json();if(!res.ok)throw new Error(data.error_description||data.error||"Sign-in failed");
    sessionStorage.setItem("blanketrun_tokens",JSON.stringify(data));sessionStorage.removeItem("pkce_verifier");history.replaceState({},document.title,CONFIG.REDIRECT_URI);
    $("user-label").textContent="Signed-in user";$("auth-status").textContent="Cognito session active";$("login-btn").classList.add("hidden");$("logout-btn").classList.remove("hidden");toast("Signed in successfully.");
  }catch(e){toast(e.message);}
}
function logout(){
  sessionStorage.removeItem("blanketrun_tokens");
  if(CONFIG.COGNITO_DOMAIN&&CONFIG.CLIENT_ID){const u=new URL(CONFIG.COGNITO_DOMAIN.replace(/\/$/,"")+"/logout");u.search=new URLSearchParams({client_id:CONFIG.CLIENT_ID,logout_uri:CONFIG.LOGOUT_URI});location.href=u.toString();}
  else location.reload();
}
$("refresh-btn").addEventListener("click",refresh);
$("match-btn").addEventListener("click",findMatches);
$("login-btn").addEventListener("click",login);
$("logout-btn").addEventListener("click",logout);
handleCallback();
