/**
 * Paid prospect search providers, both returning DataForSEO.serp's result shape. The order is set in prospect.mjs
 * (discoverProspects): Webclaw while it has budget, then DataForSEO within its caps, then Brave.
 *
 * Webclaw (preferred): searches are paid from the plan's prepaid monthly credits and return the real result URLs (Google
 * results from DataForSEO arrive wrapped and ~40% of them cannot be resolved). It is counted in credits, conservatively
 * (10 a search, the highest documented rate, counted when the request is sent), capped per UTC month and per any 31 days in a
 * row (WEBCLAW_MONTHLY_CREDITS, default 4,000: a plan's credits run per billing month, from the subscription date, and every
 * billing month lies inside some 31 days) and paced per day, never above the steady daily rate; when the plan's balance can be
 * read, purchased credit packs are never spent. That balance
 * read (GET /v1/usage) is not in Webclaw's published API reference, so it is advisory: it can lower the budget or stop a cycle
 * on a 402 or 429, but a 401 there proves nothing (the search's own answer decides), and when it cannot be read the summary
 * says so (spend.webclaw.balance_read false) and the monthly cap alone limits searches.
 *
 * Brave (last fallback): used only when neither Webclaw nor DataForSEO can run a search. Each plan includes a monthly credit
 * worth about 1,000 searches: requests are counted here and capped per month (default 900) so the included credit is not
 * exceeded, and paced per day (what is left of the month's budget divided by the days left), so the budget lasts the whole
 * month instead of going in the first few cycles.
 */
import {sleep,hostOf} from './util.mjs';
import {isGoogleHost} from './serp-unwrap.mjs';

const ENDPOINT='https://api.search.brave.com/res/v1/web/search';
export const COUNTRY={2840:'us',2826:'gb',2124:'ca',2036:'au',2372:'ie',2276:'de'};
/** Brave has no inurl: operator; the word itself still steers the results. */
export const braveQuery=q=>String(q||'').replace(/\binurl:/gi,'').replace(/\s+/g,' ').trim();

export class BraveSearch{
  constructor({apiKey,state,monthlyRequests=900,fetchImpl=fetch,log=()=>{},gapMs=1100,now=()=>Date.now()}){
    this.key=String(apiKey||'').trim();this.state=state;this.limit=Math.max(0,Math.floor(Number(monthlyRequests)||0));
    this.fetch=fetchImpl;this.log=log;this.gapMs=gapMs;this.calls=0;this.last=0;this.queue=Promise.resolve();this.now=now;
    state.brave_usage??={};state.brave_days??={};
    for(const k of Object.keys(state.brave_usage).sort().slice(0,-13))delete state.brave_usage[k]; // keep a year of monthly counts
    for(const k of Object.keys(state.brave_days).sort().slice(0,-40))delete state.brave_days[k]; // and about a month of daily ones
  }
  get enabled(){return !!this.key}
  day(){return new Date(this.now()).toISOString().slice(0,10)}
  used(){return this.state.brave_usage[this.day().slice(0,7)]||0}
  usedToday(){return this.state.brave_days[this.day()]||0}
  /** Today's share of the monthly budget: what was left at the start of today, divided by the days left in the month (today included). */
  dailyAllowance(){
    const d=new Date(this.now()),days=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate(),left=days-d.getUTCDate()+1;
    return Math.max(0,Math.ceil((this.limit-Math.max(0,this.used()-this.usedToday()))/left));
  }
  remaining(){return this.enabled&&!this.blocked?Math.max(0,Math.min(this.limit-this.used(),this.dailyAllowance()-this.usedToday())):0}
  canSearch(){return this.remaining()>0}
  /** The last published counts (spend.brave), so a new or out-of-date vault never restarts the monthly cap (carryCounts). */
  carry(prev,at){carryCounts(this.state.brave_usage,this.state.brave_days,{month:prev?.requests_this_month,today:prev?.requests_today},at,this.now())}
  /** A live cycle never published (unpublished.mjs): the rest of today's share is counted as spent. Returns the requests added. */
  assumeTodaySpent(){if(!this.enabled)return 0;return assumeSpent(this.state.brave_usage,this.state.brave_days,this.day(),this.dailyAllowance()-this.usedToday())}
  /** Same result shape as DataForSEO.serp: [{url,domain,title,description,rank}] or null when the search could not run. */
  serp(keyword,{location=2840,language='en'}={}){
    // One request at a time, spaced out: the included plan allows about one query per second.
    const run=this.queue.then(()=>this.one(keyword,{location,language}));
    this.queue=run.catch(()=>null);
    return run;
  }
  async one(keyword,{location,language}){
    if(!this.canSearch())return null;
    const wait=this.last+this.gapMs-Date.now();if(wait>0)await sleep(wait);
    const day=this.day(),month=day.slice(0,7);this.state.brave_usage[month]=(this.state.brave_usage[month]||0)+1;this.state.brave_days[day]=(this.state.brave_days[day]||0)+1;this.calls++;this.last=Date.now();
    const url=`${ENDPOINT}?q=${encodeURIComponent(braveQuery(keyword))}&count=20&country=${COUNTRY[location]||'us'}&search_lang=${encodeURIComponent(language||'en')}&text_decorations=false`;
    let res,body;
    try{res=await this.fetch(url,{headers:{Accept:'application/json','X-Subscription-Token':this.key},signal:AbortSignal.timeout(20000)});body=await res.json().catch(()=>null)}
    catch{this.log('brave: search could not be reached; retried next cycle');return null}
    if(res.status===401||res.status===403){this.blocked=true;this.log(`brave: the API key was rejected (HTTP ${res.status}); re-enter it under Connect`);return null}
    if(res.status===402||res.status===429){this.log(`brave: ${res.status===429?'rate or quota limit reached':'payment required'} (HTTP ${res.status}); searches resume later`);if(res.status===402)this.blocked=true;return null}
    if(!res.ok||!body)return null;
    return (body.web?.results||[]).filter(r=>r?.url).map((r,i)=>({url:r.url,domain:hostOf(r.url),title:r.title||'',description:r.description||'',rank:i+1}));
  }
}

