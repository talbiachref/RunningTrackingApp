import React, {useState, useEffect} from 'react';
import {View, Text, TouchableOpacity, ScrollView, TextInput, StyleSheet, SafeAreaView, StatusBar} from 'react-native';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {activateKeepAwakeAsync, deactivateKeepAwake} from 'expo-keep-awake';
import Svg, {Path, Circle} from 'react-native-svg';

const DAY = 864e5, TASK = 'runrun-gps';
const hav = (a, b) => {const R = 6371e3, r = Math.PI / 180, x = (b[0] - a[0]) * r, y = (b[1] - a[1]) * r, h = Math.sin(x / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(y / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h));};
const fT = s => {s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), c = s % 60, p = n => String(n).padStart(2, '0'); return (h ? h + ':' + p(m) : m) + ':' + p(c);};
const fP = s => isFinite(s) && s > 0 && s < 1800 ? Math.floor(s / 60) + ':' + String(Math.round(s % 60)).padStart(2, '0') : '--:--';
const fK = m => (m / 1000).toFixed(2);
const fD = t => new Date(t).toLocaleDateString('fr-FR', {weekday: 'short', day: 'numeric', month: 'short'});

/* ---------- TRACKER (hors React, survit en arrière-plan) ---------- */
const R = {on: false, paused: false, demo: false, pts: [], dist: 0, t0: 0, pausedMs: 0, pauseAt: 0, last: null, lastT: 0, spl: [], msg: '', sim: null};
const elapsed = () => R.on ? ((R.paused ? R.pauseAt : Date.now()) - R.t0 - R.pausedMs) / 1000 : 0;
function onPos(l) {
  if (!R.on || R.paused) return;
  const c = l.coords;
  if (c.accuracy > 25) {R.msg = 'Signal GPS faible (' + Math.round(c.accuracy) + ' m)'; return;}
  R.msg = 'GPS OK';
  const pt = [c.latitude, c.longitude];
  if (R.last) {
    const d = hav(R.last, pt), dt = (l.timestamp - R.lastT) / 1000;
    if (!R.demo && d < 3) return;
    if (!R.demo && dt > 0 && d / dt > 12) return;
    R.dist += d;
    while (R.spl.length < Math.floor(R.dist / 1000)) R.spl.push(elapsed());
  }
  R.last = pt; R.lastT = l.timestamp;
  R.pts.push([pt[0], pt[1], l.timestamp, R.dist]);
}
TaskManager.defineTask(TASK, ({data, error}) => {
  if (error || !data) return;
  (data.locations || []).forEach(onPos);
});
async function startRun(demo) {
  try {
    const services = await Location.hasServicesEnabledAsync();
    if (!services && !demo) return 'Active le GPS / les services de localisation de ton téléphone puis réessaie.';
    const f = await Location.requestForegroundPermissionsAsync();
    if (f.status !== 'granted' && !demo) return 'Autorisation de localisation refusée. Autorise RunRun à accéder à ta position.';
    // Background permission is optional: a foreground run should still start if
    // Android/iOS declines background access.
    try { await Location.requestBackgroundPermissionsAsync(); } catch (e) {}
    Object.assign(R, {on: true, paused: false, demo, pts: [], dist: 0, t0: Date.now(), pausedMs: 0, last: null, spl: [], msg: demo ? 'DEMO GPS' : 'Recherche du signal GPS…'});
    activateKeepAwakeAsync();
    if (demo) {
      let i = 0;
      R.sim = setInterval(() => {i++; onPos({coords: {latitude: 36.8 + .0004 * Math.sin(i / 40), longitude: 10.18 + .0004 * Math.cos(i / 40), accuracy: 5}, timestamp: Date.now()});}, 1000);
    } else {
      await Location.startLocationUpdatesAsync(TASK, {
        accuracy: Location.Accuracy.BestForNavigation, timeInterval: 2000, distanceInterval: 0,
        foregroundService: {notificationTitle: 'RunRun', notificationBody: 'Course en cours…'}, pausesUpdatesAutomatically: false,
      });
    }
    return '';
  } catch (e) {
    R.on = false;
    clearInterval(R.sim);
    try { deactivateKeepAwake(); } catch (_) {}
    return 'Impossible de démarrer le suivi GPS : ' + (e?.message || String(e));
  }
}
function togglePause() {
  if (R.paused) {R.pausedMs += Date.now() - R.pauseAt; R.paused = false; R.last = null;}
  else {R.paused = true; R.pauseAt = Date.now();}
}
async function stopRun() {
  const el = elapsed();
  R.on = false; clearInterval(R.sim);
  try {if (await Location.hasStartedLocationUpdatesAsync(TASK)) await Location.stopLocationUpdatesAsync(TASK);} catch (e) {}
  deactivateKeepAwake();
  const k = Math.ceil(R.pts.length / 300), pts = R.pts.filter((_, i) => i % k === 0 || i === R.pts.length - 1).map(p => [p[0], p[1]]);
  return {id: R.t0, t: R.t0, dist: R.dist, dur: el, pts, spl: R.spl, demo: R.demo};
}
const instPace = () => {
  const n = R.pts.length; if (n < 2) return NaN;
  const l = R.pts[n - 1]; let p = R.pts[0];
  for (let i = n - 1; i >= 0; i--) {if (l[2] - R.pts[i][2] >= 30000) {p = R.pts[i]; break;}}
  const dd = l[3] - p[3], dt = (l[2] - p[2]) / 1000;
  return dd > 10 ? dt / dd * 1000 : NaN;
};

