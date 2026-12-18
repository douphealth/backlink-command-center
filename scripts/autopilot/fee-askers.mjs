/**
 * Fee askers: publishers, and the agencies that answer for them, who replied to a link suggestion with a price. Autopilot never
 * pays, so a second pitch to them, or to another site the same agency sells, only earns another rate card. On 2026-12-16 a pitch to
 * healthworkscollective.com was answered from rankmedia.co ($130 per link insertion), an agency that sells several publications.
 *
 * state.fee_askers = {domains:{root:at}, agents:{root:{at, sites:[root...]}}}:
 *   domains: the root domain of every publisher whose reply asked for money;
 *   agents:  the reply's own domain when it is neither the publisher's nor a webmail provider (an agency inbox).
 * feeAskerReason() is checked at qualification (domain and page) and again before a pitch leaves (domain, address and page):
 * a known fee asker, an address at a known agency, or a page naming a known agency's address or linking to its site.
 * Kept a year; at most 2,000 domains and 300 agencies (oldest dropped). Published from here: counts only.
 */
import {rootDomain,hostOf} from './util.mjs';

const WEBMAIL=/^(?:gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|proton(?:mail)?|pm|aol|gmx|zoho|yandex|mail|web|fastmail|hey|tutanota|qq|163|naver)\./;
const KEEP_MS=365*864e5,MAX_DOMAINS=2000,MAX_AGENTS=300;
const domainOfEmail=e=>{const m=String(e||'').toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})>?\s*$/);return m?rootDomain(m[1]):''};
const trim=(obj,max,at=v=>v)=>{const k=Object.keys(obj);if(k.length<=max)return;k.sort((a,b)=>String(at(obj[a])).localeCompare(String(at(obj[b]))));for(const x of k.slice(0,k.length-max))delete obj[x]};

/** Remember a fee request: the publisher's domain, and the replying agency's domain when it is a third party. */
export function noteFeeAsker(state,p,reply,now=Date.now()){
  const f=state.fee_askers??={domains:{},agents:{}};f.domains??={};f.agents??={};
  const at=new Date(now).toISOString(),site=rootDomain(p?.domain||hostOf(p?.page_url||''));
  if(site)f.domains[site]=at;
  const from=domainOfEmail(reply?.from||'');
  let agent=null;
  if(from&&site&&from!==site&&!WEBMAIL.test(from)){
    const a=f.agents[from]??={sites:[]};a.at=at;if(!a.sites.includes(site))a.sites=[...a.sites,site].slice(-20);agent=from;
  }
  for(const [k,v] of Object.entries(f.domains))if(now-Date.parse(v)>KEEP_MS)delete f.domains[k];
  for(const [k,v] of Object.entries(f.agents))if(now-Date.parse(v?.at)>KEEP_MS)delete f.agents[k];
  trim(f.domains,MAX_DOMAINS);trim(f.agents,MAX_AGENTS,v=>v?.at);
  return {site,agent};
}

const esc=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
/**
 * Why this publisher should not be pitched, or null. `domain` is the publisher's host, `email` the address we would write to,
 * `html` its page (optional). Our own sites are never fee askers (the caller only passes publishers).
 */
export function feeAskerReason(state,{domain='',email='',html=''}={}){
  const f=state?.fee_askers;if(!f)return null;
  const site=rootDomain(domain);
  if(site&&f.domains?.[site])return 'Asked us for a fee before';
  const agents=Object.keys(f.agents||{});if(!agents.length)return null;
  const to=domainOfEmail(email);
  if(to&&f.agents[to])return 'Sold by a link agency that asked us for a fee';
  if(site&&f.agents[site])return 'Link agency that asked us for a fee';
  if(html){
    const body=String(html).slice(0,400000).toLowerCase();
    for(const a of agents){
      if(a===site)continue;
      // Their address on the page ("advertise: sales@agency.com"), or a link to the agency's own site.
      if(body.includes(`@${a}`)||new RegExp(`href\\s*=\\s*["']?https?://(?:[a-z0-9-]+\\.)*${esc(a)}(?:[/:"'?#\\s>]|$)`).test(body))return 'Sold by a link agency that asked us for a fee';
    }
  }
  return null;
}

/** Counts for the public summary. */
export const feeAskerCounts=state=>({domains:Object.keys(state?.fee_askers?.domains||{}).length,agents:Object.keys(state?.fee_askers?.agents||{}).length});
