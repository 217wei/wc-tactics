import {scope, linked, dashboard, bindRoute, frame, throughAt, boundsOf, zoneOf} from './api/selectors.mjs';

// ---------- constants
const LANES = ['left','center','right'];
const LANE_ZH = {left:'左路', center:'中路', right:'右路'};
const LANE_COLOR = {left:'#3d6fb4', center:'#b4bfcc', right:'#2a9d8f'};
const MODEL_ZH = {logistic:'邏輯迴歸', mlp:'MLP', gru:'GRU', lstm:'LSTM', transformer:'Transformer'};
const PERIOD_ZH = {1:'上半場', 2:'下半場', 3:'延長上半場', 4:'延長下半場'};
const PERIOD_BASE = {1:0, 2:45, 3:90, 4:105};
const TIME_SLOTS = [['', '全部'], ['0-900', '每節 0–15 分'], ['900-1800', '每節 15–30 分'], ['1800-2700', '每節 30–45 分'], ['2700-99999', '每節 45 分後']];
const CASES = {fr:'3869685:2:165:771', ar:'3869685:1:52:779'};
const EDGE_LIMIT = 40;

const tip = document.getElementById('tip');
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function showTip(ev, html){ tip.innerHTML = html; tip.style.display = 'block';
  tip.style.left = Math.min(ev.clientX + 14, innerWidth - 310) + 'px'; tip.style.top = (ev.clientY + 14) + 'px'; }
const hideTip = () => { tip.style.display = 'none'; };
const pct = (v, d=1) => v == null ? '—' : (v*100).toFixed(d) + '%';
const mmss = s => `${Math.floor(s/60)}:${String(Math.floor(s%60)).padStart(2,'0')}`;

// ---------- data
const [M, ROUTES] = await Promise.all([d3.json('api/matches.json'), d3.json('api/routes.json')]);
const MATCH = new Map(M.matches.map(m => [m.match_id, m]));
const PLAYER = M.players;
const ROUTE = new Map(ROUTES.map(r => [r.id, r]));
const fullName = id => PLAYER[id] || `#${id}`;
// 顯示用短名：StatsBomb 多為全名（西語系含父姓、母姓），常見球員另外指定
const NAME_FIX = {3009:'Mbappé', 5503:'Messi', 2995:'Di María', 6704:'T. Hernández', 5484:'L. Hernández', 7345:'Guendouzi',
  29201:'Molina', 27886:'Mac Allister', 22097:'Kolo Muani', 7797:'De Paul', 5743:'Dybala', 10481:'Tchouaméni'};
function shortName(id){
  if (NAME_FIX[id]) return NAME_FIX[id];
  const t = fullName(id).split(' ').filter(Boolean);
  if (t.length < 2) return t[0] || '';
  const last = t.length === 2 ? t[1] : t.length === 3 ? t[2] : t[2];
  return `${t[0][0]}. ${last}`;
}
const teamName = (m, id) => m.home.id === id ? m.home.name_zh : m.away.name_zh;
const matchLabel = m => `${m.year} ${stageZh(m.stage)}｜${m.home.name_zh} vs ${m.away.name_zh}`;
function stageZh(s){ return ({'Group Stage':'小組賽','Round of 16':'16 強','Quarter-finals':'8 強','Semi-finals':'4 強','3rd Place Final':'季軍賽','Final':'決賽'})[s] || s; }
const routeMinute = r => PERIOD_BASE[r.period] + Math.floor(r.start_s/60);

const fileCache = new Map();
// 回放資料：每 2 場比賽打包成一個檔（api/replay/bXX.json），減少檔案數，方便上傳到 GitHub
const bundleIndex = d3.json('api/replay/index.json');
const bundleCache = new Map();
function loadMatchFiles(id){
  if (!fileCache.has(id)) fileCache.set(id, bundleIndex.then(ix => {
    const f = ix[String(id)]; if (!f) throw new Error('no replay data');
    if (!bundleCache.has(f)) bundleCache.set(f, d3.json(`api/replay/${f}`));
    return bundleCache.get(f);
  }).then(b => [b[String(id)].events, b[String(id)].predictions]));
  return fileCache.get(id);
}

// ---------- state
const st = {
  f: {year: 2022, team_id: 771},   // 預設：2022 法國
  pair: null, mode: 'co', axis: 'half', blind: false,
  route: null, events: null, forecasts: null,
  s: 0, T: 0, playing: false, model: M.defaults.shot || 'logistic', zone: 'cells', heatMode: 'pred',
};