/* ---------- COACH (règles) ---------- */
const GOALS = {'5k': {n: '5 km', b: 40, m: 60}, '10k': {n: '10 km', b: 50, m: 80}, semi: {n: 'Semi-marathon', b: 75, m: 120}, marathon: {n: 'Marathon', b: 90, m: 150}, forme: {n: 'Rester en forme', b: 35, m: 60}};
const TPL = {2: ['easy', 'long'], 3: ['easy', 'tempo', 'long'], 4: ['easy', 'tempo', 'recovery', 'long'], 5: ['easy', 'tempo', 'recovery', 'easy', 'long']};
function coach(S) {
  const p = S.p, now = Date.now(), k = Math.floor(now / DAY), L = S.runs;
  if (p.inj) return {t: 'Repos', d: 'Tu as signalé une douleur. Consulte un médecin ou un kiné avant de reprendre.', rest: 1};
  const days = new Set(L.map(r => Math.floor(r.t / DAY)));
  if (days.has(k)) return {t: 'Repos', d: 'Tu as déjà couru aujourd’hui. Bravo, récupère bien.', rest: 1};
  if (days.has(k - 1) && days.has(k - 2) && days.has(k - 3)) return {t: 'Repos', d: '4 jours de suite : ton corps a besoin de repos.', rest: 1};
  const g = GOALS[p.goal], wk = Math.max(0, Math.floor((now - p.start) / (7 * DAY))), lv = {deb: .7, int: 1, adv: 1.2}[p.lvl];
  let f = 1 + .07 * wk, note = '';
  if (p.date && !isNaN(new Date(p.date))) {const left = (new Date(p.date) - now) / DAY; if (left >= 0 && left <= 7) {f = .4; note = ' (semaine de la course : on réduit)';} else if (left > 7 && left <= 14) {f = .6; note = ' (affûtage avant la course)';}}
  const lg = Math.round(Math.min(g.b * lv * f, g.m)), ez = Math.round(Math.min(Math.max(lg * .5, 20), 60)), rc = Math.min(ez, 30), tp = Math.round(Math.min(lg * .6, 50));
  const rr = L.filter(x => x.dist >= 1000).slice(0, 5).map(x => x.dur / x.dist * 1000).sort((a, b) => a - b);
  const ref = rr.length ? rr[Math.floor(rr.length / 2)] : {deb: 450, int: 390, adv: 345}[p.lvl];
  const T = {
    easy: {t: 'Footing facile', min: ez, pace: ref + 20, d: 'Allure où tu peux parler sans t’essouffler.'},
    recovery: {t: 'Recovery run', min: rc, pace: ref + 50, d: 'Très lent, juste pour relâcher les jambes. Jamais d’effort.'},
    tempo: {t: 'Tempo', min: tp, pace: ref - 25, d: `10 min d’échauffement, ${Math.max(tp - 15, 5)} min à allure soutenue, 5 min retour au calme.`},
    long: {t: 'Sortie longue', min: lg, pace: ref + 15, d: 'Reste en allure facile. Le but est la durée, pas la vitesse.'},
  };
  const last = L[0], since = last ? (now - last.t) / DAY : 99; let s;
  if (since >= 4) s = {...T.easy, min: 25, t: 'Reprise douce', d: 'Ça fait un moment : on reprend en douceur.'};
  else if (last && since < 1.6 && (last.dur >= 3000 || last.dist > 10000)) s = {...T.recovery, d: 'Hier séance longue : aujourd’hui on récupère.'};
  else {
    const n = L.filter(r => now - r.t < 7 * DAY).length, d = Math.min(Math.max(p.days, 2), 5);
    if (n >= d) return {t: 'Repos', d: 'Tu as fait tes ' + d + ' séances cette semaine. Repos !', rest: 1};
    s = {...T[TPL[d][n]]};
  }
  s.d += note; return s;
}

