// Give first, unconditionally (cite-first.mjs): which page of ours cites whom, the pitch hold, verification on our own page,
// and the email that opens with the verified citation and never offers anything in return.
import test from 'node:test';
import assert from 'node:assert/strict';
const CF=await import('../../scripts/autopilot/cite-first.mjs');
const {planCitations,verifyCitations,citationHold,citeFirstCounts,citationTasks,CITE}=CF;
const {buildPageIndex}=await import('../../scripts/autopilot/our-pages.mjs');
const {templatePitch,pitchProblem,OPT_OUT}=await import('../../scripts/autopilot/pitch.mjs');

const DAY=864e5,NOW=Date.parse('2026-12-17T12:00:00Z'),iso=t=>new Date(t).toISOString();
const SITES=[{domain:'gearuptofit.com',topic:'running shoes'},{domain:'runlab.example',topic:'running'},{domain:'plantastichaven.com',topic:'houseplant care'}];
const body=n=>Array.from({length:n},(_,i)=>['Choosing running shoes for new runners starts with cushioning and fit.','Road running shoes differ from trail shoes in grip.','Beginners should rotate running shoes every few hundred miles.'][i%3]).join(' ');
const page=(site,path,title,extra={})=>({url:`https://${site}${path}`,canonical:`https://${site}${path}`,status:200,title,h1:title,h2:['How to choose running shoes','Cushioning and fit for new runners'],
  terms:['running shoes','new runners','cushioning','fit','road running'],words:900,external_links:[],external_hosts:[],...extra});
const crawl=[{site:'runlab.example',pages:[page('runlab.example','/running-shoes-for-new-runners','Running shoes for new runners: cushioning and fit'),
  page('runlab.example','/marathon-fueling','Marathon fueling plan for race day',{h2:['Carbs before the race'],terms:['marathon fueling','race day','carbs']})]},
  {site:'gearuptofit.com',pages:[page('gearuptofit.com','/best-running-shoes','Best running shoes for new runners')]},
  {site:'plantastichaven.com',pages:[page('plantastichaven.com','/monstera-care','Monstera care guide',{h2:['Watering'],terms:['monstera care','watering']})]}];
const prospect=(id,o={})=>({id,site:'gearuptofit.com',domain:`${id}.example`,page_url:`https://${id}.example/running-shoes-for-beginners`,title:'Running shoes for new runners: a beginner guide',
  excerpt:body(6),email:`editor@${id}.example`,status:'ready',score:80,found_at:iso(NOW-2*DAY),history:[],asset_url:'https://gearuptofit.com/shoe-finder/',...o});
const index=()=>buildPageIndex(crawl,SITES);
// The owner places cite-first citations (one went live 5 days ago, its publisher already pitched): pitches wait for new ones.
const placed=()=>prospect('placed',{status:'sent',history:[{type:'initial',at:iso(NOW-4*DAY)}],cite_first:{status:'live',site:'plantastichaven.com',page:'https://plantastichaven.com/monstera-care',
  created_at:iso(NOW-8*DAY),live_at:iso(NOW-5*DAY)}});

test('a ready publisher gets one citation from a related article on ANOTHER of our sites, and its pitch waits for it',()=>{
  const state={prospects:{a:prospect('pubone'),e:placed()},suppression:{}};
  const r=planCitations({state,index:index(),sites:SITES,now:new Date(NOW)});
  assert.equal(r.proposed,1);const c=state.prospects.a.cite_first;
  assert.equal(c.status,'proposed');assert.equal(c.site,'runlab.example','never the promoted site, never an unrelated one');
  assert.equal(c.page,'https://runlab.example/running-shoes-for-new-runners');assert.equal(c.their_url,state.prospects.a.page_url);
  assert.equal(Date.parse(c.hold_until)-NOW,CITE.holdDays*DAY);
  assert.ok(citationHold(state.prospects.a,NOW));assert.ok(!citationHold(state.prospects.a,NOW+CITE.holdDays*DAY+1));
  assert.deepEqual(citationTasks(state).map(t=>t.domain),['pubone.example']);
  // Planned once: a second cycle proposes nothing new for it.
  assert.equal(planCitations({state,index:index(),sites:SITES,now:new Date(NOW+DAY)}).proposed,0);
});

test('only uncontacted, unheld, plain editorial prospects; one citation per page of ours',()=>{
  const state={suppression:{'gone.example':{reason:'Opt-out'}},prospects:{
    m:prospect('ment',{kind:'mention'}),s:prospect('sent',{history:[{type:'initial',at:iso(NOW-DAY)}]}),x:prospect('xch',{exchange:{status:'offered'}}),
    f:prospect('fee',{fee_request:{amount:50}}),g:prospect('gone'),n:prospect('noemail',{email:''}),old:prospect('old',{found_at:iso(NOW-200*DAY)}),
    c:prospect('cited',{cited_by_us:{our_url:'https://runlab.example/x'}}),p1:prospect('pone',{score:90}),p2:prospect('ptwo',{score:85}),e:placed()}};
  const r=planCitations({state,index:index(),sites:SITES,now:new Date(NOW)});
  const got=Object.values(state.prospects).filter(p=>p.cite_first?.status==='proposed').map(p=>p.domain);
  assert.deepEqual(got,['pone.example'],'the strongest eligible one; the only related page of ours is then taken');
  assert.equal(r.no_page,1);
});