// ---------- filters
function teamsIn(year, matchId){
  const ms = M.matches.filter(m => (!year || m.year === year) && (!matchId || m.match_id === matchId));
  const t = new Map(); ms.forEach(m => [m.home, m.away].forEach(x => t.set(x.id, x.name_zh)));
  return [...t].sort((a,b) => a[1].localeCompare(b[1], 'zh-Hant'));
}
function fillSelect(el, opts, value){
  el.innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  el.value = value == null ? '' : String(value);
  if (el.value !== (value == null ? '' : String(value))) el.value = opts.length ? String(opts[0][0]) : '';
}
function renderFilters(){
  const f = st.f;
  fillSelect($('fYear'), [['', '全部'], ['2018','2018'], ['2022','2022']], f.year);
  const ms = M.matches.filter(m => (!f.year || m.year === f.year) && (!f.team_id || m.home.id === f.team_id || m.away.id === f.team_id));
  fillSelect($('fMatch'), [['', '全部比賽'], ...ms.map(m => [m.match_id, matchLabel(m)])], f.match_id);
  const teams = teamsIn(f.year, f.match_id);
  if (!teams.some(t => t[0] === f.team_id)) f.team_id = teams[0][0];
  fillSelect($('fTeam'), teams, f.team_id);
  const base = scope(ROUTES, {year: f.year, match_id: f.match_id, team_id: f.team_id});
  const cnt = new Map(); base.forEach(r => r.players.forEach(p => cnt.set(p, (cnt.get(p)||0) + 1)));
  const ps = [...cnt].sort((a,b) => b[1]-a[1]).map(([id, n]) => [id, `${fullName(id)}（${n}）`]);
  fillSelect($('fPlayer'), [['', '全部球員'], ...ps], f.player);
  fillSelect($('fPeriod'), [['', '全部'], ...Object.entries(PERIOD_ZH)], f.period);
  fillSelect($('fTime'), TIME_SLOTS, f.start == null ? '' : `${f.start}-${f.stop}`);
  fillSelect($('fLane'), [['', '全部'], ...LANES.map(l => [l, LANE_ZH[l]])], f.lane);
}
function onFilter(key, raw){
  const f = st.f, v = raw === '' ? undefined : raw;
  if (key === 'time'){ if (!v){ delete f.start; delete f.stop; } else { const [a,b] = v.split('-').map(Number); f.start = a; f.stop = b; } }
  else if (key === 'lane') v ? f.lane = v : delete f.lane;
  else { const n = v == null ? undefined : Number(v); n == null ? delete f[key] : f[key] = n; }
  if (key === 'year'){ delete f.match_id; delete f.player; st.pair = null; }
  if (key === 'match_id' || key === 'team_id'){ delete f.player; if (key === 'team_id') st.pair = null; }
  renderFilters(); renderDash();
}
[['fYear','year'],['fMatch','match_id'],['fTeam','team_id'],['fPlayer','player'],['fPeriod','period'],['fTime','time'],['fLane','lane']]
  .forEach(([id, key]) => $(id).addEventListener('change', e => onFilter(key, e.target.value)));
$('fClear').onclick = () => {
  st.f = {team_id: st.f.team_id}; st.pair = null;
  renderFilters(); renderDash(); resetPlayback();
};
function segment(id, key, cb){
  d3.selectAll(`#${id} button`).on('click', function(){
    d3.selectAll(`#${id} button`).classed('on', false); d3.select(this).classed('on', true);
    st[key] = this.dataset.v; cb();
  });
}
segment('pairMode', 'mode', () => renderDash());
segment('axisSeg', 'axis', () => renderDash());
function setAxis(v){ st.axis = v; d3.selectAll('#axisSeg button').classed('on', function(){ return this.dataset.v === v; }); }

// ---------- dashboard (A, B, D)
function renderDash(){
  if (st.axis === 'pair' && !st.pair) { st.axis = 'half'; d3.selectAll('#axisSeg button').classed('on', function(){ return this.dataset.v === 'half'; }); }
  d3.select('#axisSeg button[data-v="pair"]').property('disabled', !st.pair).attr('title', st.pair ? '' : '先在 A 選一條連線');
  const D = dashboard(ROUTES, st.f, st.pair, st.mode, st.axis);
  drawA(D.graph); drawB(D.list); drawD(D.comparison);
}

