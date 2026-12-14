import {ISO_DAY,DOMAIN,stacked,ago,own,toInt,plural,setupRows,httpUrl} from './autopilot-view.js';

const GA_WHY={no_property:'No GA4 property found for this site',no_data:'GA4 property has no data (is the tag installed?)',no_permission:'no access: add the service account as a Viewer',
  api_disabled:'Google Analytics Data API is disabled in the key\'s Cloud project',oauth_rejected:'key rejected by Google',invalid_key:'key rejected by Google',quota:'Google\'s quota was used up; retried tomorrow',unreachable:'Google could not be reached; retried next cycle'};
/** "+12 since Nov 20" from the published history (numbers only), '' with fewer than two days. */
function trendOf(hist,k,{escapeHTML:e,n}){const v=(Array.isArray(hist)?hist:[]).filter(x=>Number.isFinite(x?.[k]));if(v.length<2)return '';const d=v.at(-1)[k]-v[0][k];
  return `<small class="ap-delta ${d>0?'up':d<0?'down':''}">${d>0?'+':''}${n(d)} since ${e(v[0].date)}</small>`}
/**
 * The "Google Analytics (observed)" panel: per own site, GA4's sessions, organic sessions, key events, AI-assistant referrals and
 * outbound clicks over 28 days (summary.analytics, counts only), or why a site has none. `revenue` (the unlocked vault's state.ga4,
 * vault-worker.js projectGa4) adds revenue; the public summary's numbers are never read for it.
 */
export function analyticsPanel(s,h,{revenue=null}={}){
  const {escapeHTML:e,n,panel,empty}=h,list=(Array.isArray(s?.analytics)?s.analytics:[]).filter(x=>x&&typeof x==='object'&&DOMAIN.test(String(x.site||'')));
  const title='Google Analytics (observed)',sc=s?.capabilities?.search_console,keyed=sc&&typeof sc==='object'?sc.key===true:s?.capabilities?.gsc===true;
  const go='<button type="button" class="linklike" id="ap-ga-go" data-ap="open-connect" data-field="GSC_SERVICE_ACCOUNT_JSON">Set up →</button>';
  if(!list.length)return panel(title,'Sessions, organic visits and key events per site, as GA4 measured them.',keyed
    ?empty('No Google Analytics data yet',sc?.auth==='user'?'It is read once a day with your Google sign-in: GA4 properties that account can see appear here after the next daily read. If none do, sign in again with the account that has GA4 access (Connect Google) and tick the Analytics checkbox.':'It is read once a day through the Search Console service account: in each GA4 property, Admin → Property access management → add its client_email as a Viewer.')+`<p class="ap-note ap-pad">${go}</p>`
    :empty('Not connected','Unlocks observed GA4 sessions and key events per site: open Connect Google and sign in once (or save a service-account JSON in ⚙ Settings and add its client_email as a Viewer in each GA4 property).')+`<p class="ap-note ap-pad">${go}</p>`);
  const tracked=list.filter(x=>x.tracking===true),sum=k=>tracked.reduce((a,x)=>a+toInt(x[k]),0),to=tracked.map(x=>x.to).find(t=>ISO_DAY.test(String(t||'')));
  const has=k=>tracked.some(x=>x[k]!=null),rev=revenue&&typeof revenue==='object'?revenue:null;
  const cols=[['sessions_28d','Sessions'],['organic_sessions_28d','Organic'],['key_events_28d','Key events'],...(has('ai_referral_sessions_28d')?[['ai_referral_sessions_28d','From AI assistants']]:[]),...(has('outbound_clicks_28d')?[['outbound_clicks_28d','Outbound clicks']]:[])];
  const money=x=>Number(x).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const revCell=d=>{const r=rev?.[d];return r?.revenue==='observed'&&Number.isFinite(r.revenue_28d)?`<strong>${e(money(r.revenue_28d))}</strong>`:r?.revenue==='restricted'?'<span class="muted">hidden from the service account (No Revenue Metrics)</span>':'—'};
  const why=x=>x.tracking===false?own(GA_WHY,x.error)||own(GA_WHY,x.reason)||(x.error?String(x.error).replaceAll('_',' '):'not tracked'):'not read yet';
  const heads=['Site',...cols.map(c=>c[1]),...(rev?['Revenue (28 days)']:[])];
  const rows=[...list].sort((a,b)=>(b.tracking===true)-(a.tracking===true)||toInt(b.sessions_28d)-toInt(a.sessions_28d)||String(a.site).localeCompare(String(b.site))).map(x=>x.tracking===true
    ?`<tr><td><strong>${e(x.site)}</strong>${x.error?`<small class="ap-why">${e(own(GA_WHY,x.error)||String(x.error).replaceAll('_',' '))}: showing the last day read</small>`:''}</td>${cols.map(([k])=>`<td>${x[k]==null?'—':n(toInt(x[k]))}</td>`).join('')}${rev?`<td>${revCell(x.site)}</td>`:''}</tr>`
    :`<tr><td><strong>${e(x.site)}</strong><small class="ap-why">${e(why(x))}</small></td>${cols.map(()=>'<td>—</td>').join('')}${rev?'<td>—</td>':''}</tr>`);
  const sub=`Observed in GA4${to?`, 28 days to ${e(to)}`:''}: ${n(sum('sessions_28d'))} sessions ${trendOf(s?.history,'ga4_sessions_28d',h)}(${n(sum('organic_sessions_28d'))} organic) and ${n(sum('key_events_28d'))} key events; ${n(tracked.length)} of ${n(list.length)} sites tracked, as GA4 measured them.`;
  const note=rev?'Revenue comes from the vault, decrypted in this browser; it is never published.':tracked.length?'Revenue stays in the vault: unlock to see it.':'';
  return panel(title,'Per site of yours, from GA4 through the service account.',`<div class="panel-pad"><p class="ap-note">${sub}</p></div>`+stacked(h,heads,rows)+(note?`<p class="ap-note ap-pad">${e(note)}</p>`:''));
}