test('an open citation is withdrawn when the prospect moves on, and expires unplaced after the hold',()=>{
  const state={suppression:{},prospects:{a:prospect('pubone'),b:prospect('pubtwo',{site:'gearuptofit.com'}),e:placed()}};
  state.prospects.a.cite_first={status:'proposed',site:'runlab.example',page:'https://runlab.example/a',created_at:iso(NOW-11*DAY),hold_until:iso(NOW-DAY)};
  state.prospects.b.cite_first={status:'proposed',site:'runlab.example',page:'https://runlab.example/b',created_at:iso(NOW-DAY),hold_until:iso(NOW+9*DAY)};
  state.prospects.b.status='owner_skipped';
  const r=planCitations({state,index:null,sites:SITES,now:new Date(NOW)});
  assert.deepEqual([r.expired,r.withdrawn],[1,1]);
  assert.equal(state.prospects.a.cite_first.status,'expired');assert.equal(state.prospects.b.cite_first.status,'withdrawn');
  assert.ok(!citationHold(state.prospects.a,NOW),'the pitch goes out ordinarily');
});

test('verification reads our page: the exact article link makes it live and the pitch\'s citation; a removed link is taken back',async()=>{
  const state={suppression:{},prospects:{a:prospect('pubone'),e:placed()}};
  planCitations({state,index:index(),sites:SITES,now:new Date(NOW)});
  const p=state.prospects.a;let html='<main><p>No link yet.</p></main>';const asked=[];
  const fetchImpl=async url=>{asked.push(url);return new Response(`<html><body>${html}</body></html>`,{status:200,headers:{'content-type':'text/html'}})};
  let v=await verifyCitations({state,fetchImpl,now:new Date(NOW+DAY)});
  assert.deepEqual([v.checked,v.verified],[1,0]);assert.equal(p.cite_first.status,'proposed');assert.equal(p.cited_by_us,undefined);
  // Another page of the same publisher is not their article.
  html='<main><p>See <a href="https://pubone.example/other-post">this</a>.</p></main>';
  v=await verifyCitations({state,fetchImpl,now:new Date(NOW+DAY)});assert.equal(v.verified,0);
  html='<main><p>As <a href="https://www.pubone.example/running-shoes-for-beginners/?utm_source=x">this beginner guide</a> explains, fit matters.</p></main>';
  v=await verifyCitations({state,fetchImpl,now:new Date(NOW+2*DAY)});
  assert.equal(v.verified,1);assert.equal(p.cite_first.status,'live');
  assert.deepEqual({...p.cited_by_us,verified_at:undefined},{our_url:'https://runlab.example/running-shoes-for-new-runners',our_title:p.cite_first.title,via:'cite_first',verified_at:undefined});
  assert.ok(!citationHold(p,NOW+2*DAY));
  // Re-read only after recheckDays; then gone -> removed.
  v=await verifyCitations({state,fetchImpl,now:new Date(NOW+3*DAY)});assert.equal(v.checked,0);
  html='<main><p>Rewritten.</p></main>';
  v=await verifyCitations({state,fetchImpl,now:new Date(NOW+2*DAY+CITE.recheckDays*DAY)});
  assert.equal(v.removed,1);assert.equal(p.cite_first.status,'removed');assert.equal(p.cited_by_us,undefined);
  // A failed fetch changes nothing.
  const s2={suppression:{},prospects:{a:prospect('pubone'),e:placed()}};planCitations({state:s2,index:index(),sites:SITES,now:new Date(NOW)});
  v=await verifyCitations({state:s2,fetchImpl:async()=>new Response('',{status:503}),now:new Date(NOW+DAY)});
  assert.equal(v.fetch_failed,1);assert.equal(s2.prospects.a.cite_first.status,'proposed');
  assert.ok(asked.every(u=>u.startsWith('https://runlab.example/')),'only our own page is fetched');
});

