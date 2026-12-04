/**
 * "Connect Google": one Google sign-in gives Autopilot read-only Search Console and Google Analytics access for every property
 * the owner's Google account can see, instead of adding a service account to each Search Console and GA4 property by hand.
 *
 * The whole OAuth flow runs in this browser (authorization code + PKCE; Google's token endpoint allows this origin): the client
 * secret, the code and the refresh token never pass through Cloudflare. The result, {type:'authorized_user',client_id,
 * client_secret,refresh_token}, is sealed with the repository's public key and saved as the GSC_SERVICE_ACCOUNT_JSON secret
 * (github-control.js setSecret), which functions/_lib/gsc.js getToken turns into access tokens each cycle. Nothing is shown
 * back: the page only reports which of our sites the account can read.
 */
export const SCOPES=['https://www.googleapis.com/auth/webmasters.readonly','https://www.googleapis.com/auth/analytics.readonly'];
export const AUTH_URL='https://accounts.google.com/o/oauth2/v2/auth',TOKEN_URL='https://oauth2.googleapis.com/token';
export const SECRET='GSC_SERVICE_ACCOUNT_JSON';
const FLOW_KEY='linkforge-google-connect';
const CLIENT_ID=/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/;

export const redirectUri=origin=>String(origin).replace(/\/+$/,'')+'/google-connect';
/** A Google OAuth "Web application" client id, and a client secret (GOCSPX-…, or an older 24-character one). */
export function clientProblem(clientId,clientSecret){
  if(!CLIENT_ID.test(String(clientId||'').trim()))return 'The Client ID ends in .apps.googleusercontent.com (Google Auth Platform → Clients).';
  if(!/^[A-Za-z0-9_-]{20,}$/.test(String(clientSecret||'').trim()))return 'Paste the client secret shown next to the Client ID (it usually starts with GOCSPX-).';
  return '';
}
const b64url=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
export function randomToken(n=32,cryptoImpl=globalThis.crypto){return b64url(cryptoImpl.getRandomValues(new Uint8Array(n)))}
export async function pkceChallenge(verifier,cryptoImpl=globalThis.crypto){
  return b64url(new Uint8Array(await cryptoImpl.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
}
/** Google's consent URL: offline access (a refresh token), consent always asked (so the refresh token is always returned). */
export function buildAuthUrl({clientId,redirect,state,challenge,loginHint=''}){
  const q=new URLSearchParams({client_id:clientId,redirect_uri:redirect,response_type:'code',scope:SCOPES.join(' '),access_type:'offline',
    prompt:'consent',state,code_challenge:challenge,code_challenge_method:'S256',...(loginHint?{login_hint:loginHint}:{})});
  return `${AUTH_URL}?${q}`;
}
/** The code -> {refresh_token, access_token, scope}. A refusal throws with Google's short error code only. */
export async function exchangeCode({clientId,clientSecret,code,redirect,verifier,fetchImpl=fetch}){
  let r;try{r=await fetchImpl(TOKEN_URL,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({grant_type:'authorization_code',code,client_id:clientId,client_secret:clientSecret,redirect_uri:redirect,code_verifier:verifier})})}
  catch{throw Error('Google could not be reached. Nothing was saved; try again.')}
  const j=await r.json().catch(()=>({}));
  if(!r.ok){const c=typeof j?.error==='string'&&/^[a-z_]{1,40}$/.test(j.error)?j.error:'http_'+r.status;
    throw Error(c==='invalid_client'?'Google rejected the Client ID or secret (invalid_client). Check both and try again.'
      :c==='redirect_uri_mismatch'?'The redirect URI is not registered on this client. Add it exactly as shown above.'
      :c==='invalid_grant'?'The sign-in expired or was already used (invalid_grant). Sign in again.':`Google refused the sign-in (${c}). Nothing was saved.`)}
  const granted=String(j.scope||'').split(/\s+/);
  if(!granted.includes(SCOPES[0]))throw Error('Search Console access was not granted. Sign in again and tick both checkboxes on Google\'s consent screen.');
  if(!j.refresh_token)throw Error('Google returned no refresh token. Sign in again (consent must be shown).');
  return {refresh_token:j.refresh_token,access_token:j.access_token||'',analytics:granted.includes(SCOPES[1])};
}
export const credentialJson=({clientId,clientSecret,refreshToken})=>JSON.stringify({type:'authorized_user',client_id:clientId,client_secret:clientSecret,refresh_token:refreshToken});

const PROPS=d=>['sc-domain:'+d,`https://${d}/`,`https://www.${d}/`];
/**
 * What the new sign-in can read, with the access token from the exchange: our domains with a Search Console property (the same
 * match as searchconsole.mjs property()), the rest, and how many GA4 properties the account sees. Errors become codes.
 */
export async function checkAccess({accessToken,domains,fetchImpl=fetch}){
  const get=async u=>{const r=await fetchImpl(u,{headers:{Authorization:'Bearer '+accessToken}});const j=await r.json().catch(()=>null);
    if(!r.ok){const reason=[...(j?.error?.details||[]),...(j?.error?.errors||[])].map(d=>String(d?.reason||''));
      throw Object.assign(Error('google'),{code:r.status===403&&reason.some(x=>/SERVICE_DISABLED|accessNotConfigured/.test(x))?'api_disabled':r.status===403?'no_permission':'http_'+r.status})}
    return j||{}};
  const out={search_console:null,with_access:[],without_access:[],ga4:null,ga4_error:null,error:null};
  try{const j=await get('https://searchconsole.googleapis.com/webmasters/v3/sites');
    const urls=new Set((j.siteEntry||[]).filter(s=>s.permissionLevel!=='siteUnverifiedUser').map(s=>s.siteUrl));
    out.search_console=urls.size;
    for(const d of domains)(PROPS(d).some(p=>urls.has(p))?out.with_access:out.without_access).push(d);
  }catch(e){out.error=e.code||'unreachable'}
  try{let n=0,token='';for(let i=0;i<10;i++){const j=await get('https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200'+(token?'&pageToken='+encodeURIComponent(token):''));
      for(const a of j.accountSummaries||[])n+=(a.propertySummaries||[]).length;token=j.nextPageToken||'';if(!token)break}
    out.ga4=n;
  }catch(e){out.ga4_error=e.code||'unreachable'}
  return out;
}

/* ---------- page wiring (browser only) ---------- */
const store={
  get(){try{return JSON.parse(sessionStorage.getItem(FLOW_KEY)||'null')}catch{return null}},
  set(v){try{sessionStorage.setItem(FLOW_KEY,JSON.stringify(v));return true}catch{return false}},
  clear(){try{sessionStorage.removeItem(FLOW_KEY)}catch{}},
};
const WHY={api_disabled:'the API is not enabled in your Google Cloud project (step 2)',no_permission:'Google refused access',unreachable:'Google could not be reached'};
const why=c=>WHY[c]||String(c||'').replaceAll('_',' ');

async function main(){
  const $=id=>document.getElementById(id),control=await import('./github-control.js');
  const redirect=redirectUri(location.origin);
  for(const el of document.querySelectorAll('[data-redirect]'))el.textContent=redirect;
  const status=(msg,kind='')=>{const p=$('gc-status');p.className='gc-status'+(kind?' gc-'+kind:'');p.textContent=msg;p.hidden=!msg};
  const hasToken=!!control.token.get();
  $('gc-token-missing').hidden=hasToken;
  $('gc-copy')?.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(redirect);$('gc-copy').textContent='Copied'}catch{$('gc-copy').textContent='Select and copy it'}});

  const params=new URLSearchParams(location.search);
  if(params.has('code')||params.has('error')){
    history.replaceState(null,'',location.pathname); // the code is single-use; keep it out of history and the address bar
    const flow=store.get();store.clear();
    if(params.get('error'))return status(params.get('error')==='access_denied'?'You cancelled the Google sign-in. Nothing was saved.':`Google returned an error (${why(params.get('error'))}). Nothing was saved.`,'err');
    if(!flow||!flow.state||flow.state!==params.get('state'))return status('This sign-in did not start on this page (state mismatch). Nothing was saved; start again below.','err');
    if(!control.token.get())return status('Your GitHub control token is not saved in this browser, so the sign-in cannot be stored. Save it on the dashboard, then start again.','err');
    status('Finishing the sign-in…');
    try{
      const t=await exchangeCode({clientId:flow.clientId,clientSecret:flow.clientSecret,code:params.get('code'),redirect,verifier:flow.verifier});
      await control.setSecret(SECRET,credentialJson({clientId:flow.clientId,clientSecret:flow.clientSecret,refreshToken:t.refresh_token}));
      let domains=[];try{domains=((await (await fetch('/portfolio.json',{cache:'no-store'})).json()).sites||[]).map(s=>s.domain).filter(Boolean)}catch{}
      const a=t.access_token?await checkAccess({accessToken:t.access_token,domains}):null;
      const lines=['Connected. Your Google sign-in is saved as the GSC_SERVICE_ACCOUNT_JSON secret (encrypted; GitHub cannot show it back). The next Autopilot cycle uses it.'];
      if(a){
        if(a.error)lines.push(`Search Console check: ${why(a.error)}.`);
        else lines.push(`Search Console: ${a.with_access.length} of ${domains.length} sites readable.`+(a.without_access.length?` No property for: ${a.without_access.join(', ')} (add them in Search Console with this Google account).`:''));
        lines.push(a.ga4_error?`Google Analytics check: ${why(a.ga4_error)}${t.analytics?'':' (Analytics access was not granted)'}.`:`Google Analytics: ${a.ga4} GA4 ${a.ga4===1?'property':'properties'} visible.`);
      }
      status(lines.join('\n'),a?.error?'warn':'ok');$('gc-form').hidden=true;$('gc-done').hidden=false;
    }catch(e){{const m=String(e?.message||e);status(/Nothing was saved|nothing was changed/i.test(m)?m:m+' Nothing was saved.','err')}}
    return;
  }
  const flow=store.get();
  if(flow?.clientId)$('gc-client-id').value=flow.clientId;
  $('gc-form').addEventListener('submit',async ev=>{
    ev.preventDefault();
    const clientId=$('gc-client-id').value.trim(),clientSecret=$('gc-client-secret').value.trim();
    if(!control.token.get())return status('Save your GitHub control token on the dashboard first (⚙ Settings): it is what stores the sign-in as a secret.','err');
    const bad=clientProblem(clientId,clientSecret);if(bad)return status(bad,'err');
    const verifier=randomToken(48),state=randomToken(24);
    if(!store.set({clientId,clientSecret,verifier,state}))return status('This browser blocks session storage, which the sign-in needs. Allow it for this site and try again.','err');
    location.assign(buildAuthUrl({clientId,redirect,state,challenge:await pkceChallenge(verifier)}));
  });
}
if(typeof document!=='undefined'&&document.getElementById('gc-form'))main().catch(e=>{const p=document.getElementById('gc-status');if(p){p.hidden=false;p.textContent=String(e?.message||e)}});
