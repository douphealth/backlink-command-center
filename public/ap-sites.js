import {pendingKey,heldWords,sid} from './autopilot-view.js';

export function sitesPanel(rows,h,{vaultOpen=false,token=false,s=null,keptAt='stopped'}={}){
  const {escapeHTML:e,n,panel,empty}=h,dash=v=>v==null?'<span class="muted" title="Unlock the vault to see this">—</span>':n(v);
  const pathOf=u=>{try{const p=new URL(u).pathname;return p==='/'?'Homepage':decodeURIComponent(p).replace(/\/$/,'').split('/').pop().replaceAll('-',' ')}catch{return u}};
  const row=x=>{const act=x.paused?'resume_site':'pause_site',q=x.queued,held=q&&heldWords(q,keptAt);
    // A dispatch that failed (hold 'error') waits for Send now: it never reads "sending…" (R7C-2).
    const failed=!held&&!q?.sent&&q?.hold==='error';
    const ctrl=q?`<span class="st-queued" role="status" tabindex="-1" id="stq-${sid(pendingKey(q.x))}" data-queued="${e(pendingKey(q.x))}" title="${held?held.title:q.sent?'Applied by the next run':failed?'Not sent to Autopilot yet: Send now on the Today tab':'Sending it to Autopilot'}">${q.x.a==='pause_site'?'Pause':'Resume'} requested · ${held?held.tag:q.sent?'next run':failed?'not sent':'sending…'}</span>`
      :`<button type="button" class="outline-btn st-btn${x.paused?' st-resume':''}" data-ap="do" data-act="${act}" data-site="${e(x.domain)}" aria-label="${x.paused?'Resume':'Pause'} outreach for ${e(x.domain)}">${x.paused?'▶ Resume':'❚❚ Pause'}</button>`;
    return `<tr class="${x.paused?'st-paused':''}"><td data-th="Site"><strong>${e(x.domain)}</strong>${x.paused?' <span class="tag amber">Paused</span>':''}<small>${n(x.eligible)} pages worth promoting${x.critical?` · <b class="st-bad">${n(x.critical)} cannot be indexed</b>`:''}</small></td>
      <td data-th="Ready" class="st-num">${dash(x.ready)}</td><td data-th="Sent" class="st-num">${n(x.sent)}</td><td data-th="Replies" class="st-num">${n(x.replies)}</td><td data-th="Prospects" class="st-num">${dash(x.prospects)}</td>
      <td data-th="Page we pitch" class="st-page">${x.pitch?`<a href="${e(x.pitch.url)}" target="_blank" rel="noopener noreferrer" title="${e(x.pitch.title)}">${e(pathOf(x.pitch.url))} ↗</a>${x.pitchable>1?`<small>${n(x.pitchable)} pages worth pitching</small>`:''}`:x.noPitch?'<span class="tag amber">No page worth pitching</span>':'<span class="muted">—</span>'}</td><td class="st-act">${ctrl}</td></tr>`};
  const pausedN=rows.filter(x=>x.paused).length;
  const notes=[!vaultOpen?'Ready and prospects per site need the unlocked vault; sent and replies come from the public summary.':'',
    s&&!Array.isArray(s.paused_sites)?'Paused sites are listed from the next cycle on.':''].filter(Boolean);
  return panel('Your sites',`${n(rows.length)} sites${pausedN?` · ${n(pausedN)} paused`:''}. A paused site gets no pitch, follow-up, form message or automatic answer; its replies and opt-outs are still read.`,
    rows.length?`<div class="ap-stack st-table table-wrap"><table><thead><tr><th scope="col">Site</th><th scope="col">Ready</th><th scope="col">Sent</th><th scope="col">Replies</th><th scope="col">Prospects</th><th scope="col">Page we pitch</th><th scope="col"><span class="sr-only">Pause or resume</span></th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table></div>${notes.length?`<p class="ap-note ap-pad">${e(notes.join(' '))}</p>`:''}`
      :empty('No sites crawled yet','The next cycle crawls every configured site.'));
}

export default function render({s,h,sites,vp,token,keptAt}){
  return sitesPanel(sites,h,{vaultOpen:!!vp,token,s,keptAt});
}
