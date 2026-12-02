/**
 * Paid prospect search providers, both returning DataForSEO.serp's result shape. The order is set in prospect.mjs
 * (discoverProspects): Webclaw while it has budget, then DataForSEO within its caps, then Brave.
 *
 * Webclaw (preferred): searches are paid from the plan's prepaid monthly credits and return the real result URLs (Google
 * results from DataForSEO arrive wrapped and ~40% of them cannot be resolved). It is counted in credits, conservatively
 * (10 a search, the highest documented rate, counted when the request is sent), capped per month (WEBCLAW_MONTHLY_CREDITS,
 * default 4,000) and paced per day; when the plan's balance can be read, purchased credit packs are never spent.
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

const WEBCLAW_API='https://api.webclaw.io/v1';
/** Results asked for per search: 10 is valid under every Webclaw source (REST reference and MCP tool: num_results 1-10; search page: default 10). */
export const WEBCLAW_RESULTS=10;
/** Credits one search is counted at: 10 results at the highest documented rate (1 credit per result; the search page says 2 per 10). Over-counting can only under-use the cap. */
export const WEBCLAW_CREDITS_PER_SEARCH=10;
/** A result link we may use: http(s), a host, no credentials, not a Google page or redirect wrapper; fragment dropped; at most 2048 chars. */
export function webclawResultUrl(v){
  let u;try{u=new URL(String(v||''))}catch{return null}
  if(!/^https?:$/.test(u.protocol)||!u.hostname||u.username||u.password||isGoogleHost(u.hostname))return null;
  u.hash='';const s=u.toString();return s.length<=2048?s:null;
}
export class WebclawSearch{
  constructor({apiKey,state,monthlyCredits=4000,fetchImpl=fetch,log=()=>{},gapMs=1100,now=()=>Date.now(),timeoutMs=30000}){
    this.key=String(apiKey||'').trim().replace(/^bearer\s+/i,'').trim();this.state=state;this.limit=Math.max(0,Math.floor(Number(monthlyCredits)||0));
    this.fetch=fetchImpl;this.log=log;this.gapMs=gapMs;this.now=now;this.timeoutMs=timeoutMs;
    this.calls=0;this.credits=0;this.errors=0;this.last=0;this.queue=Promise.resolve();this.blocked=null;this.balance=null;
    state.webclaw_usage??={};state.webclaw_days??={};
    for(const k of Object.keys(state.webclaw_usage).sort().slice(0,-13))delete state.webclaw_usage[k];
    for(const k of Object.keys(state.webclaw_days).sort().slice(0,-40))delete state.webclaw_days[k];
  }
  get enabled(){return !!this.key}
  day(){return new Date(this.now()).toISOString().slice(0,10)}
  used(){return this.state.webclaw_usage[this.day().slice(0,7)]||0}
  usedToday(){return this.state.webclaw_days[this.day()]||0}
  dailyAllowance(){
    const d=new Date(this.now()),days=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate(),left=days-d.getUTCDate()+1;
    return Math.max(0,Math.ceil((this.limit-Math.max(0,this.used()-this.usedToday()))/left));
  }
  waiting(){const t=Date.parse(this.state.webclaw_retry_at||'');return Number.isFinite(t)&&t>this.now()}
  /** Searches (not credits) left now: the monthly cap, today's paced share and the plan's own credits (when read), whichever is smallest. */
  remaining(){
    if(!this.enabled||this.blocked||this.waiting())return 0;
    const credits=Math.min(this.limit-this.used(),this.dailyAllowance()-this.usedToday(),this.balance??Infinity);
    return Math.max(0,Math.floor(credits/WEBCLAW_CREDITS_PER_SEARCH));
  }
  canSearch(){return this.remaining()>0}
  charge(n){const day=this.day(),month=day.slice(0,7);
    this.state.webclaw_usage[month]=(this.state.webclaw_usage[month]||0)+n;this.state.webclaw_days[day]=(this.state.webclaw_days[day]||0)+n;
    this.credits+=n;if(this.balance!=null)this.balance=Math.max(0,this.balance-n)}
  /** Stops Webclaw for this cycle; `reason` is a fixed code published in spend.webclaw.blocked. Log text never holds the query, key or response body. */
  stop(reason,why){if(!this.blocked){this.blocked=reason;this.log(`webclaw: ${why}`)}return null}
  /** Once a cycle before discovery (GET /v1/usage, free per the docs): only the plan's own credits are spendable, never purchased packs. Any failure leaves the cap in charge. */
  async checkBalance(){
    if(!this.enabled||this.blocked)return null;
    let res,b;
    try{res=await this.fetch(`${WEBCLAW_API}/usage`,{headers:{Authorization:`Bearer ${this.key}`,Accept:'application/json'},signal:AbortSignal.timeout(10000)});
      b=res.ok?await res.json().catch(()=>null):null}
    catch{this.log('webclaw: the credit balance could not be read; the monthly cap alone limits searches');return null}
    if(res.status===401)return this.stop('rejected','the API key was rejected (HTTP 401); save a new one under ⚙ Settings');
    if(res.status===402)return this.stop('no_credits','no credits left (HTTP 402); searches resume after the monthly reset');
    const left=b?.credits_remaining==null?NaN:Number(b.credits_remaining);
    if(!Number.isFinite(left)){this.log(`webclaw: the credit balance could not be read (HTTP ${res.status}); the monthly cap alone limits searches`);return null}
    const bought=Math.max(0,Number(b.purchased_credits)||0);
    this.balance=Math.max(0,Math.floor(left-Math.min(bought,left)));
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
    this.charge(WEBCLAW_CREDITS_PER_SEARCH);this.calls++;this.last=Date.now();
    const lang=/^[a-z]{2}$/i.test(String(language||''))?String(language).toLowerCase():'en';
    const body={query:String(keyword||''),num_results:num,scrape:false,country:COUNTRY[location]||'us',lang};
    let res,data;
    try{res=await this.fetch(`${WEBCLAW_API}/search`,{method:'POST',headers:{Authorization:`Bearer ${this.key}`,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(this.timeoutMs)});
      data=res.ok?await res.json().catch(()=>null):null}
    catch{if(++this.errors>=2)return this.stop('unavailable','search could not be reached twice; stopped for this cycle');this.log('webclaw: search could not be reached; retried next cycle');return null}
    if(res.status===401)return this.stop('rejected','the API key was rejected (HTTP 401); save a new one under ⚙ Settings');
    if(res.status===403)return this.stop('not_allowed','the API key may not run searches (HTTP 403: plan or key scope)');
    if(res.status===402)return this.stop('no_credits','no credits left (HTTP 402); searches resume after the monthly reset');
    if(res.status===429){const s=Number(res.headers?.get?.('retry-after'));
      if(Number.isFinite(s)&&s>0)this.state.webclaw_retry_at=new Date(this.now()+Math.min(s,6*3600)*1000).toISOString();
      return this.stop('rate_limited','rate limit reached (HTTP 429); stopped for this cycle')}
    if(res.status>=500){if(++this.errors>=2)return this.stop('unavailable',`server error twice (HTTP ${res.status}); stopped for this cycle`);this.log(`webclaw: server error (HTTP ${res.status}); retried next cycle`);return null}
    if(!res.ok)return this.stop('refused',`the search request was refused (HTTP ${res.status}); stopped for this cycle`);
    if(!data||!Array.isArray(data.results))return this.stop('bad_response','the search answer had no result list; stopped for this cycle');
    this.errors=0;
    if(data.scrape===true){this.charge(WEBCLAW_CREDITS_PER_SEARCH*data.results.length);this.stop('bad_response','result pages were fetched although scrape:false was sent; stopped for this cycle')}
    const seen=new Set(),out=[];
    data.results.forEach((r,i)=>{const url=webclawResultUrl(r?.url);if(!url||seen.has(url))return;seen.add(url);
      out.push({url,domain:hostOf(url),title:String(r.title??'').slice(0,300),description:String(r.snippet??r.description??'').slice(0,500),rank:Number.isInteger(r.position)&&r.position>0?r.position:i+1})});
    return out.slice(0,num);
  }
}