/* ---------- UI ---------- */
export default function App() {
  const C = {bg: '#F3F8FF', card: '#FFFFFF', tx: '#172B4D', mu: '#71839B', bd: '#E2EAF4'};
  const st = makeStyles(C);
  const [S, setS] = useState(null), [view, setView] = useState('home'), [sel, setSel] = useState(null), [, tick] = useState(0), [err, setErr] = useState('');
  useEffect(() => {AsyncStorage.getItem('rr').then(v => setS(v ? JSON.parse(v) : {p: null, runs: []})).catch(() => setS({p: null, runs: []}));}, []);
  // Only refresh the UI while a run is active. Refreshing every second on
  // profile/home screens was remounting nested screens and resetting scroll
  // position and profile selections.
  useEffect(() => {
    if (!R.on) return;
    const i = setInterval(() => tick(x => x + 1), 1000);
    return () => clearInterval(i);
  }, [R.on, view]);
  const commit = n => {setS(n); AsyncStorage.setItem('rr', JSON.stringify(n)).catch(() => {});};
  if (!S) return <SafeAreaView style={st.root} />;
  const v = !S.p ? 'setup' : view;
  const Btn = ({t, f, s}) => <TouchableOpacity style={[st.btn, s && st.btn2]} onPress={f}><Text style={[st.bt, s && {color: C.tx}]}>{t}</Text></TouchableOpacity>;
  const Stat = ({a, b}) => <View style={{flex: 1, marginBottom: 10}}><Text style={st.sv}>{a}</Text><Text style={st.mu}>{b}</Text></View>;

  const Setup = () => {
    const p = S.p || {lvl: 'deb', goal: '5k', days: 3, date: '', inj: false};
    const [f, setF] = useState(p);
    const Chips = ({k, o}) => <View style={st.chips}>{o.map(([val, n]) => <TouchableOpacity key={String(val)} onPress={() => setF({...f, [k]: val})} style={[st.chip, f[k] === val && st.chipOn]}><Text style={{color: f[k] === val ? '#fff' : C.tx}}>{n}</Text></TouchableOpacity>)}</View>;
    return <ScrollView contentContainerStyle={st.pad}><Text style={st.h1}>Ton profil</Text><View style={st.card}>
      <Text style={st.lb}>Niveau</Text><Chips k="lvl" o={[['deb', 'Débutant'], ['int', 'Intermédiaire'], ['adv', 'Avancé']]} />
      <Text style={st.lb}>Objectif</Text><Chips k="goal" o={Object.entries(GOALS).map(([a, g]) => [a, g.n])} />
      <Text style={st.lb}>Jours de course par semaine</Text><Chips k="days" o={[[2, '2'], [3, '3'], [4, '4'], [5, '5']]} />
      <Text style={st.lb}>Date de la course (AAAA-MM-JJ, facultatif)</Text>
      <TextInput style={st.inp} value={f.date} onChangeText={t => setF({...f, date: t})} placeholder="2027-03-15" placeholderTextColor={C.mu} />
      <Text style={st.lb}>Blessure ou douleur ?</Text><Chips k="inj" o={[[false, 'Non'], [true, 'Oui']]} />
      <View style={{height: 16}} /><Btn t="Enregistrer" f={() => {commit({...S, p: {...f, start: S.p ? S.p.start : Date.now()}}); setView('home');}} />
    </View></ScrollView>;
  };

  const Home = () => {
    const c = coach(S), now = Date.now();
    const w = S.runs.filter(r => now - r.t < 7 * DAY);
    const km = w.reduce((a, r) => a + r.dist, 0);
    const latest = S.runs[0];
    let cd = '';
    if (S.p.date && !isNaN(new Date(S.p.date))) { const l = Math.ceil((new Date(S.p.date) - now) / DAY); if (l >= 0) cd = ' · J-' + l; }
    return <ScrollView contentContainerStyle={st.pad}>
      <View style={st.runHeader}><View><Text style={st.brand}>RUN<Text style={{color:'#19B99A'}}>RUN</Text></Text><Text style={st.eyebrow}>YOUR RUNNING COMPANION</Text></View>
        <TouchableOpacity style={st.avatar} onPress={() => setView('setup')}><Text style={st.avatarText}>🏃</Text></TouchableOpacity></View>
      <View style={st.homeWelcome}><Text style={st.homeGreeting}>READY WHEN YOU ARE</Text><Text style={st.homeTitle}>Let’s get moving.</Text><Text style={st.homeSubtitle}>Your next run starts with one step.</Text>
        <TouchableOpacity style={st.startButton} onPress={() => setView('run')} activeOpacity={0.85}><Text style={st.startIcon}>▶</Text><Text style={st.startButtonText}>START RUN</Text></TouchableOpacity></View>
      <Text style={st.sectionTitle}>Your coaching plan</Text>
      <View style={st.card}><Text style={st.mu}>TODAY’S SESSION</Text><Text style={st.tag}>{c.t}</Text>
        {!c.rest && <><Text style={st.big}>{c.min} min</Text><Text style={st.mu}>Suggested pace: {fP(c.pace)} /km</Text></>}
        <Text style={[st.tx, {marginVertical: 10}]}>{c.d}</Text>
        {c.rest ? <Text style={st.coachRest}>Recovery day — let your body adapt.</Text> : <TouchableOpacity style={st.coachStart} onPress={() => setView('run')}><Text style={st.coachStartText}>Start today’s session  →</Text></TouchableOpacity>}</View>
      <Text style={st.sectionTitle}>Your weekly progress</Text>
      <View style={st.card}><View style={{flexDirection:'row', marginTop:8}}><Stat a={fK(km) + ' km'} b="distance" /><Stat a={w.length + '/' + S.p.days} b="sessions" /></View>
        <View style={st.progressTrack}><View style={[st.progressFill, {width: `${Math.min(100, (w.length / Math.max(1, S.p.days)) * 100)}%`}]} /></View>
        <Text style={st.mu}>{w.length >= S.p.days ? 'Weekly target completed!' : `${Math.max(0, S.p.days-w.length)} session(s) to reach your weekly target`}</Text></View>
      <Text style={st.sectionTitle}>Your target</Text>
      <View style={st.targetCard}><View style={{flex:1}}><Text style={st.targetEyebrow}>CURRENT GOAL</Text><Text style={st.targetTitle}>{GOALS[S.p.goal].n}{cd}</Text>
        <Text style={st.targetCaption}>{S.p.lvl === 'deb' ? 'Beginner' : S.p.lvl === 'int' ? 'Intermediate' : 'Advanced'} · {S.p.days} running days / week</Text></View>
        <TouchableOpacity style={st.editTarget} onPress={() => setView('setup')}><Text style={st.editTargetText}>EDIT</Text></TouchableOpacity></View>
      <Text style={st.sectionTitle}>Latest run</Text>
      {latest ? <TouchableOpacity style={st.card} activeOpacity={0.8} onPress={() => {setSel(latest.id); setView('det');}}>
        <View style={{flexDirection:'row', justifyContent:'space-between', alignItems:'center'}}><View><Text style={st.latestDate}>{fD(latest.t)}</Text><Text style={st.latestDistance}>{fK(latest.dist)} km</Text></View><Text style={st.latestArrow}>VIEW  ›</Text></View>
        <View style={st.latestStats}><View style={st.latestStat}><Text style={st.latestValue}>{fT(latest.dur)}</Text><Text style={st.latestLabel}>DURATION</Text></View>
          <View style={st.latestStat}><Text style={st.latestValue}>{fP(latest.dur / latest.dist * 1000)}</Text><Text style={st.latestLabel}>AVG PACE /KM</Text></View>
          <View style={st.latestStat}><Text style={st.latestValue}>{Math.round(latest.dist / 1000 * 65)}</Text><Text style={st.latestLabel}>KCAL*</Text></View></View>
        <Text style={st.latestFootnote}>*Estimated calories · Tap to see full run details</Text></TouchableOpacity> : <View style={st.card}><Text style={st.mu}>Your post-run summary will appear here after your first run.</Text></View>}
    </ScrollView>;
  };

  const Run = () => {
    const go = async d => {setErr(''); const e = await startRun(d); setErr(e); tick(x => x + 1);};
    const end = async () => {
      const r = await stopRun();
      if (r.dist >= 50) {commit({...S, runs: [r, ...S.runs]}); setSel(r.id); setView('det');} else setView('run');
    };
    const running = R.on;
    return <ScrollView contentContainerStyle={st.runPad}>
      <View style={st.runHeader}>
        <View>
          <Text style={st.brand}>RUN<Text style={{color:'#19B99A'}}>RUN</Text></Text>
          <Text style={st.eyebrow}>{running ? 'YOUR SESSION' : 'READY WHEN YOU ARE'}</Text>
        </View>
        <TouchableOpacity style={st.avatar} onPress={() => setView('setup')}>
          <Text style={st.avatarText}>🏃</Text>
        </TouchableOpacity>
      </View>

      <View style={st.runIntro}>
        <Text style={st.runTitle}>{running ? (R.paused ? 'Take a breather.' : 'You’re moving!') : 'Let’s get moving.'}</Text>
        <Text style={st.runSubtitle}>{running ? 'Every step counts. Keep your rhythm.' : 'Your next run starts with one step.'}</Text>
      </View>

      <View style={st.runPanel}>
        <View style={st.panelTop}>
          <View style={st.livePill}>
            <View style={[st.liveDot, {backgroundColor: running && !R.paused ? '#19B99A' : '#1677F2'}]} />
            <Text style={st.liveText}>{running ? (R.paused ? 'PAUSED' : 'RECORDING') : 'RUN TRACKER'}</Text>
          </View>
          <Text style={st.gpsHint}>{running ? (R.msg || 'Waiting for GPS…') : 'GPS READY'}</Text>
        </View>
        <Text style={st.distanceLabel}>DISTANCE</Text>
        <View style={st.distanceRow}>
          <Text style={st.distanceValue}>{fK(R.dist)}</Text>
          <Text style={st.distanceUnit}>km</Text>
        </View>
        <View style={st.metricDivider} />
        <View style={st.runMetrics}>
          <View style={st.runMetric}>
            <Text style={st.metricLabel}>DURATION</Text>
            <Text style={st.metricValue}>{fT(elapsed())}</Text>
          </View>
          <View style={st.metricSeparator} />
          <View style={st.runMetric}>
            <Text style={st.metricLabel}>PACE / KM</Text>
            <Text style={st.metricValue}>{fP(instPace())}</Text>
          </View>
        </View>
        {!running && <Text style={st.runHelper}>Start your run to track distance, time and pace in real time.</Text>}
        {running && <Text style={st.runHelper}>{err || R.msg || 'Your activity is being recorded.'}</Text>}
      </View>

      {!running ? <View style={st.actions}>
        <TouchableOpacity style={st.startButton} onPress={() => go(false)} activeOpacity={0.85}>
          <Text style={st.startIcon}>▶</Text>
          <Text style={st.startButtonText}>START RUN</Text>
        </TouchableOpacity>
        <TouchableOpacity style={st.demoButton} onPress={() => go(true)} activeOpacity={0.8}>
          <Text style={st.demoButtonText}>Try demo run</Text>
          <Text style={st.demoCaption}>Explore the tracker with simulated GPS</Text>
        </TouchableOpacity>
      </View> : <View style={st.actions}>
        <View style={st.controlRow}>
          <TouchableOpacity style={st.pauseButton} onPress={togglePause} activeOpacity={0.85}>
            <Text style={st.pauseButtonText}>{R.paused ? '▶  RESUME' : 'Ⅱ  PAUSE'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={st.finishButton} onPress={end} activeOpacity={0.85}>
            <Text style={st.finishButtonText}>FINISH</Text>
          </TouchableOpacity>
        </View>
      </View>}

      {!running && <View style={st.tipCard}>
        <View style={st.tipIcon}><Text style={{fontSize:20}}>💧</Text></View>
        <View style={{flex:1}}>
          <Text style={st.tipTitle}>Make it a good one</Text>
          <Text style={st.tipText}>Warm up, find your pace, and enjoy the run.</Text>
        </View>
      </View>}
    </ScrollView>;
  };

  const Hist = () => {
    const L = S.runs, now = Date.now(), tot = L.reduce((a, r) => a + r.dist, 0), mo = L.filter(r => now - r.t < 30 * DAY).reduce((a, r) => a + r.dist, 0);
    const lg = L.reduce((a, r) => Math.max(a, r.dist), 0), bp = L.filter(r => r.dist >= 1000).reduce((a, r) => Math.min(a, r.dur / r.dist * 1000), 1e9);
    return <ScrollView contentContainerStyle={st.pad}><Text style={st.h1}>Historique</Text>
      <View style={st.card}><View style={{flexDirection: 'row'}}><Stat a={fK(tot) + ' km'} b="total" /><Stat a={fK(mo) + ' km'} b="30 jours" /></View><View style={{flexDirection: 'row'}}><Stat a={fK(lg) + ' km'} b="plus longue" /><Stat a={bp < 1e9 ? fP(bp) : '--:--'} b="meilleure allure" /></View></View>
      <View style={st.card}>{L.length ? L.map(r => <TouchableOpacity key={r.id} style={st.it} onPress={() => {setSel(r.id); setView('det');}}><View><Text style={st.sv}>{fK(r.dist)} km{r.demo ? ' (démo)' : ''}</Text><Text style={st.mu}>{fD(r.t)}</Text></View><View style={{alignItems: 'flex-end'}}><Text style={st.sv}>{fT(r.dur)}</Text><Text style={st.mu}>{fP(r.dur / r.dist * 1000)} /km</Text></View></TouchableOpacity>) : <Text style={st.mu}>Aucune course pour le moment.</Text>}</View></ScrollView>;
  };

  const Det = () => {
    const r = S.runs.find(x => x.id === sel); if (!r) return null;
    let route = null;
    if (r.pts.length > 1) {
      const la = r.pts.map(p => p[0]), lo = r.pts.map(p => p[1]), a0 = Math.min(...la), a1 = Math.max(...la), o0 = Math.min(...lo), o1 = Math.max(...lo);
      const k = Math.cos(a0 * Math.PI / 180), W = 300, H = 200, m = 14, sx = (o1 - o0) * k || 1e-5, sy = (a1 - a0) || 1e-5, sc = Math.min((W - 2 * m) / sx, (H - 2 * m) / sy);
      const X = o => m + (o - o0) * k * sc + ((W - 2 * m) - sx * sc) / 2, Y = a => H - m - (a - a0) * sc - ((H - 2 * m) - sy * sc) / 2;
      const d = r.pts.map((p, i) => (i ? 'L' : 'M') + X(p[1]).toFixed(1) + ' ' + Y(p[0]).toFixed(1)).join('');
      const s = r.pts[0], e = r.pts[r.pts.length - 1];
      route = <Svg viewBox={`0 0 ${W} ${H}`} width="100%" height={200}><Path d={d} fill="none" stroke="#1677F2" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" /><Circle cx={X(s[1])} cy={Y(s[0])} r="5" fill="#19B99A" /><Circle cx={X(e[1])} cy={Y(e[0])} r="5" fill="#14181f" stroke="#fff" strokeWidth="2" /></Svg>;
    }
    let prev = 0;
    return <ScrollView contentContainerStyle={st.pad}><Text style={st.h1}>{fD(r.t)}{r.demo ? ' (démo)' : ''}</Text>
      <View style={st.card}>{route || <Text style={st.mu}>Pas de tracé</Text>}</View>
      <View style={st.card}><View style={{flexDirection: 'row'}}><Stat a={fK(r.dist) + ' km'} b="distance" /><Stat a={fT(r.dur)} b="durée" /></View><View style={{flexDirection: 'row'}}><Stat a={fP(r.dur / r.dist * 1000)} b="allure moyenne /km" /><Stat a={Math.round(r.dist / 1000 * 65) + ' kcal'} b="estimation" /></View></View>
      {r.spl.length > 0 && <View style={st.card}><Text style={st.mu}>Temps par km</Text>{r.spl.map((t, i) => {const x = t - prev; prev = t; return <View key={i} style={st.it}><Text style={st.tx}>Km {i + 1}</Text><Text style={st.sv}>{fP(x)} /km</Text></View>;})}</View>}
      <View style={{flexDirection: 'row', gap: 10}}><View style={{flex: 1}}><Btn s t="Retour" f={() => setView('hist')} /></View><View style={{flex: 1}}><Btn s t="Supprimer" f={() => {commit({...S, runs: S.runs.filter(x => x.id !== r.id)}); setView('hist');}} /></View></View></ScrollView>;
  };

  const page = {setup: <Setup />, home: <Home />, run: <Run />, hist: <Hist />, det: <Det />}[v];
  return <SafeAreaView style={st.root}><StatusBar barStyle="dark-content" backgroundColor={C.bg} />
    <View style={{flex: 1}}>{page}</View>
    {S.p && !R.on && <View style={st.nav}>{[['home', 'Accueil'], ['run', 'Courir'], ['hist', 'Historique']].map(([k, n]) => <TouchableOpacity key={k} style={{flex: 1, padding: 14, alignItems: 'center'}} onPress={() => setView(k)}><Text style={{color: v === k ? '#1677F2' : C.mu, fontWeight: '600'}}>{n}</Text></TouchableOpacity>)}</View>}
  </SafeAreaView>;
}

const makeStyles = C => StyleSheet.create({
  root: {flex:  1, backgroundColor: C.bg, paddingTop: StatusBar.currentHeight || 0},
  pad: {padding: 18, paddingBottom: 30},
  runPad: {paddingHorizontal: 20, paddingTop: 18, paddingBottom: 30},
  h1: {fontSize: 26, fontWeight: '800', color: C.tx, marginBottom: 16, letterSpacing: -0.5},
  card: {backgroundColor: C.card, borderColor: C.bd, borderWidth: 1, borderRadius: 20, padding: 18, marginBottom: 14, shadowColor:'#19365B', shadowOpacity:0.04, shadowRadius:12, shadowOffset:{width:0,height:5}, elevation:2},
  mu: {color: C.mu, fontSize: 14},
  tx: {color: C.tx, fontSize: 16},
  sv: {color: C.tx, fontSize: 20, fontWeight: '800'},
  big: {color: C.tx, fontSize: 40, fontWeight: '800', marginTop: 8},
  huge: {color: C.tx, fontSize: 64, fontWeight: '800'},
  tag: {alignSelf: 'flex-start', backgroundColor: '#E7F2FF', color: '#1677F2', borderRadius: 9, paddingHorizontal: 11, paddingVertical: 5, fontWeight: '700', marginTop: 8, overflow: 'hidden'},
  btn: {backgroundColor: '#1677F2', borderRadius: 14, padding: 16, alignItems: 'center'},
  btn2: {backgroundColor: '#EAF2FC'},
  bt: {color: '#fff', fontWeight: '800', fontSize: 16},
  lb: {color: C.tx, fontWeight: '700', marginTop: 16, marginBottom: 8},
  inp: {borderWidth: 1, borderColor: C.bd, borderRadius: 12, padding: 13, color: C.tx, fontSize: 16, backgroundColor:'#F8FBFF'},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  chip: {borderWidth: 1, borderColor: C.bd, borderRadius: 22, paddingVertical: 9, paddingHorizontal: 14, backgroundColor:'#FFFFFF'},
  chipOn: {backgroundColor: '#1677F2', borderColor: '#1677F2'},
  it: {flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 13, borderBottomWidth: 1, borderBottomColor: C.bd},
  nav: {flexDirection: 'row', backgroundColor: '#FFFFFF', borderTopWidth: 1, borderTopColor: '#E5EDF6', shadowColor:'#19365B', shadowOpacity:0.06, shadowRadius:10, elevation:8},

  sectionTitle: {fontSize:18, fontWeight:'900', color:'#172B4D', marginTop:8, marginBottom:11},
  homeWelcome: {backgroundColor:'#E1F2FF', borderRadius:24, padding:20, marginBottom:22, borderWidth:1, borderColor:'#D1E9FC'},
  homeGreeting: {fontSize:10, fontWeight:'900', letterSpacing:1.6, color:'#2878B8'},
  homeTitle: {fontSize:29, fontWeight:'900', color:'#153D66', marginTop:7},
  homeSubtitle: {fontSize:13, color:'#55738F', marginTop:5, marginBottom:18},
  coachStart: {backgroundColor:'#EAF4FF', borderRadius:12, padding:13, alignItems:'center', marginTop:2},
  coachStartText: {fontSize:13, color:'#1677F2', fontWeight:'800'},
  coachRest: {fontSize:13, color:'#12A58D', fontWeight:'800', marginTop:5},
  progressTrack: {height:9, backgroundColor:'#EAF0F7', borderRadius:8, overflow:'hidden', marginBottom:10},
  progressFill: {height:9, backgroundColor:'#19B99A', borderRadius:8},
  targetCard: {backgroundColor:'#EAF8F5', borderRadius:19, padding:17, marginBottom:15, flexDirection:'row', alignItems:'center'},
  targetEyebrow: {fontSize:10, color:'#5C8D83', fontWeight:'900', letterSpacing:1.2},
  targetTitle: {fontSize:22, color:'#246D60', fontWeight:'900', marginTop:5},
  targetCaption: {fontSize:12, color:'#5C8D83', marginTop:5},
  editTarget: {backgroundColor:'#FFFFFF', paddingHorizontal:13, paddingVertical:9, borderRadius:11},
  editTargetText: {fontSize:11, color:'#168F7C', fontWeight:'900'},
  latestDate: {fontSize:12, color:'#8292A5', fontWeight:'700'},
  latestDistance: {fontSize:27, color:'#172B4D', fontWeight:'900', marginTop:3},
  latestArrow: {fontSize:11, color:'#1677F2', fontWeight:'900'},
  latestStats: {flexDirection:'row', borderTopWidth:1, borderTopColor:'#EAF0F7', marginTop:15, paddingTop:14},
  latestStat: {flex:1},
  latestValue: {fontSize:17, color:'#172B4D', fontWeight:'900'},
  latestLabel: {fontSize:9, color:'#91A0B3', fontWeight:'800', letterSpacing:0.7, marginTop:4},
  latestFootnote: {fontSize:10, color:'#91A0B3', marginTop:12},
  runHeader: {flexDirection:'row', alignItems:'center', justifyContent:'space-between', marginBottom:30},
  brand: {fontSize:22, fontWeight:'900', letterSpacing:-0.8, color:'#172B4D'},
  eyebrow: {fontSize:10, fontWeight:'800', letterSpacing:1.8, color:'#8193AA', marginTop:4},
  avatar: {width:44, height:44, borderRadius:15, backgroundColor:'#E5F3FF', alignItems:'center', justifyContent:'center'},
  avatarText: {fontSize:22},
  runIntro: {marginBottom:22},
  runTitle: {fontSize:30, lineHeight:36, fontWeight:'900', letterSpacing:-1, color:'#172B4D'},
  runSubtitle: {fontSize:14, color:'#71839B', marginTop:6},
  runPanel: {backgroundColor:'#FFFFFF', borderRadius:26, padding:22, borderWidth:1, borderColor:'#E3ECF6', shadowColor:'#2A5B91', shadowOpacity:0.08, shadowRadius:18, shadowOffset:{width:0,height:8}, elevation:4},
  panelTop: {flexDirection:'row', alignItems:'center', justifyContent:'space-between', marginBottom:28},
  livePill: {flexDirection:'row', alignItems:'center', backgroundColor:'#EAF4FF', borderRadius:20, paddingHorizontal:11, paddingVertical:7},
  liveDot: {width:7, height:7, borderRadius:4, marginRight:7},
  liveText: {fontSize:10, fontWeight:'900', letterSpacing:1, color:'#2872C9'},
  gpsHint: {fontSize:11, color:'#8A9AAF', fontWeight:'600', maxWidth:'48%'},
  distanceLabel: {fontSize:11, fontWeight:'800', letterSpacing:2, color:'#8A9AAF'},
  distanceRow: {flexDirection:'row', alignItems:'baseline', marginTop:2},
  distanceValue: {fontSize:76, lineHeight:88, fontWeight:'900', letterSpacing:-3, color:'#1677F2', fontVariant:['tabular-nums']},
  distanceUnit: {fontSize:20, fontWeight:'700', color:'#71839B', marginLeft:9},
  metricDivider: {height:1, backgroundColor:'#EAF0F7', marginTop:18, marginBottom:18},
  runMetrics: {flexDirection:'row', alignItems:'center'},
  runMetric: {flex:1},
  metricSeparator: {width:1, height:38, backgroundColor:'#EAF0F7', marginHorizontal:16},
  metricLabel: {fontSize:10, fontWeight:'800', letterSpacing:1.3, color:'#91A0B3', marginBottom:7},
  metricValue: {fontSize:23, fontWeight:'800', color:'#172B4D', fontVariant:['tabular-nums']},
  runHelper: {fontSize:12, lineHeight:18, color:'#8A9AAF', marginTop:20},
  actions: {marginTop:20},
  startButton: {height:62, backgroundColor:'#1677F2', borderRadius:18, flexDirection:'row', alignItems:'center', justifyContent:'center', shadowColor:'#1677F2', shadowOpacity:0.22, shadowRadius:12, shadowOffset:{width:0,height:7}, elevation:5},
  startIcon: {color:'#FFFFFF', fontSize:16, marginRight:12},
  startButtonText: {color:'#FFFFFF', fontSize:16, fontWeight:'900', letterSpacing:1.5},
  demoButton: {alignItems:'center', paddingVertical:16},
  demoButtonText: {fontSize:14, color:'#1677F2', fontWeight:'800'},
  demoCaption: {fontSize:11, color:'#91A0B3', marginTop:4},
  controlRow: {flexDirection:'row', gap:12},
  pauseButton: {flex:1, height:58, borderRadius:16, backgroundColor:'#E8F2FF', alignItems:'center', justifyContent:'center'},
  pauseButtonText: {fontSize:14, fontWeight:'900', color:'#1677F2', letterSpacing:0.5},
  finishButton: {flex:1, height:58, borderRadius:16, backgroundColor:'#1677F2', alignItems:'center', justifyContent:'center'},
  finishButtonText: {fontSize:14, fontWeight:'900', color:'#FFFFFF', letterSpacing:0.8},
  tipCard: {flexDirection:'row', alignItems:'center', backgroundColor:'#EAF8F5', borderRadius:18, padding:15, marginTop:22},
  tipIcon: {width:42, height:42, borderRadius:14, backgroundColor:'#D4F2EA', alignItems:'center', justifyContent:'center', marginRight:12},
  tipTitle: {fontSize:13, fontWeight:'800', color:'#246D60'},
  tipText: {fontSize:11, color:'#5C8D83', marginTop:3},
});