// A: network — 圓形排列：先用力導向找出誰常和誰合作，再依角度排到圓周上，線以弧線往圓心彎
let layoutKey = null, layoutOrder = [];
function drawA(g){
  const box = d3.select('#viewA'); box.selectAll('*').remove();
  if (!g.nodes.length){ box.append('div').attr('class','empty').text('這個篩選條件下沒有回合'); $('pairInfo').textContent=''; return; }
  const W = 440, H = 420, cx = W/2, cy = H/2 + 4, R = 138;
  const all = g.edges.slice().sort((a,b) => b.n - a.n);
  const pk = st.pair ? st.pair.join('-') : null;
  const shown = all.slice(0, EDGE_LIMIT);
  if (pk && !shown.some(e => `${e.a}-${e.b}` === pk)) { const e = all.find(e => `${e.a}-${e.b}` === pk); if (e) shown.push(e); }
  const key = `${st.f.team_id}|${st.f.year}|${st.f.match_id}|${st.f.player}|${st.f.period}|${st.f.lane}|${st.f.start}|${st.mode}`;
  if (key !== layoutKey){
    const nodes = g.nodes.map(d => ({...d}));
    const maxN = d3.max(shown, e => e.n) || 1;
    const sim = d3.forceSimulation(nodes)
      .force('link', d3.forceLink(shown.map(e => ({source: e.a, target: e.b, n: e.n}))).id(d => d.id).strength(l => 0.1 + 0.8*l.n/maxN))
      .force('charge', d3.forceManyBody().strength(-120)).force('center', d3.forceCenter(0, 0)).stop();
    for (let i = 0; i < 250; i++) sim.tick();
    layoutOrder = nodes.sort((a,b) => Math.atan2(a.y, a.x) - Math.atan2(b.y, b.x)).map(d => d.id);
    layoutKey = key;
  }
  const order = layoutOrder.filter(id => g.nodes.some(n => n.id === id)).concat(g.nodes.map(n => n.id).filter(id => !layoutOrder.includes(id)));
  const ang = new Map(order.map((id, i) => [id, -Math.PI/2 + 2*Math.PI*i/order.length]));
  const P = id => { const a = ang.get(id); return [cx + R*Math.cos(a), cy + R*Math.sin(a)]; };
  const nN = new Map(g.nodes.map(d => [d.id, d.n]));
  const rS = d3.scaleSqrt([0, d3.max(g.nodes, d => d.n)], [2, 6.5]);
  const wS = d3.scaleLinear([d3.min(shown, e => e.n) || 0, d3.max(shown, e => e.n) || 1], [0.6, 4.5]);
  const cS = d3.scaleLinear([0, Math.max(0.25, d3.max(shown, e => e.rate) || 0.25)], ['#c3ccd8', '#e0662a']).clamp(true);
  const curve = e => { const [x1,y1] = P(e.a), [x2,y2] = P(e.b), mx = (x1+x2)/2, my = (y1+y2)/2;
    return `M${x1},${y1} Q${cx + (mx-cx)*0.25},${cy + (my-cy)*0.25} ${x2},${y2}`; };
  const svg = box.append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('width', '100%');
  const eg = svg.append('g').attr('fill','none');
  const lines = eg.selectAll('path').data(shown.slice().sort((a,b) => a.n - b.n)).join('path')
    .attr('d', curve).attr('stroke', e => `${e.a}-${e.b}` === pk ? '#16324a' : cS(e.rate))
    .attr('stroke-width', e => wS(e.n)).attr('stroke-linecap','round')
    .attr('opacity', e => !pk ? 0.75 : `${e.a}-${e.b}` === pk ? 1 : 0.12);
  svg.append('g').attr('fill','none').selectAll('path').data(shown).join('path').attr('d', curve)
    .attr('stroke', 'transparent').attr('stroke-width', 10).style('cursor','pointer')
    .on('mousemove', (ev, e) => { showTip(ev, `<b>${esc(fullName(e.a))} × ${esc(fullName(e.b))}</b><br>${st.mode==='co'?'共同參與':'直接互傳'} ${e.n} 回合<br>其中有射門 ${pct(e.rate)}`);
        if (!pk) lines.attr('opacity', x => x === e ? 1 : 0.15); })
    .on('mouseleave', () => { hideTip(); if (!pk) lines.attr('opacity', 0.75); })
    .on('click', (ev, e) => { const k = `${e.a}-${e.b}`; st.pair = pk === k ? null : [e.a, e.b];
      setAxis(st.pair ? 'pair' : 'half'); renderDash(); });
  const node = svg.append('g').selectAll('g').data(order).join('g').attr('transform', id => `translate(${P(id)})`);
  node.append('circle').attr('r', id => rS(nN.get(id))).attr('fill', id => st.pair && st.pair.includes(id) ? '#e0662a' : '#16324a')
    .attr('stroke','#fff').attr('stroke-width',1.5).style('cursor','pointer')
    .on('mousemove', (ev, id) => { showTip(ev, `<b>${esc(fullName(id))}</b><br>參與 ${nN.get(id)} 回合<br><span style="color:#8b95a3">點選可篩選這位球員</span>`);
        if (!pk) lines.attr('opacity', e => e.a === id || e.b === id ? 0.95 : 0.08); })
    .on('mouseleave', () => { hideTip(); if (!pk) lines.attr('opacity', 0.75); })
    .on('click', (ev, id) => onFilter('player', st.f.player === id ? '' : String(id)));
  node.append('text').each(function(id){
    const a = ang.get(id), c = Math.cos(a), s = Math.sin(a), off = rS(nN.get(id)) + 5;
    d3.select(this).attr('x', c*off).attr('y', s*off).attr('dy','0.35em').attr('text-anchor', Math.abs(c) < 0.2 ? 'middle' : c > 0 ? 'start' : 'end')
      .attr('dy', Math.abs(c) < 0.2 ? (s > 0 ? '0.9em' : '-0.3em') : '0.35em');
  }).attr('font-size', 10.5).attr('fill', id => st.f.player === id ? '#e0662a' : '#14202e').attr('font-weight', id => st.pair && st.pair.includes(id) ? 700 : 400).text(id => shortName(id));
  // legend for edge colour
  const lg = svg.append('g').attr('transform', `translate(${W-150},${H-16})`);
  const gid = 'egrad'; const gr = svg.append('defs').append('linearGradient').attr('id', gid);
  gr.append('stop').attr('offset', 0).attr('stop-color', cS(0)); gr.append('stop').attr('offset', 1).attr('stop-color', cS(cS.domain()[1]));
  lg.append('text').attr('x', -6).attr('y', 4).attr('text-anchor','end').attr('font-size', 10).attr('fill','#5b6675').text('含射門比例');
  lg.append('rect').attr('width', 70).attr('height', 5).attr('y', 0).attr('rx', 2.5).attr('fill', `url(#${gid})`);
  lg.append('text').attr('x', 74).attr('y', 5).attr('font-size', 10).attr('fill','#5b6675').text(`${Math.round(cS.domain()[1]*100)}%+`);
  box.append('p').attr('class','note').style('margin','0').text(`只畫合作最多的 ${Math.min(EDGE_LIMIT, all.length)} 條線。滑過球員可看他的連線；點球員可篩選。`);
  if (st.pair){
    const base = scope(ROUTES, st.f);
    const co = base.filter(r => linked(r, st.pair, 'co')).length, di = base.filter(r => linked(r, st.pair, 'direct')).length;
    $('pairInfo').innerHTML = `已選：<b>${esc(shortName(st.pair[0]))} × ${esc(shortName(st.pair[1]))}</b>｜共同參與 ${co}、直接互傳 ${di} 回合　<button class="ghost" id="pairClear">取消</button>`;
    $('pairClear').onclick = () => { st.pair = null; setAxis('half'); renderDash(); };
  } else $('pairInfo').textContent = '點一條連線，選取兩位球員的合作';
}