// ---- Sitemaps in Search Console (W2-D1 gsc_sitemaps, CC-9): what Google has of each site's sitemaps, counts and own URLs only ----
const SM_WHY={no_property:'no Search Console property for this site',no_permission:'no access to the property',quota:'Google\'s quota was used up; retried next cycle',unreachable:'Google could not be reached; retried next cycle'};
export function sitemapsPanel(s,h){
  const {escapeHTML:e,n,panel,empty}=h;
  if(!s||!('gsc_sitemaps' in s))return '';
  // The engine publishes {day, sites:[...]} (run.mjs); a bare array is read too.
  const sm=s.gsc_sitemaps,list=Array.isArray(sm)?sm:Array.isArray(sm?.sites)?sm.sites:null,day=String(sm?.day||'');
  const rows=(list||[]).filter(x=>x&&typeof x==='object'&&DOMAIN.test(String(x.site||'')));
  const title='Sitemaps in Search Console',sub='Which of each site\'s sitemaps Google has, read from Search Console every day (observed)'+(ISO_DAY.test(day)?` · checked ${day}`:'');
  if(!list)return panel(title,sub,empty('Not connected','Unlocks the daily sitemap check: open Connect Google and sign in once (or save a service-account JSON in ⚙ Settings and add its client_email to each property).'));
  if(!rows.length)return panel(title,sub,empty('No sitemap data yet','The first check runs in the next cycle.'));
  const body=rows.map(x=>{
    if(x.skipped||x.error)return `<tr><td><strong>${e(x.site)}</strong></td><td>—</td><td><small>${e(own(SM_WHY,x.skipped||x.error)||String(x.skipped||x.error).replaceAll('_',' '))}</small></td><td>—</td></tr>`;
    const miss=(Array.isArray(x.not_submitted)?x.not_submitted:[]).map(u=>String(u)).filter(u=>httpUrl(u)).slice(0,5);
    return `<tr><td><strong>${e(x.site)}</strong>${Number.isFinite(x.oldest_download_days)?`<small>read ${n(toInt(x.oldest_download_days))} day${toInt(x.oldest_download_days)===1?'':'s'} ago at the oldest</small>`:''}</td><td>${n(toInt(x.submitted))}</td>`
      +`<td>${toInt(x.not_submitted?.length)?`<strong>${n(toInt(x.not_submitted.length))} not submitted</strong>${miss.map(u=>`<small>${e(u)}</small>`).join('')}`:'All submitted'}</td>`
      +`<td>${[toInt(x.errors)&&plural(toInt(x.errors),'error'),toInt(x.warnings)&&plural(toInt(x.warnings),'warning'),toInt(x.pending)&&`${n(toInt(x.pending))} pending`].filter(Boolean).map(t=>e(String(t))).join(' · ')||'None'}</td></tr>`});
  return panel(title,sub,stacked(h,['Site','Submitted','Found on the site','Errors and warnings'],body));
}