/** Adds `n` (at least 0) to today's and this month's counts; returns what was added. */
function assumeSpent(usage,days,day,n){n=Math.max(0,Math.floor(Number(n)||0));if(n){const m=day.slice(0,7);usage[m]=(usage[m]||0)+n;days[day]=(days[day]||0)+n}return n}
/**
 * Raises this month's and today's counts to those of the last published summary when it is from this UTC month. The counts
 * live in the vault, which a new vault key (from the dashboard or a stolen control token), a cycle whose results were never
 * published, or a local run can leave behind; the published summary is what a later cycle reliably sees, and the control
 * token cannot change it. Without a published daily count the month's is taken as today's (fewer searches, never more).
 * Counts are only ever raised.
 */
export function carryCounts(usage,days,{month,today},at,now){
  const t=Date.parse(at||'');if(!usage||!days||!Number.isFinite(t))return;
  const day=new Date(now).toISOString().slice(0,10),m=day.slice(0,7),then=new Date(t).toISOString().slice(0,10);
  if(then.slice(0,7)!==m||then>day)return;
  const num=v=>v!=null&&v!==''&&Number.isFinite(Number(v))&&Number(v)>0?Math.floor(Number(v)):0;
  const mc=num(month);if(mc>(usage[m]||0))usage[m]=mc;
  if(then===day){const dc=Math.min(usage[m]||0,num(today??month));if(dc>(days[day]||0))days[day]=dc}
}

const WEBCLAW_API='https://api.webclaw.io/v1';
/** Results asked for per search: 10 is valid under every Webclaw source (REST reference and MCP tool: num_results 1-10; search page: default 10). */
export const WEBCLAW_RESULTS=10;
/** Credits one search is counted at until its real cost is measured: 10 results at the highest documented rate (1 credit per result; the search page says 2 per 10). Over-counting can only under-use the cap. */
export const WEBCLAW_CREDITS_PER_SEARCH=10;
/** Searches between two balance reads before their cost is measured (webclawRate): fewer would let one stray charge skew it. */
export const WEBCLAW_CALIBRATE_AFTER=5;
/**
 * Credits per search as Webclaw actually charged them: the plan balance's drop between two reads divided by the searches sent
 * in between, rounded up, within [1, WEBCLAW_CREDITS_PER_SEARCH]. Anything else spending from the same key only raises it (so it
 * can only under-use the cap); a balance that went up (monthly reset, top-up) measures nothing. null when nothing can be measured.
 */