// B: timeline — 每場一列、三條細路線帶；點用中性色，射門與進球用橘色標出
function drawB(list){
  const box = d3.select('#viewB'); box.selectAll('*').remove();
  $('countB').textContent = `${list.length} 回合`;
  if (!list.length){ box.append('div').attr('class','empty').text('沒有符合條件的回合'); return; }
  const byMatch = d3.groups(list, r => r.match_id).sort((a,b) => d3.ascending(MATCH.get(a[0]).date, MATCH.get(b[0]).date));
  const W = 620, ml = 104, mr = 8, laneH = 9, rowH = laneH*3 + 20, mt = 42;
  const H = mt + byMatch.length * rowH;
  const maxT = Math.max(d3.max(list, r => r.timeline_s), 90*60);
  const x = d3.scaleLinear([0, maxT], [ml, W-mr]);
  const svg = box.append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('width','100%');
  const ticks = d3.range(0, maxT + 1, 900);
  svg.append('g').selectAll('line').data(ticks).join('line').attr('x1', x).attr('x2', x).attr('y1', mt-6).attr('y2', H).attr('stroke', '#eef1f4');
  svg.append('g').selectAll('text').data(ticks).join('text').attr('x', x).attr('y', mt-10).attr('text-anchor','middle')
    .attr('font-size', 10).attr('fill','#8b95a3').text(s => `${s/60}′`);
  // legend
  const lg = svg.append('g').attr('transform', `translate(${ml},9)`).attr('font-size',10).attr('fill','#5b6675');
  [['dot','一般'],['hollow','混合路線'],['ring','有射門'],['star','進球']].forEach(([k, t], i) => {
    const g = lg.append('g').attr('transform', `translate(${i*78},0)`);
    if (k === 'star') g.append('path').attr('d', d3.symbol(d3.symbolStar, 34)).attr('fill','#e0662a');
    else g.append('circle').attr('r', k === 'ring' ? 4 : 2.3).attr('fill', k === 'dot' ? '#4d6178' : k === 'hollow' ? '#fff' : 'none')
      .attr('stroke', k === 'ring' ? '#e0662a' : '#4d6178').attr('stroke-width', k === 'ring' ? 1.3 : 1);
    if (k === 'ring') g.append('circle').attr('r', 2.3).attr('fill','#4d6178');
    g.append('text').attr('x', 8).attr('dy','0.35em').text(t);
  });
  byMatch.forEach(([mid, rs], i) => {
    const m = MATCH.get(mid), y0 = mt + i*rowH + 4;
    const g = svg.append('g');
    const opp = m.home.id === st.f.team_id ? m.away : m.home;
    g.append('text').attr('x', 0).attr('y', y0 + laneH*1.5 - 5).attr('font-size', 11).attr('font-weight', 600).attr('fill','#14202e').text(`vs ${opp.name_zh}`);
    g.append('text').attr('x', 0).attr('y', y0 + laneH*1.5 + 8).attr('font-size', 10).attr('fill','#8b95a3').text(`${m.year} ${stageZh(m.stage)}`);
    LANES.forEach((l, j) => {
      g.append('rect').attr('x', ml).attr('y', y0 + j*laneH).attr('width', W-mr-ml).attr('height', laneH).attr('fill', j % 2 ? '#f3f5f8' : '#fafbfc');
      g.append('text').attr('x', ml-5).attr('y', y0 + j*laneH + laneH/2).attr('dy','0.35em').attr('text-anchor','end')
        .attr('font-size', 8.5).attr('fill','#8b95a3').text(LANE_ZH[l][0]);
    });
    m.periods.slice(1).forEach(p => g.append('line').attr('x1', x(p.timeline_offset_seconds)).attr('x2', x(p.timeline_offset_seconds))
      .attr('y1', y0 - 2).attr('y2', y0 + laneH*3 + 2).attr('stroke','#9aa5b4').attr('stroke-width', 0.8));
    const pts = g.selectAll('g.pt').data(rs.slice().sort((a,b) => (a.shots>0) - (b.shots>0))).join('g').attr('class','pt')
      .attr('transform', r => `translate(${x(r.timeline_s)},${y0 + LANES.indexOf(r.lane)*laneH + laneH/2})`).style('cursor','pointer')
      .on('mousemove', (ev, r) => showTip(ev, routeTip(r))).on('mouseleave', hideTip)
      .on('click', (ev, r) => selectRoute(r.id));
    pts.append('circle').attr('r', 7).attr('fill','transparent');
    pts.each(function(r){
      const s = d3.select(this), sel = st.route && st.route.id === r.id;
      if (!st.blind && r.goals > 0) s.append('path').attr('d', d3.symbol(d3.symbolStar, 42)).attr('fill', '#e0662a');
      else {
        if (!st.blind && r.shots > 0) s.append('circle').attr('r', 4).attr('fill','none').attr('stroke','#e0662a').attr('stroke-width', 1.3);
        s.append('circle').attr('r', 2.3).attr('fill', r.mixed ? '#fff' : '#4d6178').attr('stroke', '#4d6178').attr('stroke-width', r.mixed ? 1 : 0);
      }
      if (sel) s.append('circle').attr('r', 7).attr('fill','none').attr('stroke','#16324a').attr('stroke-width', 1.8);
    });
  });
}
function routeTip(r){
  const m = MATCH.get(r.match_id);
  return `<b>${esc(matchLabel(m))}</b><br>${esc(r.team_zh)}・${PERIOD_ZH[r.period]}・第 ${routeMinute(r)} 分<br>`+
    `${LANE_ZH[r.lane]}${r.mixed ? '（混合）' : ''}・傳球 ${r.pass_count} 次（成功 ${r.successes}）`+
    (st.blind ? '' : `<br>射門 ${r.shots}・進球 ${r.goals}`);
}