const GSC_WHY={oauth_rejected:'Google rejected the key. Create a new JSON key for the same service account and paste it in ⚙ Settings.',invalid_key:'Google rejected the key. Create a new JSON key for the same service account and paste it in ⚙ Settings.',
  api_disabled:'the Google Search Console API is disabled in the key\'s Google Cloud project: enable it under APIs & Services → Library.',
  no_permission:'the service account has no access to any property: add its client_email in Search Console → Settings → Users and permissions.',
  quota:'Google\'s quota was used up; it is tried again next cycle.',unreachable:'Google could not be reached; it is tried again next cycle.'};
// The same codes for a Google sign-in (capabilities.search_console.auth 'user', saved by Connect Google): no client_email to add.
const GSC_WHY_USER={oauth_rejected:'Google ended the sign-in (revoked, the password changed, or the app was left in Testing for 7 days). Open Connect Google and sign in again.',
  invalid_key:'the saved Google sign-in is incomplete. Open Connect Google and sign in again.',
  api_disabled:'the Google Search Console API is disabled in your sign-in client\'s Google Cloud project: enable it under APIs & Services → Library.',
  no_permission:'the Google account you signed in with has no Search Console property: sign in with the account that owns them (Connect Google).'};
const gscWhy=gsc=>gsc?.auth==='user'?{...GSC_WHY,...GSC_WHY_USER}:GSC_WHY;
const ownDomains=list=>(Array.isArray(list)?list:[]).map(x=>String(x||'')).filter(d=>DOMAIN.test(d));
/**
 * Indexation: what connecting Search Console or Bing would add, while either is not set up (from summary.setup), and once a key is
 * saved whether it works (v8 GA-2: capabilities.search_console {key, connected, properties, sites_without_access, error} and
 * capabilities.bing {key, status, sites_ok, missing}): a rejected key, a disabled API, or which of our sites lack access.
 */
export function indexSetupLine(s,{escapeHTML:e}){
  const c=s?.capabilities||{},gsc=c.search_console&&typeof c.search_console==='object'?c.search_console:null,bing=c.bing&&typeof c.bing==='object'?c.bing:null;
  const go=f=>`<button type="button" class="linklike" id="ap-index-go-${f}" data-ap="open-connect" data-field="${f}">Set up →</button>`;
  const keyed={GSC_SERVICE_ACCOUNT_JSON:gsc?.key===true,BING_WEBMASTER_API_KEY:bing?.key===true};
  const lines=setupRows(s).filter(r=>!r.done&&r.field in keyed&&!keyed[r.field]).map(r=>`Not connected: <b>${e(r.label)}</b> (unlocks: ${e(r.unlocks.charAt(0).toLowerCase()+r.unlocks.slice(1))}). ${r.field==='GSC_SERVICE_ACCOUNT_JSON'?'<a class="linklike" href="/google-connect">Connect Google →</a> ':''}${go(r.field)}`);
  if(gsc?.key===true){const no=ownDomains(gsc.sites_without_access);
    if(!gsc.connected)lines.push(`Search Console: ${e(own(gscWhy(gsc),gsc.error)||(gsc.error?`not working (${String(gsc.error).replaceAll('_',' ')}).`:'key saved; the first check runs next cycle.'))} ${go('GSC_SERVICE_ACCOUNT_JSON')}`);
    else if(toInt(gsc.denied))lines.push(`Search Console: ${plural(toInt(gsc.denied),'Search Console request was','Search Console requests were')} denied last cycle (${gsc.auth==='user'?'the signed-in Google account lacks access to a property: add it as an owner or user of that property in Search Console':'the service account lacks access to a property: add its client_email in Search Console → Settings → Users and permissions'}).`);
    if(gsc.connected&&no.length)lines.push(`Search Console: connected, no access to ${plural(no.length,'site')}: ${e(no.join(', '))}. ${gsc.auth==='user'?'Add each one in Search Console with the Google account you signed in with (Connect Google), or give that account access to it.':'In Search Console, open each property → Settings → Users and permissions → Add user: the service account\'s client_email (in its JSON key).'}`);
  }
  if(bing?.key===true){const m=ownDomains(bing.missing);
    if(bing.status==='rejected')lines.push(`Bing: the key was refused for every site (a wrong key, or no site verified in Bing Webmaster Tools). ${go('BING_WEBMASTER_API_KEY')}`);
    else if(m.length)lines.push(`Bing: ${plural(m.length,'site')} not verified: ${e(m.join(', '))}. In Bing Webmaster Tools, Add site → Import from Google Search Console, or add and verify each one.`);
    else if(bing.status==='unreachable')lines.push('Bing: Bing Webmaster Tools could not be reached last cycle; it is tried again next cycle.');
  }
  return lines.length?`<div class="ap-gap ap-setup-hint">${lines.map(l=>`<p class="ap-note">${l}</p>`).join('')}</div>`:'';
}
/** AEO-3 (W2-C indexation): AI-search and Bing crawlers that robots.txt keeps out, per site; for information, nothing is excluded for it. */
const crawlerNote=x=>{const ai=toInt(x?.ai_search_blocked),bb=toInt(x?.bingbot_blocked);if(!ai&&!bb)return '';
  return 'robots.txt blocks '+[ai&&`AI-search crawlers on ${plural(ai,'page')}`,bb&&`Bingbot on ${plural(bb,'page')}`].filter(Boolean).join(' and ')+'.'};

