// Pure functions: no rendering, no storage, no network. ID keys are numeric except route.id.
export const zoneOf = ([x,y]) => 12*Math.min(7,Math.floor(y/10))+Math.min(11,Math.floor(x/10));
export const boundsOf = z => [10*(z%12),10*Math.floor(z/12),10*(z%12+1),10*(Math.floor(z/12)+1)];
export function scope(routes,f={}) {
  return routes.filter(r => ['year','match_id','team_id','period','lane'].every(k=>f[k]==null||r[k]===f[k])
    && (f.start==null||r.start_s>=f.start) && (f.stop==null||r.start_s<f.stop)
    && (f.player==null||r.players.includes(f.player)));
}
export function linked(r,pair,mode='co') {
  if (!pair) return true;
  const [a,b]=[...pair].sort((x,y)=>x-y);
  if (a===b||!['co','direct'].includes(mode)) throw Error('invalid pair or mode');
  return mode==='co' ? r.players.includes(a)&&r.players.includes(b) : r.direct.some(([x,y])=>x===a&&y===b);
}
export function network(base,mode='co') {
  const nodes=new Map(), edges=new Map();
  if (new Set(base.map(r=>r.team_id)).size>1) throw Error('scope the network to a team');
  for(const r of base) {
    for(const id of r.players) nodes.set(id,(nodes.get(id)||0)+1);
    const direct=new Map(r.direct.map(([a,b,n])=>[a+'-'+b,n]));
    for(let i=0;i<r.players.length;i++) for(const b of r.players.slice(i+1)){
      const a=r.players[i], key=a+'-'+b, n=direct.get(key)||0;
      if(mode==='direct'&&!n)continue;
      const e=edges.get(key)||{a,b,n:0,shots:0,goals:0,passes:0};
      e.n++; e.shots+=Number(r.shots>0); e.goals+=Number(r.goals>0); e.passes+=n;edges.set(key,e);
    }
  }
  return {nodes:Array.from(nodes,([id,n])=>({id,n})),edges:Array.from(edges.values(),e=>({...e,rate:e.shots/e.n}))};
}
export function breakdown(rs){
  const n=rs.length, counts=['left','center','right'].map(k=>rs.filter(r=>r.lane===k).length);
  return {n,counts,mixed:rs.filter(r=>r.mixed).length,shares:counts.map(c=>n?c/n:null)};
}
// Call with the unfiltered route index. Relax only the dimension under comparison.
export function compare(routes,f,axis,pair=null,mode='co'){
  const q={...f};
  if(axis==='year'){delete q.year;delete q.match_id;}
  else if(axis==='half'){delete q.period;delete q.start;delete q.stop;}
  else if(axis!=='pair'||!pair)throw Error('invalid comparison');
  let base=scope(routes,q);
  if(axis!=='pair'&&pair)base=base.filter(r=>linked(r,pair,mode));
  const groups=axis==='year'?[2018,2022]:axis==='half'?[1,2]:[false,true];
  const [a,b]=groups.map(k=>breakdown(base.filter(r=>(axis==='year'?r.year:axis==='half'?r.period:linked(r,pair,mode))===k)));
  return {groups,a,b,deltaPP:a.shares.map((v,j)=>a.n&&b.n?100*(b.shares[j]-v):null)};
}
// through = last fully revealed event index. Do not give the view future events or predicted labels.
export function frame(events,forecasts,through=-1,model='logistic',zoneModel='cells'){
  if(!['logistic','mlp','gru','lstm','transformer'].includes(model)||!['cells','transformer'].includes(zoneModel))throw Error('invalid model');
  if(!Number.isInteger(through))throw Error('invalid through');
  const getZone=p=>zoneModel==='cells'?p:p.transformer;
  const visible=events.filter(e=>e.i<=through), known=forecasts.filter(p=>p.i<=through);
  const ended=visible.length===events.length;
  const curve=known.filter(p=>p.shot!==null).map(p=>({i:p.i,k:p.k,p:p.shot[model]}));
  let jump=null,rise=null;
  for(let j=1;j<curve.length;j++){
    const v={i:curve[j].i,k:curve[j].k,delta:curve[j].p-curve[j-1].p};
    if(!jump||Math.abs(v.delta)>Math.abs(jump.delta))jump=v;
    if(v.delta>0&&(!rise||v.delta>rise.delta))rise=v;
  }
  const passes=visible.filter(e=>e.type==='Pass'), last=passes[passes.length-1];
  const prev=passes[passes.length-2], current=known[known.length-1];
  const prevP=prev&&prev.success?getZone(known.find(p=>p.i===prev.i)):null;
  const truth=prevP?{from:prev.i,to:last.i,xy:last.end,zone:zoneOf(last.end),success:last.success,top3:prevP.top3,hit:prevP.top3.includes(zoneOf(last.end)),p:prevP.zone[zoneOf(last.end)],forecast:prevP.zone}:null;
  const heat=!ended&&last&&last.success?{from:current.i,top3:getZone(current).top3,zone:getZone(current).zone}:null;
  const shots=visible.filter(e=>e.type==='Shot');
  return {visible,curve,jump,rise,heat,truth,ended,shotClosed:!!shots.length||ended,
          result:ended?{shots:shots.length,goals:shots.filter(e=>e.goal).length}:null};
}

// Index must advance across a continuous prefix of completed actions, even if durations overlap.
export function throughAt(events, seconds) {
  if(!Number.isFinite(seconds))throw Error('invalid seconds');
  let i=-1;
  for(const e of events){if(e.t+e.dt>seconds+1e-8)break;i=e.i}
  return i;
}
// A and D use the base filter. B is the intersection with the selected edge.
export function dashboard(routes,f,pair=null,mode='co',axis='half') {
  if(!f||!Number.isInteger(f.team_id))throw Error('select one team');
  if(!['co','direct'].includes(mode))throw Error('invalid mode');
  const base=scope(routes,f);
  return {graph:network(base,mode),list:base.filter(r=>linked(r,pair,mode)),
          comparison:compare(routes,f,axis,pair,mode)};
}
export function bindRoute(route,actions,probs){
  if(![actions,probs].every(d=>d.version===3&&d.match_id===route.match_id&&d.by_id[route.id]))throw Error('route or version mismatch');
  const events=actions.by_id[route.id],forecasts=probs.by_id[route.id];
  const ok=events.filter(e=>e.type==='Pass'&&e.success);
  if(ok.length!==forecasts.length||!ok.every((e,i)=>e.i===forecasts[i].i&&forecasts[i].k===i+1))throw Error('forecast alignment mismatch');
  return {events,forecasts};
}
