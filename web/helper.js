// THE BOOK game helper: plain-language numbers + data-based lean. Book Bucks only (play money), not advice.
// Same logic as the helper on the artifact pages; o.px (the line sheet) supplies the offered prices here.
export const HELP=(()=>{
const PXK={hml:'ml_home',aml:'ml_away',hso:'spread_home',aso:'spread_away',oo:'total_over',uo:'total_under'};
const offerOf=(g,o)=>(k,def)=>{const bo=o.bo||(x=>x);if(o.px){const p=o.px[PXK[k]];if(p&&p.odds)return p.odds}return bo(g[k]||def)};
const SP={ // margin SD, total SD, home edge (pts), record prior games, point-diff prior games, unit
  nfl:{sd:13.5,tsd:13.5,hfa:1.5,rp:2,dp:4,u:'points'},ncaaf:{sd:16,tsd:16.5,hfa:2.5,rp:2,dp:4,u:'points'},
  nba:{sd:12.5,tsd:18,hfa:2.0,rp:5,dp:10,u:'points'},ncaab:{sd:11,tsd:15,hfa:3.0,rp:3,dp:6,u:'points'},
  mlb:{sd:4.2,tsd:4.4,hfa:0.15,rp:10,dp:30,u:'runs'}};
const W={mkt:.60,pred:.25,stat:.10,rec:.05};
const Phi=x=>{const t=1/(1+.2316419*Math.abs(x)),y=.3989423*Math.exp(-x*x/2)*t*(.3193815+t*(-.3565638+t*(1.781478+t*(-1.821256+t*1.330274))));return x>0?1-y:y};
function iPhi(p){p=Math.min(.9999,Math.max(.0001,p));const a=[-39.6968302866538,220.946098424521,-275.928510446969,138.357751867269,-30.6647980661472,2.50662827745924],b=[-54.4760987982241,161.585836858041,-155.698979859887,66.8013118877197,-13.2806815528857],c=[-.00778489400243029,-.322396458041136,-2.40075827716184,-2.54973253934373,4.37466414146497,2.93816398269878],d=[.00778469570904146,.32246712907004,2.445134137143,3.75440866190742],pl=.02425;let q,r;
  if(p<pl){q=Math.sqrt(-2*Math.log(p));return(((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5])/((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1)}
  if(p>1-pl){q=Math.sqrt(-2*Math.log(1-p));return-(((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5])/((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1)}
  q=p-.5;r=q*q;return(((((a[0]*r+a[1])*r+a[2])*r+a[3])*r+a[4])*r+a[5])*q/(((((b[0]*r+b[1])*r+b[2])*r+b[3])*r+b[4])*r+1)}
const am=o=>{const v=parseFloat(String(o??'').replace('−','-'));return v&&Math.abs(v)>=100?v:null};
const ip=o=>{const v=am(o);return v==null?null:v<0?-v/(-v+100):100/(v+100)}; // implied probability = break-even
const pct=p=>(p*100).toFixed(1)+'%';
const n1=v=>(Math.round(v*10)/10).toFixed(1);
const sl=v=>v>0?'+'+v:v===0?'PK':String(v);
const rec=s=>{const m=String(s||'').match(/(\d+)-(\d+)(?:-(\d+))?/);return m?{w:+m[1],l:+m[2],t:+(m[3]||0)}:null};
const stat=(ts,re)=>{for(const[l,v]of ts||[])if(re.test(l)){const x=parseFloat(String(v).replace(/,/g,''));if(isFinite(x))return x}return null};
function l5m(a){let s=0,n=0;for(const x of a||[]){const m=String(x).match(/^([WLT])\s+(\d+)-(\d+)/);if(!m)continue;const d=Math.abs(+m[2]-+m[3]);s+=m[1]==='W'?d:m[1]==='L'?-d:0;n++}return n?{avg:s/n,n,w:(a||[]).filter(x=>/^W/.test(x)).length}:null}
function cover(m,line,sd){ // chance home side "m + line > 0" wins, push-aware for whole numbers
  const x=m+line;if(Number.isInteger(line)&&sd>1){const w=Phi((x-.5)/sd),l=1-Phi((x+.5)/sd);return{w,l,p:Math.max(0,1-w-l)}}
  const w=Phi(x/sd);return{w,l:1-w,p:0}}
const strength=e=>e>=.05?'Strong lean':e>=.03?'Lean':e>=.015?'Slight lean':'Toss-up';
function analyze(g,d,o){
  o=o||{};const offer=offerOf(g,o),S=SP[g.lg]||SP.nfl,A=g.away,H=g.home,neu=!!g.neu,hfa=neu?0:S.hfa;
  const sig=[];const add=(k,m,txt)=>{if(m!=null&&isFinite(m))sig.push({k,m,w:W[k],txt})};
  const sp=g.spread!=null&&g.spread!==''?+g.spread:null,ou=g.ou!=null&&g.ou!==''?+g.ou:null;
  // market
  let mk=null;const ph=ip(g.hml),pa=ip(g.aml);
  if(ph&&pa){mk={h:ph/(ph+pa),a:pa/(ph+pa),hold:ph+pa-1}}
  if(sp!=null){add('mkt',-sp,`The market (DraftKings) has ${sp<0?H:A} favored by ${Math.abs(sp)} ${S.u}${mk?`, and its moneylines give ${H} a ${pct(mk.h)} fair chance to win`:''}.`)}
  else if(mk)add('mkt',S.sd*iPhi(mk.h),`The market (DraftKings) moneylines give ${H} a ${pct(mk.h)} fair chance to win.`);
  // ESPN predictor
  const pr=d&&d.pred,prh=pr?parseFloat(pr.home):NaN,pra=pr?parseFloat(pr.away):NaN;
  if(isFinite(prh)&&isFinite(pra)&&prh+pra>0){const p=prh/(prh+pra);add('pred',S.sd*iPhi(p),`ESPN's matchup predictor (its own team-strength model) gives ${H} ${pct(p)} and ${A} ${pct(1-p)}.`)}
  // records (log5)
  const rs=g.rec||(d&&d.rec)||{},ra=rec(rs.away),rh=rec(rs.home);
  if(ra&&rh&&ra.w+ra.l>0&&rh.w+rh.l>0){const sh=r=>(r.w+r.t/2+S.rp)/(r.w+r.l+r.t+2*S.rp),x=sh(rh),y=sh(ra),p=x*(1-y)/(x*(1-y)+y*(1-x));
    add('rec',S.sd*iPhi(p)+hfa,`Season records: ${H} ${rs.home}, ${A} ${rs.away}. Comparing those records head to head (the log5 method${neu?', neutral site':', plus home edge'}) points to ${S.sd*iPhi(p)+hfa>=0?H:A}.`)}
  // scoring margin
  const ts=d&&d.ts||{},PF=/^(Points Per Game|Runs Per Game|Runs)$/i,PA=/^(Points Allowed Per Game|Points Against|Runs Allowed)$/i;
  const pfh=stat(ts.home,PF),pah=stat(ts.home,PA),pfa=stat(ts.away,PF),paa=stat(ts.away,PA);
  let stTot=null;
  if([pfh,pah,pfa,paa].every(v=>v!=null)){const gp=r=>r?r.w+r.l+r.t:0,n=Math.min(gp(rh)||8,gp(ra)||8),k=n/(n+S.dp),raw=(pfh-pah)-(pfa-paa);
    add('stat',raw*k+hfa,`Scoring: ${H} scores ${n1(pfh)} and allows ${n1(pah)} a game; ${A} scores ${n1(pfa)} and allows ${n1(paa)}. After shrinking for a ${n}-game sample, that's about ${n1(Math.abs(raw*k+hfa))} ${S.u} toward ${raw*k+hfa>=0?H:A}.`);
    stTot=((pfh+paa)+(pfa+pah))/2}
  // recent form
  const fh=l5m(d&&d.l5&&d.l5.home),fa=l5m(d&&d.l5&&d.l5.away);
  const formTxt=fh&&fa?(`Last ${Math.min(fh.n,fa.n)} games: ${H} went ${fh.w}-${fh.n-fh.w} (avg margin ${fh.avg>=0?'+':''}${n1(fh.avg)}), ${A} went ${fa.w}-${fa.n-fa.w} (${fa.avg>=0?'+':''}${n1(fa.avg)}). Shown for context only; five games is too few to count.`):'';
  if(!sig.length)return null;
  const tw=sig.reduce((s,x)=>s+x.w,0),m=sig.reduce((s,x)=>s+x.m*x.w,0)/tw;
  for(const x of sig)x.share=x.w/tw;
  const out={lg:g.lg,S,m,mk,sig,picks:[],notes:[]};
  // moneyline
  if(am(g.hml)&&am(g.aml)){const ph2=Phi(m/S.sd);const c=[['home',H+' to win',ph2,offer('hml')],['away',A+' to win',1-ph2,offer('aml')]].map(([s,lab,p,odds])=>({t:'ml',s,lab,p,odds,be:ip(odds),e:p-ip(odds)}));out.picks.push(c.sort((x,y)=>y.e-x.e)[0]);out.ml=c}
  // spread
  if(sp!=null){const ch=cover(m,sp,S.sd),hw=ch.w/(ch.w+ch.l),c=[['home',H+' '+sl(sp),hw,offer('hso','-110')],['away',A+' '+sl(-sp),1-hw,offer('aso','-110')]].map(([s,lab,p,odds])=>({t:'spread',s,lab,p,odds,be:ip(odds),e:p-ip(odds),push:ch.p}));out.picks.push(c.sort((x,y)=>y.e-x.e)[0]);out.sp=c}
  // total
  if(ou!=null){let mt=ou,tn='';if(stTot!=null){mt=.75*ou+.25*stTot;tn=`Season scoring averages project about ${n1(stTot)} combined ${S.u}; blended 75/25 with the posted total that's ${n1(mt)}.`}
    else tn='No season scoring data yet, so the total uses the posted number only (no lean).';
    const ch=cover(mt-ou,0,S.tsd),pw=ch.w/(ch.w+ch.l)||.5;
    const c=[['over','Over '+ou,pw,offer('oo','-110')],['under','Under '+ou,1-pw,offer('uo','-110')]].map(([s,lab,p,odds])=>({t:'total',s,lab,p,odds,be:ip(odds),e:p-ip(odds)}));const best=c.sort((x,y)=>y.e-x.e)[0];best.note=tn;out.picks.push(best);out.tot=c;out.mt=mt}
  for(const p of out.picks)p.str=strength(p.e);
  // context notes (shown, not scored)
  if(g.osp!=null&&isFinite(+g.osp)&&sp!=null&&+g.osp!==sp){const mv=sp-+g.osp,tw=mv<0?'home':'away';out.notes.push(`Line move: first posted at ${H} ${sl(+g.osp)}, now ${sl(sp)}. The market moved ${Math.abs(mv)} ${S.u} toward ${mv<0?H:A}. Moves like this usually come from injury news or sharp bettors.`);
    if(Math.abs(mv)>=1.5)for(const p of out.picks)if(p.t!=='total'&&p.s!==tw&&p.str!=='Toss-up'){const L=['Toss-up','Slight lean','Lean','Strong lean'];p.str=L[L.indexOf(p.str)-1];p.down=1}
    if(out.picks.some(p=>p.down))out.notes.push(`Because the line moved against the ${mv<0?A:H} side, its lean was marked down one level. Stats can miss news the market already knows.`)}
  if(g.oou!=null&&ou!=null&&+g.oou!==ou)out.notes.push(`Total move: opened ${g.oou}, now ${ou}.`);
  const inj=d&&d.inj||{},outs=sd=>(inj[sd]||[]).filter(i=>/out|doubt/i.test(i[2]||'')).map(i=>i[0]+' ('+i[1]+')');
  const io=[['away',A],['home',H]].map(([sd,t])=>outs(sd).length?t+': '+outs(sd).join(', '):'').filter(Boolean);
  if(formTxt)out.notes.unshift(formTxt);
  if(io.length)out.notes.push('Listed out or doubtful: '+io.join('; ')+'. The market price already reflects known injuries.');
  const L4=['Toss-up','Slight lean','Lean','Strong lean'];out.top=[...out.picks].sort((x,y)=>L4.indexOf(y.str)-L4.indexOf(x.str)||y.e-x.e)[0]||null;
  if(neu)out.notes.push('Neutral site, so no home edge is applied.');
  if(!d)out.notes.push('Full stats (ESPN predictor, scoring, recent form) load within a day of the game, so for now this lean relies mostly on the market.');
  return out;
}
const SN={ml:'Moneyline',spread:'Spread',total:'Total'},LGN={nfl:'NFL',ncaaf:'college football',nba:'NBA',ncaab:'college basketball',mlb:'MLB'};
function chip(a){if(!a||!a.top)return'';if(!a.sig.some(x=>x.k==='pred'||x.k==='stat'))return'Helper: what these numbers mean';const t=a.top;return t.str==='Toss-up'?'Helper: toss-up':'Helper: '+t.lab+' · '+t.str.toLowerCase()}
function explain(g,o){
  o=o||{};const offer=offerOf(g,o),A=g.away,H=g.home,S=SP[g.lg]||SP.nfl,sp=g.spread!=null&&g.spread!==''?+g.spread:null,ou=g.ou!=null&&g.ou!==''?+g.ou:null,rows=[];
  const pay=(odds)=>{const v=am(odds);if(v==null)return'';return v<0?`risk ${-v} to win 100 (100 wins ${(10000/-v).toFixed(2)})`:`100 wins ${v}`};
  if(sp!=null){const fav=sp<0?H:A,dog=sp<0?A:H,n=Math.abs(sp),need=Number.isInteger(n)?n+1:Math.ceil(n);
    rows.push(['Spread',sp===0?`Pick'em: no head start. Whoever wins the game wins the bet.`:`${fav} ${sl(-n)} means ${fav} must win by ${need} or more. ${dog} ${sl(n)} wins if ${dog} wins outright or loses by ${need-1} or fewer.${Number.isInteger(n)?` If ${fav} wins by exactly ${n} it's a push and stakes come back.`:''} Prices here: ${A} ${sl(-sp)} at ${offer('aso','-110')}, ${H} ${sl(sp)} at ${offer('hso','-110')}.`])}
  if(ou!=null)rows.push(['Total',`Over ${ou} wins if both teams combine for ${Number.isInteger(ou)?ou+1:Math.ceil(ou)} or more ${S.u}; Under wins at ${Number.isInteger(ou)?ou-1:Math.floor(ou)} or fewer.${Number.isInteger(ou)?` Exactly ${ou} is a push.`:''} Prices here: Over ${offer('oo','-110')}, Under ${offer('uo','-110')}.`]);
  if(am(g.hml)&&am(g.aml)){const ah=offer('aml'),hh=offer('hml');rows.push(['Moneyline',`Just pick the winner. ${A} ${ah}: ${pay(ah)}. ${H} ${hh}: ${pay(hh)}. Minus means favorite, plus means underdog.`]);
    const pa=ip(g.aml),ph=ip(g.hml);rows.push(['Implied chance',`Odds are a probability in disguise. DraftKings' ${g.aml} means ${A} needs to win ${pct(pa)} of the time to break even; ${g.hml} means ${pct(ph)} for ${H}. Those add to ${pct(pa+ph)}: the extra ${pct(pa+ph-1)} is the book's built-in cut (the "vig"). Remove it and the fair chances are ${A} ${pct(pa/(pa+ph))}, ${H} ${pct(ph/(pa+ph))}.`])}
  rows.push(['Break-even','At the usual -110 you risk 110 to win 100, so you have to win 52.4% of those bets just to break even. Every lean below is measured against the break-even of the exact price offered here.']);
  return rows;
}
const E=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function html(g,d,o){
  const a=analyze(g,d,o),x=explain(g,o);
  let h=`<div class="hlp"><h2 style="margin:0">${E(g.away)} at ${E(g.home)}</h2><p class="muted" style="margin:2px 0 0">Game helper · what the numbers mean and what the data leans toward</p>`;
  h+=`<h3>The numbers, in plain English</h3><table class="tight"><tbody>${x.map(([k,v])=>`<tr><th style="width:8.5em">${E(k)}</th><td>${E(v)}</td></tr>`).join('')}</tbody></table>`;
  if(!a){h+=`<h3>Data lean</h3><p class="muted">Not enough data on this game yet. Check back closer to start.</p>`}
  else{
    if(!a.picks.length)h+=`<h3>Data lean</h3><p>No betting lines are posted yet. The data so far points to <strong>${E(a.m>=0?g.home:g.away)} by about ${n1(Math.abs(a.m))} ${a.S.u}</strong>. Leans appear once lines are up.</p>`;else
    h+=`<h3>Data lean</h3><div class="hgrid">${a.picks.map(p=>`<div class="hcard ${p.str==='Toss-up'?'tu':''}"><span>${SN[p.t]}</span><b>${p.str==='Toss-up'?'Toss-up':E(p.lab)}</b><em>${E(p.str==='Toss-up'?'No meaningful edge either way':p.str)}</em><small>${E(p.lab)}: our estimate ${pct(p.p)}${p.push>0.005?` (push ${pct(p.push)})`:''} · needs ${pct(p.be)} at ${E(p.odds)}</small></div>`).join('')}</div>`;
    const tp=a.picks.find(p=>p.t==='total');if(tp&&tp.note)h+=`<p class="note" style="margin:6px 0 0">${E(tp.note)}</p>`;
    h+=`<h3>Why</h3><ul class="hwhy">${a.sig.map(s=>`<li>${E(s.txt)} <span class="muted">(weight ${Math.round(s.share*100)}%)</span></li>`).join('')}</ul>`;
    h+=`<p style="margin:6px 0 0">Putting those together: <strong>${E(a.m>=0?g.home:g.away)} by about ${n1(Math.abs(a.m))} ${a.S.u}</strong>${a.mt!=null?`, about <strong>${n1(a.mt)}</strong> total`:''}.</p>`;
    if(a.notes.length)h+=`<h3>Worth knowing</h3><ul class="hwhy">${a.notes.map(n=>`<li>${E(n)}</li>`).join('')}</ul>`;
    h+=`<details class="hmath"><summary>How the math works</summary><p>Each source is turned into an expected margin for ${E(g.home)}, then blended by weight. The market gets the most weight because betting lines are the best single predictor there is. Margins become chances with a bell curve (typical miss ±${a.S.sd} ${a.S.u} for ${E(LGN[a.lg]||'these')} games). A pick is only a lean when our chance beats the break-even chance of the price offered here: an edge under 1.5 percentage points is a toss-up, 1.5 to 3 is slight, 3 to 5 is a lean, 5 or more is strong. Even strong leans lose often. Sportsbooks win long-term because their lines are very accurate.</p></details>`}
  h+=`<p class="note hdis">For entertainment only. These leans are automated estimates from public data, not advice or a guarantee, and they will often be wrong. Book Bucks only. Play responsibly.</p></div>`;
  return h;
}
return{analyze,explain,html,chip,ip,Phi,iPhi,cover};
})();
