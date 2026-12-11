/**
 * The public summary's last gate (SEC-1). public/data/autopilot.json is committed to a public repository and served by
 * Cloudflare Pages, so what it may hold is named here explicitly instead of trusted to each stage:
 *   - top-level keys: only those in PUBLIC_SUMMARY_KEYS; any other key is dropped (a new field must be added here on purpose);
 *   - strings anywhere in it: no address, no secret-shaped token, no URL on a host that is not one of our sites, and no
 *     secret-named field holding text. A string that fails is replaced by WITHHELD; the cycle still writes everything else.
 * guardPublicSummary changes the summary in place and returns what it removed (key names, counts and leak kinds only:
 * never the removed text), which run.mjs logs and publishes as `public_guard`.
 */
export const PUBLIC_SUMMARY_KEYS=Object.freeze(['schema','generated_at','duration_s','dry_run','schedule','capabilities','sender','send_readiness',
  'partnership_pilot','restoration','publisher_outcomes','exchange_diagnosis','setup','stages','http_total','totals','spend','outreach','funnel',
  'funnel_stale','history','learning','sites','best_urls','internal_links','revenue_paths','indexation','search_performance','gsc_sitemaps','analytics',
  'google_index','bing','tuning','backlinks','link_impact','log','exchanges','owner_actions','paused_sites','sources7d','attention','watchdog','public_guard']);
export const WITHHELD='[withheld]';

const EMAIL=/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/i;
// Known credential formats (providers this project uses or could be handed), then a generic high-entropy run: 32+ characters
// mixing upper case, lower case and digits with no separators, which page slugs, ids and dates never are.
const SECRETS=[['github_token',/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})/],['api_key',/\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/],
  ['aws_key',/\bAKIA[0-9A-Z]{16}\b/],['google_key',/\bAIza[0-9A-Za-z_-]{35}\b/],['google_token',/\bya29\.[0-9A-Za-z_-]{20,}|\b1\/\/0[0-9A-Za-z_-]{20,}/],
  ['slack_token',/\bxox[abprs]-[0-9A-Za-z-]{10,}/],['jwt',/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/],
  ['private_key',/-----BEGIN [A-Z ]*PRIVATE KEY-----/],['bearer',/\bbearer\s+[A-Za-z0-9._~+\/-]{20,}/i]];
const RUN=/[A-Za-z0-9+\/_=]{32,}/g;
const highEntropy=s=>{for(const [m] of s.matchAll(RUN))if(/[A-Z]/.test(m)&&/[a-z]/.test(m)&&/\d/.test(m)&&new Set(m).size>=16)return true;return false};
const SECRET_NAME=/(?:^|_)(?:api_?key|secret|password|passwd|token|access_token|refresh_token|client_secret|private_key|cookie|authorization)$/i;
const URL_RE=/\bhttps?:\/\/([^\s\/"'<>)\]]+)/gi;

const ownHost=(host,own)=>{const h=String(host).toLowerCase().replace(/:\d+$/,'').replace(/^www\./,'');return own.some(d=>h===d||h.endsWith('.'+d))};

/** Why a string may not be published, or null. `own`: our sites' domains (lower case, no www). */
export function leakKind(text,{own=[],field=''}={}){
  const s=String(text);
  if(EMAIL.test(s))return 'email';
  for(const [kind,re] of SECRETS)if(re.test(s))return kind;
  if(highEntropy(s))return 'high_entropy';
  for(const [,host] of s.matchAll(URL_RE))if(!ownHost(host,own))return 'foreign_url';
  if(field&&SECRET_NAME.test(field)&&s.trim().length>=8)return 'secret_field';
  return null;
}

/** Scan a value; returns [{path,kind}] for every string that may not be published (paths use [] for array items). */
export function publicLeaks(value,{own=[]}={}){
  const out=[];
  const walk=(v,path,field,depth)=>{
    if(depth>40){out.push({path,kind:'too_deep'});return}
    if(typeof v==='string'){const kind=leakKind(v,{own,field});if(kind)out.push({path,kind});return}
    if(!v||typeof v!=='object')return;
    if(Array.isArray(v)){v.forEach((x,i)=>walk(x,`${path}[${i}]`,field,depth+1));return}
    for(const [k,x] of Object.entries(v)){
      const kk=leakKind(k,{own});if(kk)out.push({path:`${path}.<key>`,kind:kk,key:true});
      walk(x,`${path}.${k}`,k,depth+1)}
  };
  walk(value,'',null,0);
  return out;
}

/** Enforce the allowlist and withhold every leaking string, in place. Returns {dropped_keys,withheld,kinds}. */
export function guardPublicSummary(summary,{own=[]}={}){
  const ownL=own.map(d=>String(d).toLowerCase().replace(/^www\./,''));
  const allowed=new Set(PUBLIC_SUMMARY_KEYS),dropped_keys=[];
  for(const k of Object.keys(summary))if(!allowed.has(k)){dropped_keys.push(leakKind(k,{own:ownL})?WITHHELD:k);delete summary[k]}
  const kinds={};let withheld=0;
  const fix=(v,field,depth)=>{
    if(typeof v==='string'){const kind=leakKind(v,{own:ownL,field});if(!kind)return v;withheld++;kinds[kind]=(kinds[kind]||0)+1;return WITHHELD}
    if(!v||typeof v!=='object'||depth>40)return v;
    if(Array.isArray(v)){for(let i=0;i<v.length;i++)v[i]=fix(v[i],field,depth+1);return v}
    for(const k of Object.keys(v)){
      const val=fix(v[k],k,depth+1);
      if(leakKind(k,{own:ownL})){withheld++;kinds.key=(kinds.key||0)+1;delete v[k]}else v[k]=val}
    return v;
  };
  for(const k of Object.keys(summary))summary[k]=fix(summary[k],k,0);
  return {dropped_keys,withheld,kinds};
}