export default function render({s,h,ui}){
  const {escapeHTML:e,external,n,niceTime,panel,table,empty}=h;
  const ix=s.indexation;
  const ixSum=k=>(ix?.sites||[]).reduce((a,x)=>a+(x[k]||0),0);
  const ixBlocking=ix?.blocking??ixSum('critical'),ixThin=ix?.thin??ixSum('thin'),ixReview=ix?.review??Math.max(0,(ix?.total_issues||0)-ixBlocking-ixThin);
  const ixSites=(ix?.sites||[]).filter(x=>x.problems||x.alert||crawlerNote(x)).sort((a,b)=>b.critical-a.critical||b.problems-a.problems).map(x=>`<tr><td><strong>${e(x.site)}</strong><small>${n(x.checked)} sitemap URLs checked</small>${x.alert?`<small class="ap-why">${e(x.alert)}</small>`:''}${crawlerNote(x)?`<small>${e(crawlerNote(x))}</small>`:''}</td><td><strong>${n(x.critical)}</strong>${x.critical?`<small>${e([[x.not_found,'404'],[x.server_error,'server error'],[x.noindex,'noindex'],[x.canonical_mismatch,'wrong canonical'],[x.robots_blocked,'blocked by robots.txt']].filter(y=>toInt(y[0])).map(y=>toInt(y[0])+' '+y[1]).join(' · '))}</small>`:''}</td><td>${n(x.review??(x.problems-x.critical-(x.thin||0)))}</td><td>${n(x.thin||0)}</td><td>${n(x.healthy)}</td></tr>`);
  const ixRows=(ix?.issues||[]).slice(0,60).map(x=>`<tr><td>${httpUrl(x.url)?external(x.url,new URL(x.url).pathname):e(x.url)}<small>${e(x.site)}</small></td><td><strong>${e(x.label)}</strong>${x.final_url?`<small>→ ${e(x.final_url)}</small>`:''}${x.canonical?`<small>canonical: ${e(x.canonical)}</small>`:''}${x.words?`<small>${n(x.words)} words</small>`:''}${x.detail?`<small>${e(x.detail)}</small>`:''}</td><td><small>${e(x.fix)}</small></td></tr>`);
  const sp=s.search_performance||[],gi=s.google_index,bg=s.bing,hs=s.history||[];
  const trend=k=>{const v=hs.filter(x=>x[k]!=null);if(v.length<2)return '';const d=v.at(-1)[k]-v[0][k];return `<small class="ap-delta ${d>0?'up':d<0?'down':''}">${d>0?'+':''}${n(d)} since ${e(v[0].date)}</small>`};
  const spPanel=sp.length?`<div class="ap-gap">${panel('Google search performance',`Last 7 days to ${e(sp[0].to)} (Search Console data lags ~3 days). Clicks: ${n(sp.reduce((a,x)=>a+x.clicks,0))} ${trend('search_clicks_7d')} · Impressions: ${n(sp.reduce((a,x)=>a+x.impressions,0))} ${trend('search_impressions_7d')}`,
    stacked(h,['Site','Clicks','Impressions','Avg position','Pages with impressions','Striking distance (4–20)'],[...sp].sort((a,b)=>b.impressions-a.impressions).map(x=>`<tr><td><strong>${e(x.site)}</strong></td><td>${n(x.clicks)}</td><td>${n(x.impressions)}</td><td>${x.position||'—'}</td><td>${n(x.pages_with_impressions)}</td><td>${n(x.striking_distance)}</td></tr>`)))}</div>`:'';
  const giPanel=gi?`<div class="ap-gap">${panel('Google index status (URL Inspection)',`${n(gi.sites.reduce((a,x)=>a+x.indexed,0))} indexed · ${n(gi.sites.reduce((a,x)=>a+x.not_indexed,0))} not indexed of ${n(gi.sites.reduce((a,x)=>a+x.checked,0))} important pages checked (rotating, re-checked every 3–14 days)`,
    stacked(h,['Site','Checked','Indexed','Unknown to Google','Discovered, not indexed','Crawled, not indexed','Other'],gi.sites.filter(x=>x.checked).map(x=>`<tr><td><strong>${e(x.site)}</strong></td><td>${n(x.checked)}</td><td>${n(x.indexed)}</td><td>${n(x.unknown||0)}</td><td>${n(x.discovered_not_indexed||0)}</td><td>${n(x.crawled_not_indexed||0)}</td><td>${n(x.not_indexed-(x.unknown||0)-(x.discovered_not_indexed||0)-(x.crawled_not_indexed||0))}</td></tr>`))+
    (gi.pages.length?stacked(h,['Page Google is ignoring','Status','Fix'],gi.pages.slice(0,40).map(x=>`<tr><td>${external(x.url,x.title||new URL(x.url).pathname)}<small>${e(x.site)}${x.promotion?` · promotion ${n(x.promotion)}`:''}</small></td><td><strong>${e(x.class.replaceAll('_',' '))}</strong><small>${e(x.coverage)}</small></td><td><small>${e(x.fix)}</small></td></tr>`)):''))}</div>`:'';
  const bgLine=bg?`<div class="ap-msg"><strong>Bing URL submission:</strong> ${n(bg.submitted_total)} URLs submitted so far${bg.last_run?.submitted?` (${n(bg.last_run.submitted)} this cycle)`:''}.${Object.keys(bg.errors||{}).length?` Issues: ${e(Object.entries(bg.errors).map(([d,x])=>d+': '+x.error).join(' · '))}. Add/verify those sites in Bing Webmaster Tools (import from Search Console works).`:''}</div>`:'';
  const ixPanel=ix?`<div class="ap-gap">${panel('Indexation health',`${n(ixBlocking)} sitemap URL${ixBlocking===1?'':'s'} cannot be indexed as ${ixBlocking===1?'it is':'they are'} (404, server error, noindex or wrong canonical): fix these first. ${n(ixReview)} need a look (redirect, blocked or no canonical). ${n(ixThin)} are indexable but thin. ${ix.note||''}`,
    ixRows.length?stacked(h,['Site','Cannot be indexed','Needs a look','Thin (indexable)','Healthy'],ixSites)+stacked(h,['URL','Problem','Fix'],ixRows):empty('No indexation problems found','Every crawled sitemap URL returns 200, is indexable and self-canonical.'))}</div>`:'';
  return indexSetupLine(s,h)+ixPanel+spPanel+`<div class="ap-gap" id="ap-analytics">${analyticsPanel(s,h,{revenue:ui.vault?.ga4||null})}</div>${(x=>x?`<div class="ap-gap" id="ap-sitemaps">${x}</div>`:'')(sitemapsPanel(s,h))}`+giPanel+bgLine;
}