// D: lane comparison — 兩條 100% 堆疊長條＋每條路線的百分點差
function drawD(c){
  const box = d3.select('#viewD'); box.selectAll('*').remove();
  const names = st.axis === 'half' ? ['上半場','下半場'] : st.axis === 'year' ? ['2018','2022']
    : st.mode === 'co' ? ['無共同參與','有共同參與'] : ['無互傳','有互傳'];
  const W = 360, ml = 74, mr = 46, bh = 24, gap = 16, mt = 26;
  const H = mt + 2*bh + gap + 18;
  const svg = box.append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('width','100%');
  const x = d3.scaleLinear([0,1], [ml, W-mr]);
  // legend
  LANES.forEach((l, j) => { const g = svg.append('g').attr('transform', `translate(${ml + j*64},8)`);
    g.append('rect').attr('width', 9).attr('height', 9).attr('rx', 2).attr('fill', LANE_COLOR[l]);
    g.append('text').attr('x', 13).attr('y', 8).attr('font-size', 10.5).attr('fill','#5b6675').text(LANE_ZH[l]); });
  [c.a, c.b].forEach((g, i) => {
    const y = mt + i*(bh+gap);
    svg.append('text').attr('x', ml-8).attr('y', y + bh/2).attr('dy','0.35em').attr('text-anchor','end').attr('font-size',11.5).attr('font-weight',600).text(names[i]);
    svg.append('text').attr('x', W-mr+6).attr('y', y + bh/2).attr('dy','0.35em').attr('font-size',10.5).attr('fill','#5b6675').text(`n=${g.n}`);
    if (!g.n){ svg.append('rect').attr('x', x(0)).attr('y', y).attr('width', x(1)-x(0)).attr('height', bh).attr('rx',4).attr('fill','#f1f3f5');
      svg.append('text').attr('x', (x(0)+x(1))/2).attr('y', y+bh/2).attr('dy','0.35em').attr('text-anchor','middle').attr('font-size',11).attr('fill','#8b95a3').text('無資料'); return; }
    const cid = `dclip${i}`;
    svg.append('clipPath').attr('id', cid).append('rect').attr('x', x(0)).attr('y', y).attr('width', x(1)-x(0)).attr('height', bh).attr('rx', 4);
    const gg = svg.append('g').attr('clip-path', `url(#${cid})`);
    let acc = 0;
    g.shares.forEach((s, j) => {
      const x0 = x(acc), w = x(acc + s) - x0; acc += s;
      gg.append('rect').attr('x', x0).attr('y', y).attr('width', Math.max(0, w)).attr('height', bh).attr('fill', LANE_COLOR[LANES[j]])
        .attr('stroke','#fff').attr('stroke-width', 1.5)
        .on('mousemove', ev => showTip(ev, `${names[i]}・${LANE_ZH[LANES[j]]}<br>${g.counts[j]} / ${g.n} 回合（${pct(s)}）`)).on('mouseleave', hideTip);
      if (w > 30) svg.append('text').attr('x', x0 + w/2).attr('y', y + bh/2).attr('dy','0.35em').attr('text-anchor','middle')
        .attr('font-size', 11).attr('font-weight',600).attr('fill', LANES[j] === 'center' ? '#14202e' : '#fff').attr('pointer-events','none').text(pct(s, 0));
    });
  });
  // delta rows
  const ok = c.deltaPP.every(d => d != null);
  const dl = box.append('div').style('display','grid').style('grid-template-columns','repeat(3,1fr)').style('gap','6px').style('margin-top','6px');
  LANES.forEach((l, j) => {
    const d = c.deltaPP[j];
    dl.append('div').style('background','#f4f6f8').style('border-radius','7px').style('padding','6px 8px')
      .html(`<div style="font-size:11px;color:#5b6675"><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${LANE_COLOR[l]};margin-right:4px"></span>${LANE_ZH[l]}</div>`+
        `<div style="font-size:16px;font-weight:700;font-variant-numeric:tabular-nums">${d == null ? '—' : (d >= 0 ? '+' : '') + d.toFixed(1)}<span style="font-size:11px;font-weight:400;color:#5b6675"> pp</span></div>`);
  });
  box.append('p').attr('class','note').style('margin','6px 0 0').text(ok ? `${names[1]}減去${names[0]}的百分點差；混合回合計入主要路線` : '其中一組無資料，無法比較');
}

// ---------- replay (C, E, F)
fillSelect($('model'), M.shot_models.map(m => [m, MODEL_ZH[m] || m]), st.model);
$('model').onchange = e => { st.model = e.target.value; renderReplay(); };
$('zoneModel').onchange = e => { st.zone = e.target.value; renderReplay(); };
$('blind').onchange = e => { st.blind = e.target.checked; renderDash(); renderRouteInfo(); renderReplay(); };
segment('heatMode', 'heatMode', () => renderReplay());
$('caseFr').onclick = () => selectRoute(CASES.fr);
$('caseAr').onclick = () => selectRoute(CASES.ar);