test('the pitch opens with the verified citation, discloses that we run that site, and offers nothing in return',()=>{
  const site=SITES[0],asset={url:'https://gearuptofit.com/shoe-finder/',title:'Running Shoe Finder',type:'tool',site:'gearuptofit.com'};
  const p=prospect('pubone',{author:'Dana Lee',cited_by_us:{our_url:'https://runlab.example/running-shoes-for-new-runners',our_title:'Running shoes for new runners: cushioning and fit',via:'cite_first'}});
  const out=templatePitch(p,asset,{senderName:'Alex',site});
  const lines=out.body.split('\n');
  assert.equal(lines[0],'Hi Dana,');
  assert.equal(lines[2],'I also run runlab.example, where my article "Running shoes for new runners: cushioning and fit" already links to your article as a source.');
  assert.match(out.subject,/^Cited your "/);assert.equal(out.variant,'template:cited_first');assert.equal(out.context,'cited_by_us');
  assert.ok(out.body.includes(asset.url)&&out.body.includes(OPT_OUT));
  assert.doesNotMatch(out.body,/in return|exchange|swap|reciproc|link back|in exchange/i);
  assert.equal(pitchProblem(out,asset,{site,cited:true}),null);
  // Without the verified record the same sentence is refused as an unbacked claim.
  assert.equal(pitchProblem(out,asset,{site,cited:false}),'claims_placed');
  // A citation found by our own crawl (not cite-first) keeps the old wording; none at all, no opener.
  const plain=templatePitch(prospect('pubone',{cited_by_us:{our_url:'https://gearuptofit.com/blog/x'}}),asset,{senderName:'Alex',site});
  assert.doesNotMatch(plain.body,/I also run/);assert.notEqual(plain.variant,'template:cited_first');
});

test('public counts carry no addresses or URLs',()=>{
  const state={prospects:{a:{...prospect('pubone'),cite_first:{status:'live',live_at:iso(NOW)},history:[{type:'initial',at:iso(NOW+DAY)}],status:'replied'},
    b:{...prospect('pubtwo'),cite_first:{status:'proposed'}},c:{...prospect('pubthree'),cite_first:{status:'expired'}}}};
  const c=citeFirstCounts(state);
  assert.deepEqual(c,{open:1,live:1,pitched:1,replied:1,won:0,expired:1,withdrawn:0,removed:0});
});

test('dashboard: the owner sees what to cite where, escaped, with the HTML to paste, and the queue counts it',async()=>{
  const mem=new Map();
  globalThis.localStorage??={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
  globalThis.location??={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
  globalThis.history??={replaceState(){}};
  globalThis.document??={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
  const view=await import('../../public/autopilot-view.js');
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const h={escapeHTML:esc,niceTime:t=>String(t).slice(0,10),external:(u,l)=>`<a href="${esc(u)}">${esc(l||u)}</a>`,
    panel:(t,sub,b)=>`<section><h2>${esc(t)}</h2><p>${esc(sub)}</p>${b}</section>`,empty:(t,d)=>`<div>${esc(t)} ${esc(d)}</div>`};
  const p=(id,c)=>({...prospect(id),cite_first:c});
  const html=view.citationsPanel([p('pone',{status:'proposed',site:'runlab.example',page:'https://runlab.example/shoes',title:'Shoes <b>guide</b>',their_url:'https://pone.example/running-shoes-for-beginners',
    their_title:'Running shoes for new runners | Pone',created_at:iso(NOW),hold_until:iso(NOW+5*DAY)}),p('ptwo',{status:'expired'}),prospect('none')],h,NOW);
  assert.match(html,/Citations to add/);assert.match(html,/1 waiting for you/);assert.match(html,/pone\.example/);assert.doesNotMatch(html,/ptwo\.example/);
  assert.match(html,/&lt;a href=&quot;https:\/\/pone\.example\/running-shoes-for-beginners&quot;&gt;Running shoes for new runners&lt;\/a&gt;/,'the HTML to paste, escaped');
  assert.doesNotMatch(html,/<b>guide<\/b>/);assert.match(html,/No link is asked in return/);
  const q=view.decisionQueue({partnership_pilot:{cite_first:{open:2}}});
  assert.ok(q.some(x=>x.key==='cite_first'&&x.n===2&&/Add 2 citations in WordPress/.test(x.text)));
});

test('while the owner places no citations, no pitch waits: nothing is proposed and open holds are released at once',()=>{
  const {ownerPlacesCitations}=CF;
  const state={suppression:{},prospects:{a:prospect('pubone'),b:prospect('pubtwo')}};
  state.prospects.b.cite_first={status:'proposed',site:'runlab.example',page:'https://runlab.example/b',created_at:iso(NOW-DAY),hold_until:iso(NOW+9*DAY)};
  assert.equal(ownerPlacesCitations(state,NOW),false);
  assert.ok(citationHold(state.prospects.b,NOW),'held before this cycle');
  const r=planCitations({state,index:index(),sites:SITES,now:new Date(NOW)});
  assert.deepEqual([r.proposed,r.expired,r.owner_inactive],[0,1,true]);
  assert.equal(state.prospects.a.cite_first,undefined,'no new proposal');
  assert.equal(state.prospects.b.cite_first.status,'expired');assert.equal(state.prospects.b.cite_first.expired_reason,'owner_inactive');
  assert.ok(!citationHold(state.prospects.b,NOW),'its pitch goes out now');
  // A citation the owner placed long ago no longer counts; a recent one does, and proposals resume.
  const old=placed();old.cite_first.live_at=iso(NOW-(CITE.engagedDays+1)*DAY);
  assert.equal(ownerPlacesCitations({prospects:{e:old}},NOW),false);
  const s2={suppression:{},prospects:{a:prospect('pubone'),e:placed()}};
  assert.equal(ownerPlacesCitations(s2,NOW),true);
  assert.equal(planCitations({state:s2,index:index(),sites:SITES,now:new Date(NOW)}).proposed,1);
});