export function webclawRate(before,after,searches){
  const b=Number(before),a=Number(after),n=Number(searches);
  if(!Number.isFinite(b)||!Number.isFinite(a)||!Number.isInteger(n)||n<WEBCLAW_CALIBRATE_AFTER||a>b)return null;
  return Math.max(1,Math.min(WEBCLAW_CREDITS_PER_SEARCH,Math.ceil((b-a)/n)));
}
/** Days in the rolling window WEBCLAW_MONTHLY_CREDITS also holds over: the longest billing month, whatever day the plan renews on. */
export const WEBCLAW_WINDOW_DAYS=31;
/** A key HTTP can carry: printable ASCII with no space. Anything else (an invisible character, a typographic dash) fails every request before it is sent. */
export const WEBCLAW_KEY_CHARS=/^[\x21-\x7e]+$/;
/**
 * Values that are never a Webclaw key: a GitHub token (github_pat_, ghp_, gho_, ghs_, ghu_, ghr_) or a vault key (48 hex
 * characters, what "Create a new vault key" makes). Pasted into the Webclaw field by mistake, they would otherwise go to
 * Webclaw in every request's Authorization header.
 */
export const NOT_A_WEBCLAW_KEY=/^(?:github_pat_|gh[opsur]_|[0-9a-f]{48}$)/i;
/** A result link we may use: http(s), a host, no credentials, not a Google page or redirect wrapper; fragment dropped; at most 2048 chars. */
export function webclawResultUrl(v){
  let u;try{u=new URL(String(v||''))}catch{return null}
  if(!/^https?:$/.test(u.protocol)||!u.hostname||u.username||u.password||isGoogleHost(u.hostname))return null;
  u.hash='';const s=u.toString();return s.length<=2048?s:null;
}
export class WebclawSearch{
  constructor({apiKey,state,monthlyCredits=4000,maxSearches=Infinity,fetchImpl=fetch,log=()=>{},gapMs=1100,now=()=>Date.now(),timeoutMs=30000}){
    this.key=String(apiKey||'').trim().replace(/^bearer\s+/i,'').trim();this.state=state;this.limit=Math.max(0,Math.floor(Number(monthlyCredits)||0));
    this.fetch=fetchImpl;this.log=log;this.gapMs=gapMs;this.now=now;this.timeoutMs=timeoutMs;
    this.calls=0;this.credits=0;this.errors=0;this.last=0;this.queue=Promise.resolve();this.blocked=null;this.balance=null;this.balanceRead=false;
    // Searches this run, at most: a dry run passes 0 (it saves no count, so it never searches). Anything but a number is 0.
    this.maxSearches=maxSearches===Infinity?Infinity:Math.max(0,Math.floor(Number(maxSearches))||0);
    this.balanceStatus=null; // the balance read's HTTP status, or 'unreachable' (a dry run's key check reports it)
    this.refused=new Set(); // queries Webclaw refused this cycle (HTTP 400/413/422): discoverProspects hands them to the next provider
    this.balanceTried=false; // a balance read was sent this cycle (an unreadable balance is published only then)
    state.webclaw_usage??={};state.webclaw_days??={};
    for(const k of Object.keys(state.webclaw_usage).sort().slice(0,-13))delete state.webclaw_usage[k];
    for(const k of Object.keys(state.webclaw_days).sort().slice(0,-40))delete state.webclaw_days[k];
    // fetch refuses such a key before any request, which would look like an outage that never ends (and count credits for
    // requests that never left): it is not a key, so nothing is sent and the owner is told (alert webclaw_rejected).
    if(this.key&&!WEBCLAW_KEY_CHARS.test(this.key))this.stop('not_a_key','the saved Webclaw API key holds a character no API key has (a space, a typographic dash or an invisible character copied with it), so it is not a Webclaw key and nothing is sent to Webclaw; copy the key again from your Webclaw dashboard and save it under ⚙ Settings');
  }
  get enabled(){return !!this.key}
  /** Credits a search is counted at: the measured cost (state.webclaw_rate, webclawRate) once known, else WEBCLAW_CREDITS_PER_SEARCH. */
  get perSearch(){const v=Number(this.state.webclaw_rate?.credits);return Number.isInteger(v)&&v>=1&&v<=WEBCLAW_CREDITS_PER_SEARCH?v:WEBCLAW_CREDITS_PER_SEARCH}
  /**
   * Measure what a search really costs from two plan-balance reads (raw credits_remaining, packs included, so buying a pack
   * reads as a rise and measures nothing). The reference point moves on once a measurement is made or the balance rose.
   */
  calibrate(left){
    const done=Number(this.state.webclaw_searches)||0,c=this.state.webclaw_calib,n=done-(Number(c?.searches)||0);
    const r=c?webclawRate(c.left,left,n):null;
    if(r){this.state.webclaw_rate={credits:r,searches:n,measured_at:new Date(this.now()).toISOString()};this.log(`webclaw: a search costs ${r} credit${r===1?'':'s'} (measured over ${n} searches)`)}
    if(!c||r||!Number.isFinite(Number(c.left))||left>Number(c.left))this.state.webclaw_calib={left,searches:done};
  }
  day(){return new Date(this.now()).toISOString().slice(0,10)}
  used(){return this.state.webclaw_usage[this.day().slice(0,7)]||0}
  usedToday(){return this.state.webclaw_days[this.day()]||0}
  /**
   * Credits counted in the last 31 days, today included. This month's days count at least the month's count, which a fresh vault
   * carries over from the last published summary (carryCounts) while the day counts before today are lost with the old vault.
   */
  usedWindow(){
    const today=this.day(),month=today.slice(0,7),from=new Date(Date.parse(today)-(WEBCLAW_WINDOW_DAYS-1)*864e5).toISOString().slice(0,10);
    let before=0,inMonth=0;
    for(const [d,v] of Object.entries(this.state.webclaw_days))if(d>=from&&d<=today){const n=Math.max(0,Number(v)||0);if(d.startsWith(month))inMonth+=n;else before+=n}
    return before+Math.max(inMonth,this.used());
  }
  /**
   * Today's share: what was left of the month at the start of today divided by the days left, but never above the steady rate
   * (the cap over the days in this month, at least one search). Days Webclaw did not search (a key saved late in the month, a
   * rejected key fixed days later) are given up, not crammed into the month's last days next to the next month's budget, inside
   * one billing month. A cap under one search a day still adds up to a search on later days.
   */
  dailyAllowance(){
    const d=new Date(this.now()),days=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate(),left=days-d.getUTCDate()+1;
    return Math.max(0,Math.min(Math.ceil((this.limit-Math.max(0,this.used()-this.usedToday()))/left),Math.max(this.perSearch,Math.ceil(this.limit/days))));
  }
  waiting(){const t=Date.parse(this.state.webclaw_retry_at||'');return Number.isFinite(t)&&t>this.now()}
  /**
   * Searches (not credits) left now: the cap over this UTC month and over the last 31 days, today's paced share, the plan's
   * own credits (when read) and this run's limit (none in a dry run), whichever is smallest.
   */
  remaining(){
    if(!this.enabled||this.blocked||this.waiting())return 0;
    const credits=Math.min(this.limit-this.used(),this.limit-this.usedWindow(),this.dailyAllowance()-this.usedToday(),this.balance??Infinity);
    return Math.max(0,Math.min(Math.floor(credits/this.perSearch),this.maxSearches-this.calls));
  }
  canSearch(){return this.remaining()>0}
  /** WEBCLAW_MONTHLY_CREDITS under one search (0 included) turns Webclaw off: no search and no balance read, every month. */
  off(){return this.limit<this.perSearch}
  /**
   * Why Webclaw cannot search for the rest of this period although nothing stopped it this cycle (a fixed code, published as
   * spend.webclaw.paused), or null. Today's paced share being used up is not a pause: it renews tomorrow.
   */
  paused(){
    if(!this.enabled||this.blocked)return null;
    if(this.off())return 'off';
    if(this.waiting())return 'rate_limited';
    if(this.limit-this.used()<this.perSearch)return 'monthly_cap';
    if(this.balance!=null&&this.balance<this.perSearch)return 'plan_credits';
    return null;
  }
  /** The last published counts (spend.webclaw), so a new or out-of-date vault never restarts the cap or today's pacing. */
  carry(prev,at){carryCounts(this.state.webclaw_usage,this.state.webclaw_days,{month:prev?.credits_this_month,today:prev?.credits_today},at,this.now())}
  /**
   * A live cycle since the last published one never published (cancelled, failed or timed out; unpublished.mjs): what it spent
   * is in no count, so the rest of today's share is counted as spent before any search (Webclaw searches resume tomorrow).
   * However many runs are cancelled, at most one day's share then goes uncounted. Returns the credits added.
   */
  assumeTodaySpent(){if(!this.enabled||this.off())return 0;return assumeSpent(this.state.webclaw_usage,this.state.webclaw_days,this.day(),this.dailyAllowance()-this.usedToday())}
  /**
   * Once a cycle, after discovery: cycles in a row in which Webclaw ran and stopped on an answer it should not give (requests
   * refused, an unexpected answer). Two or more mean its API has probably changed (alert webclaw_format). A cycle in which
   * Webclaw sent nothing leaves the count as it is.
   */
  trouble(){
    if(this.calls>0)this.state.webclaw_trouble=['refused','bad_response'].includes(this.blocked)?(this.state.webclaw_trouble||0)+1:0;
    return this.state.webclaw_trouble||0;
  }
  /** HTTP 429: Retry-After (at most 6 h) is kept, so later cycles send nothing until then, then Webclaw stops for this cycle. */
  rateLimited(res,where){const s=Number(res.headers?.get?.('retry-after'));
    if(Number.isFinite(s)&&s>0)this.state.webclaw_retry_at=new Date(this.now()+Math.min(s,6*3600)*1000).toISOString();
    return this.stop('rate_limited',`rate limit reached${where} (HTTP 429); stopped for this cycle`)}
  charge(n){const day=this.day(),month=day.slice(0,7);
    this.state.webclaw_usage[month]=(this.state.webclaw_usage[month]||0)+n;this.state.webclaw_days[day]=(this.state.webclaw_days[day]||0)+n;
    this.credits+=n;if(this.balance!=null)this.balance=Math.max(0,this.balance-n)}
  /** Stops Webclaw for this cycle; `reason` is a fixed code published in spend.webclaw.blocked. Log text never holds the query, key or response body. */
  stop(reason,why){if(!this.blocked){this.blocked=reason;this.log(`webclaw: ${why}`)}return null}
  /**
   * Once a cycle before discovery (GET /v1/usage): only the plan's own credits are spendable, never purchased packs. The
   * endpoint is not in Webclaw's published API reference, so its answer is advisory (see the header): a 402 (no credits) or
   * a 429 stops Webclaw, which can only spend less; a 401 is logged and the first search's own status decides; anything else
   * leaves the monthly cap in charge, and balanceRead false is published. Nothing is sent inside a Retry-After wait.
   */
  async checkBalance(){
    if(!this.enabled||this.blocked||this.waiting()||this.off())return null;
    this.balanceTried=true;
    const unread=why=>{this.log(`webclaw: the credit balance could not be read${why}; purchased credit packs are not excluded, and the monthly cap alone limits searches`);return null};
    let res,b;
    try{res=await this.fetch(`${WEBCLAW_API}/usage`,{headers:{Authorization:`Bearer ${this.key}`,Accept:'application/json'},signal:AbortSignal.timeout(10000)});
      b=res.ok?await res.json().catch(()=>null):null}
    catch{this.balanceStatus='unreachable';return unread('')}
    this.balanceStatus=res.status;
    if(res.status===402)return this.stop('no_credits','no credits left (HTTP 402); searches resume after the monthly reset');
    if(res.status===429)return this.rateLimited(res,' on the balance read');
    const left=b?.credits_remaining==null?NaN:Number(b.credits_remaining);
    if(!Number.isFinite(left))return unread(` (HTTP ${res.status}${res.status===401?': the search itself decides whether the key works':''})`);
    this.calibrate(left);
    const bought=Math.max(0,Number(b.purchased_credits)||0);
    this.balance=Math.max(0,Math.floor(left-Math.min(bought,left)));this.balanceRead=true;
    if(left>0&&this.balance<this.perSearch)this.log('webclaw: the credits left are purchased credit packs, which are never spent; Webclaw searches wait for the plan\'s monthly credits');
    return this.balance;
  }
  /** Same shape as DataForSEO.serp: [{url,domain,title,description,rank}], [] for a real empty answer, null when the search could not run. */
  serp(keyword,{depth=WEBCLAW_RESULTS,location=2840,language='en'}={}){
    const run=this.queue.then(()=>this.one(keyword,{depth,location,language}));
    this.queue=run.catch(()=>null);
    return run;
  }
  async one(keyword,{depth,location,language}){
    if(!this.canSearch())return null;
    const wait=this.last+this.gapMs-Date.now();if(wait>0)await sleep(wait);
    if(!this.canSearch())return null;
    const num=Math.max(1,Math.min(WEBCLAW_RESULTS,Math.floor(Number(depth))||WEBCLAW_RESULTS));
    this.charge(this.perSearch);this.calls++;this.state.webclaw_searches=(Number(this.state.webclaw_searches)||0)+1;this.last=Date.now();
    const lang=/^[a-z]{2}$/i.test(String(language||''))?String(language).toLowerCase():'en';
    const body={query:String(keyword||''),num_results:num,scrape:false,country:COUNTRY[location]||'us',lang};
    // The body is read inside the try and parsed after it: an answer cut off mid-body (the timeout firing while it streams, a
    // dropped connection) is a request that failed, tried once more in the cycle, not an answer in a changed shape.
    let res,text=null,data=null;
    try{res=await this.fetch(`${WEBCLAW_API}/search`,{method:'POST',headers:{Authorization:`Bearer ${this.key}`,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(this.timeoutMs)});
      if(res.ok)text=await res.text()}
    catch{if(++this.errors>=2)return this.stop('unavailable','search could not be reached twice; stopped for this cycle');this.log('webclaw: search could not be reached; retried next cycle');return null}
    if(res.status===401)return this.stop('rejected','the API key was rejected (HTTP 401); save a new one under ⚙ Settings');
    if(res.status===403)return this.stop('not_allowed','the API key may not run searches (HTTP 403: plan or key scope)');
    if(res.status===402)return this.stop('no_credits','no credits left (HTTP 402); searches resume after the monthly reset');
    if(res.status===429)return this.rateLimited(res,'');
    if(res.status>=500){if(++this.errors>=2)return this.stop('unavailable',`server error twice (HTTP ${res.status}); stopped for this cycle`);this.log(`webclaw: server error (HTTP ${res.status}); retried next cycle`);return null}
    // 400/413/422 reject this request (a query Webclaw will not run), not the account: discoverProspects hands that query to
    // DataForSEO or Brave, and after a second refusal never sends it to Webclaw again; only a second refused query in the same
    // cycle stops Webclaw. Any other 4xx (a missing endpoint) stops it at once.
    if(res.status===400||res.status===413||res.status===422){this.refused.add(String(keyword||''));
      if(this.refused.size>=2)return this.stop('refused',`two searches were refused (HTTP ${res.status}); stopped for this cycle`);
      this.log(`webclaw: a search was refused (HTTP ${res.status}); another provider runs it, and Webclaw never gets it again if it is refused again`);return null}
    if(!res.ok)return this.stop('refused',`the search request was refused (HTTP ${res.status}); stopped for this cycle`);
    try{data=JSON.parse(text)}catch{}
    if(!data||!Array.isArray(data.results))return this.stop('bad_response','the search answer had no result list; stopped for this cycle');
    this.errors=0;
    if(data.scrape===true){this.charge(WEBCLAW_CREDITS_PER_SEARCH*data.results.length);this.stop('bad_response','result pages were fetched although scrape:false was sent; stopped for this cycle')}
    const seen=new Set(),out=[];
    // `url` (the REST reference) or `link` (the open-source client's field name).
    data.results.forEach((r,i)=>{const url=webclawResultUrl(r?.url)||webclawResultUrl(r?.link);if(!url||seen.has(url))return;seen.add(url);
      out.push({url,domain:hostOf(url),title:String(r.title??'').slice(0,300),description:String(r.snippet??r.description??'').slice(0,500),rank:Number.isInteger(r.position)&&r.position>0?r.position:i+1})});
    // Results with none usable (all Google wrappers, or a field renamed) mean a changed answer, not an empty search: retried next
    // cycle like DataForSEO.serp's same case, so no query is marked done for nothing.
    if(data.results.length>=3&&!out.length)return this.stop('bad_response','the search answer had no usable result link; stopped for this cycle');
    return out.slice(0,num);
  }
}