async function selectRoute(id){
  const r = ROUTE.get(id); if (!r) return;
  stop();
  st.route = r; st.events = null; st.forecasts = null;
  renderRouteInfo('載入中…');
  let actions, probs;
  try { [actions, probs] = await loadMatchFiles(r.match_id); }
  catch (err) { fileCache.delete(r.match_id); renderRouteInfo('這場比賽的回放資料未包含在此版本'); return; }
  if (st.route !== r) return;
  ({events: st.events, forecasts: st.forecasts} = bindRoute(r, actions, probs));
  st.T = d3.max(st.events, e => e.t + e.dt) || 0;
  $('scrub').max = st.T;
  resetPlayback();
  renderRouteInfo(); renderDash();
}
function renderRouteInfo(msg){
  const r = st.route; if (!r) { $('routeInfo').textContent = '尚未選擇回合：在 B 點選一個回合，或按右邊的案例'; return; }
  const m = MATCH.get(r.match_id);
  $('routeInfo').innerHTML = `${esc(matchLabel(m))}｜<b>${esc(r.team_zh)}進攻</b>・${PERIOD_ZH[r.period]}第 ${routeMinute(r)} 分・`+
    `${LANE_ZH[r.lane]}${r.mixed?'（混合）':''}・成功傳球 ${r.successes} 次`+(st.blind ? '' : `・射門 ${r.shots}、進球 ${r.goals}`)+
    `<span class="mut">　回合 ${esc(r.id)}</span>` + (msg ? `　${esc(msg)}` : '');
}

// playback
let timer = null, lastTs = null;
// 播放用時間換算進度；上一步/下一步則直接以事件序號前進，確保每個動作都會停到
const through = () => !st.events ? -1 : st.thr != null ? st.thr : throughAt(st.events, st.s);
function resetPlayback(){ stop(); st.s = 0; st.thr = null; renderReplay(); }
function stop(){ st.playing = false; if (timer) { timer.stop(); timer = null; } $('bPlay').textContent = '▶ 播放'; }
function play(){
  if (!st.events) return;
  if (st.s >= st.T - 1e-6) st.s = 0;
  st.thr = null; st.playing = true; $('bPlay').textContent = '⏸ 暫停'; lastTs = null;
  timer = d3.timer(el => {
    if (lastTs != null) st.s = Math.min(st.T, st.s + (el - lastTs)/1000 * Number($('speed').value));
    lastTs = el; renderReplay();
    if (st.s >= st.T) stop();
  });
}
$('bPlay').onclick = () => st.playing ? stop() : play();
$('bRestart').onclick = () => { st.s = 0; st.thr = null; play(); };
function stepTo(dir){
  if (!st.events) return; stop();
  const ids = st.events.map(e => e.i), cur = through();
  const pos = ids.findIndex(i => i > cur);            // 第一個尚未發生的事件
  const idx = dir > 0 ? (pos < 0 ? ids.length - 1 : pos) : (pos < 0 ? ids.length - 2 : pos - 2);
  if (idx < 0){ st.thr = -1; st.s = 0; }
  else { const e = st.events[idx]; st.thr = e.i; st.s = e.t + e.dt; }
  renderReplay();
}
$('bNext').onclick = () => stepTo(1);
$('bPrev').onclick = () => stepTo(-1);
$('scrub').addEventListener('input', e => { stop(); st.thr = null; st.s = +e.target.value; renderReplay(); });

function renderReplay(){
  const ready = !!st.events;
  ['bPlay','bPrev','bNext','bRestart','scrub'].forEach(id => $(id).disabled = !ready);
  $('modelName').textContent = `（${MODEL_ZH[st.model]}）`;
  if (!ready){ drawPitch('#viewC'); drawPitch('#viewF'); d3.select('#viewE').selectAll('*').remove();
    $('statusE').textContent = ''; $('statusF').textContent = ''; return; }
  $('scrub').value = st.s; $('clock').textContent = `${st.s.toFixed(1)} / ${st.T.toFixed(1)} s`;
  const v = frame(st.events, st.forecasts, through(), st.model, st.zone);
  drawC(v); drawE(v); drawF(v);
}

// pitch helper: 120 × 80, origin top-left
function drawPitch(sel){
  const box = d3.select(sel); box.selectAll('*').remove();
  const svg = box.append('svg').attr('viewBox', '-3 -3 126 90').attr('width', '100%');
  const g = svg.append('g').attr('fill','none').attr('stroke','#b9c6bb').attr('stroke-width',0.5);
  svg.insert('rect', ':first-child').attr('x',-3).attr('y',-3).attr('width',126).attr('height',90).attr('fill','#f1f6f1');
  g.append('rect').attr('width',120).attr('height',80);
  g.append('line').attr('x1',60).attr('x2',60).attr('y2',80);
  g.append('circle').attr('cx',60).attr('cy',40).attr('r',10);
  [[0,18],[120,-18]].forEach(([x0, s]) => {
    g.append('rect').attr('x', s>0?0:102).attr('y',18).attr('width',18).attr('height',44);
    g.append('rect').attr('x', s>0?0:114).attr('y',30).attr('width',6).attr('height',20);
    g.append('rect').attr('x', s>0?-2:120).attr('y',36).attr('width',2).attr('height',8);
  });
  svg.append('text').attr('x',60).attr('y',85).attr('text-anchor','middle').attr('font-size',2.6).attr('fill','#8b95a3').text('進攻方向 →');
  return svg;
}
function arrowDefs(svg){
  const d = svg.append('defs');
  [['ok','#16324a'],['bad','#c2410c'],['cur','#e0662a']].forEach(([id, c]) =>
    d.append('marker').attr('id', 'ar-'+id).attr('viewBox','0 0 10 10').attr('refX', 9).attr('refY', 5)
      .attr('markerWidth', 4).attr('markerHeight', 4).attr('orient','auto-start-reverse')
      .append('path').attr('d','M0,0L10,5L0,10z').attr('fill', c));
}
const MOVES = new Set(['Pass','Carry','Shot']);
function ballAt(events, s){
  const mv = events.filter(e => MOVES.has(e.type) && e.start && e.end);
  const cur = mv.find(e => e.t <= s && s < e.t + e.dt);
  if (cur){ const a = cur.dt ? (s - cur.t)/cur.dt : 1; return [cur.start[0] + (cur.end[0]-cur.start[0])*a, cur.start[1] + (cur.end[1]-cur.start[1])*a]; }
  const done = mv.filter(e => e.t + e.dt <= s + 1e-8);
  if (done.length) return done[done.length-1].end;
  return mv.length ? mv[0].start : null;
}
function drawC(v){
  const svg = drawPitch('#viewC'); arrowDefs(svg);
  const g = svg.append('g');
  let k = 0;
  const vis = v.visible.filter(e => MOVES.has(e.type) && e.start && e.end);
  vis.forEach((e, idx) => {
    const isLast = idx === vis.length - 1;
    if (e.type === 'Carry'){
      if (Math.hypot(e.end[0]-e.start[0], e.end[1]-e.start[1]) < 0.5) return;
      g.append('line').attr('x1', e.start[0]).attr('y1', e.start[1]).attr('x2', e.end[0]).attr('y2', e.end[1])
        .attr('stroke', '#5b6675').attr('stroke-width', 0.55).attr('stroke-dasharray','0.4 1.1').attr('stroke-linecap','round');
      return;
    }
    const ok = e.type === 'Pass' ? e.success : true;
    const col = e.type === 'Shot' ? '#e0662a' : ok ? '#16324a' : '#c2410c';
    g.append('line').attr('x1', e.start[0]).attr('y1', e.start[1]).attr('x2', e.end[0]).attr('y2', e.end[1])
      .attr('stroke', col).attr('stroke-width', e.type === 'Shot' ? 0.9 : 0.7).attr('stroke-dasharray', ok ? null : '1.6 1')
      .attr('marker-end', `url(#ar-${e.type === 'Shot' ? 'cur' : ok ? 'ok' : 'bad'})`).attr('opacity', isLast ? 1 : 0.85);
    g.append('circle').attr('cx', e.start[0]).attr('cy', e.start[1]).attr('r', 1.1).attr('fill', '#fff').attr('stroke', col).attr('stroke-width', 0.4);
    if (e.type === 'Pass' && e.success){
      k++;
      const mx = (e.start[0]+e.end[0])/2, my = (e.start[1]+e.end[1])/2;
      g.append('circle').attr('cx', mx).attr('cy', my).attr('r', 1.7).attr('fill', '#16324a');
      g.append('text').attr('x', mx).attr('y', my).attr('dy','0.35em').attr('text-anchor','middle').attr('font-size', 2).attr('font-weight',700).attr('fill','#fff').text(k);
    }
    if (e.player != null) g.append('text').attr('x', e.start[0]).attr('y', e.start[1] < 5 ? e.start[1] + 4.2 : e.start[1] - 2.2).attr('text-anchor','middle')
      .attr('font-size', 2.4).attr('paint-order','stroke').attr('stroke','#f1f6f1').attr('stroke-width',0.8).attr('fill','#14202e').text(shortName(e.player));
    if (e.type === 'Shot' && !st.blind || e.type === 'Shot' && v.ended)
      g.append('text').attr('x', e.end[0] - 1).attr('y', e.end[1] - 2).attr('text-anchor','end').attr('font-size', 3).attr('font-weight',700)
        .attr('fill', '#e0662a').text(e.goal ? '進球！' : '射門');
  });
  const b = ballAt(st.events, st.s);
  if (b) svg.append('circle').attr('cx', b[0]).attr('cy', b[1]).attr('r', 1.5).attr('fill', '#fff').attr('stroke', '#14202e').attr('stroke-width', 0.6);
}
function drawE(v){
  const box = d3.select('#viewE'); box.selectAll('*').remove();
  const W = 420, H = 190, m = {l: 40, r: 14, t: 12, b: 30};
  const maxK = Math.max(2, d3.max(st.forecasts, p => p.k) || 2);
  const x = d3.scaleLinear([1, maxK], [m.l, W - m.r]);
  const y = d3.scaleLinear([0, 1], [H - m.b, m.t]);
  const svg = box.append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('width','100%');
  svg.append('g').attr('class','axis').attr('transform',`translate(0,${H-m.b})`).call(d3.axisBottom(x).ticks(Math.min(maxK, 10)).tickFormat(d3.format('d')).tickSizeOuter(0));
  svg.append('g').attr('class','axis').attr('transform',`translate(${m.l},0)`).call(d3.axisLeft(y).ticks(5).tickFormat(d3.format('.0%')).tickSizeOuter(0));
  svg.append('g').selectAll('line').data(y.ticks(5)).join('line').attr('x1', m.l).attr('x2', W-m.r).attr('y1', y).attr('y2', y).attr('stroke','#eef1f4');
  svg.append('text').attr('x', W - m.r).attr('y', H - 3).attr('text-anchor','end').attr('font-size', 10.5).attr('fill','#5b6675').text('成功傳球次數 k');
  const c = v.curve;
  if (c.length){
    svg.append('path').datum(c).attr('fill','none').attr('stroke','#16324a').attr('stroke-width',2).attr('d', d3.line(d => x(d.k), d => y(d.p)));
    svg.selectAll('circle.pt').data(c).join('circle').attr('class','pt').attr('cx', d => x(d.k)).attr('cy', d => y(d.p)).attr('r', 4)
      .attr('fill', '#16324a').attr('stroke','#fff').attr('stroke-width', 1.5)
      .on('mousemove', (ev, d) => showTip(ev, `第 ${d.k} 傳後：${pct(d.p, 2)}`)).on('mouseleave', hideTip);
    if (v.jump){
      const j = c.find(d => d.i === v.jump.i);
      svg.append('circle').attr('cx', x(j.k)).attr('cy', y(j.p)).attr('r', 8).attr('fill','none').attr('stroke','#e0662a').attr('stroke-width', 2);
      svg.append('text').attr('x', x(j.k)).attr('y', y(j.p) + 20).attr('text-anchor','middle').attr('font-size', 10.5).attr('font-weight',700).attr('fill','#e0662a')
        .text(`變化最大 ${v.jump.delta >= 0 ? '+' : ''}${(v.jump.delta*100).toFixed(1)} pp`);
    }
    const last = c[c.length-1];
    svg.append('text').attr('x', x(last.k) + 6).attr('y', y(last.p)).attr('dy','0.35em').attr('font-size', 11.5).attr('font-weight',700)
      .attr('text-anchor', x(last.k) > W - 70 ? 'end' : 'start').attr('dx', x(last.k) > W - 70 ? -12 : 0).text(pct(last.p, 2));
  }
  const last = c[c.length-1];
  let s = last ? `第 <b>${last.k}</b> 傳後射門機率 <b>${pct(last.p, 2)}</b>` : '尚未完成成功傳球';
  if (v.jump) s += `｜<span style="color:#e0662a">變化最大：第 ${c.find(d => d.i === v.jump.i).k} 傳（${v.jump.delta >= 0 ? '+' : ''}${(v.jump.delta*100).toFixed(1)} 個百分點）</span>`;
  if (v.shotClosed && v.result) s += `｜回合結束：${v.result.shots} 次射門、${v.result.goals} 球`;
  else if (v.shotClosed) s += '｜已射門，停止加點';
  $('statusE').innerHTML = s;
}
function drawF(v){
  const svg = drawPitch('#viewF');
  const mode = st.heatMode;
  const data = mode === 'pred' ? v.heat : v.truth;
  if (!data){
    svg.append('text').attr('x', 60).attr('y', 40).attr('text-anchor','middle').attr('font-size', 3.6).attr('fill','#8b95a3')
      .text(mode === 'pred' ? (v.ended ? '回合結束，已清空預測' : '成功傳球後顯示下一傳預測') : '下一傳完成後才顯示實際落點');
    $('statusF').textContent = mode === 'pred' ? '' : '無下一傳時不計分';
    return;
  }
  const probs = mode === 'pred' ? data.zone : data.forecast;
  const top3 = data.top3;
  const col = d3.scaleSequential([0, d3.max(probs)], t => d3.interpolateBlues(t*0.95));
  const g = svg.append('g');
  probs.forEach((p, z) => { const [x0, y0] = boundsOf(z);
    g.append('rect').attr('x', x0).attr('y', y0).attr('width', 10).attr('height', 10).attr('fill', col(p)).attr('opacity', 0.85)
      .on('mousemove', ev => showTip(ev, `第 ${z} 格：${pct(p, 2)}`)).on('mouseleave', hideTip); });
  const lp = v.visible.filter(e => e.type === 'Pass').pop();
  if (mode === 'pred' && lp) g.append('circle').attr('cx', lp.end[0]).attr('cy', lp.end[1]).attr('r', 1.2).attr('fill','#fff').attr('stroke','#14202e').attr('stroke-width',0.5);
  top3.forEach((z, rnk) => { const [x0, y0] = boundsOf(z);
    g.append('rect').attr('x', x0+0.3).attr('y', y0+0.3).attr('width', 9.4).attr('height', 9.4).attr('fill','none').attr('stroke','#e0662a').attr('stroke-width', 0.7);
    g.append('text').attr('x', x0+5).attr('y', y0+4.2).attr('text-anchor','middle').attr('font-size', 2.8).attr('font-weight',700)
      .attr('fill', '#14202e').attr('paint-order','stroke').attr('stroke','#fff').attr('stroke-width',0.7).text(`#${rnk+1}`);
    g.append('text').attr('x', x0+5).attr('y', y0+7.6).attr('text-anchor','middle').attr('font-size', 2.4)
      .attr('fill', '#14202e').attr('paint-order','stroke').attr('stroke','#fff').attr('stroke-width',0.7).text(pct(probs[z], 1)); });
  const lastPass = v.visible.filter(e => e.type === 'Pass').pop();
  if (mode === 'pred'){
    $('statusF').innerHTML = `下一傳最可能落在第 <b>${top3.join('、')}</b> 格（${top3.map(z => pct(probs[z], 1)).join('、')}）`;
  } else {
    const rank = data.forecast.filter(p => p > data.p).length + 1;
    svg.append('path').attr('transform', `translate(${data.xy[0]},${data.xy[1]})`).attr('d', d3.symbol(d3.symbolCross, 9)).attr('fill','#e0662a').attr('stroke','#fff').attr('stroke-width',0.4);
    $('statusF').innerHTML = `實際落在第 <b>${data.zone}</b> 格，模型排第 <b>${rank}</b>（${pct(data.p, 1)}）・${data.hit ? '<b style="color:#0f7b6c">命中前三</b>' : '<b style="color:#c2410c">未命中前三</b>'}`+
      (data.success ? '' : '・此傳失敗');
  }
}

// ---------- init
function resetAll(){ renderFilters(); renderDash(); renderRouteInfo(); renderReplay(); }
resetAll();
selectRoute(CASES.fr);
