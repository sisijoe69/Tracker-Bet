import React, { useState, useEffect, useMemo } from 'react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts';
import { Plus, Target, Settings as SettingsIcon, List, Home, AlertCircle, Calendar } from 'lucide-react';
import {
  DEFAULT_DATA, SPORT_LEAGUES, BET_TYPES, MARKET_TYPES, SIGNALS, GRADES,
  fetchESPNGames, calcParlayOdds, calcProfit, oddsToImplied, formatOdds,
  localDateString, parseLocalDate, juiceCategory, calcCLV, gradeColor,
} from './utils.js';
import { StatCard, HistoryView, SettingsView, CalendarView, renderGames, PeriodFilter, AdvancedStats, BetTypeBreakdown, CLVCard, AnalyticsView } from './components.jsx';
import AuthScreen from './AuthScreen.jsx';
import ResetPasswordScreen from './ResetPasswordScreen.jsx';
import {
  supabase, signOut, loadUserData, updateProfile,
  insertBet as sbInsertBet, updateBet as sbUpdateBet,
  patchBetStatus, deleteBet as sbDeleteBet,
  migrateLocalStorageIfNeeded, friendlyError,
} from './supabase.js';
import { extractBetsFromImage } from './gemini.js';

export default function App() {
  const [session, setSession] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [data, setData] = useState(DEFAULT_DATA);
  const [dataLoading, setDataLoading] = useState(false);
  const [view, setView] = useState('dashboard');
  const [showAddBet, setShowAddBet] = useState(false);
  const [editingBet, setEditingBet] = useState(null);
  const [addBetDate, setAddBetDate] = useState(null);
  const [period, setPeriod] = useState('all');

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setAuthReady(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === 'PASSWORD_RECOVERY') setRecoveryMode(true);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session?.user) { setData(DEFAULT_DATA); return; }
    let cancelled = false;
    (async () => {
      setDataLoading(true);
      try {
        const result = await migrateLocalStorageIfNeeded(session.user.id);
        if (result.migrated > 0) {
          alert(`${result.migrated} pari${result.migrated > 1 ? 's' : ''} importé${result.migrated > 1 ? 's' : ''} depuis ton appareil.`);
        }
        const fresh = await loadUserData(session.user.id);
        if (!cancelled) setData(fresh);
      } catch (e) {
        console.error(e);
        if (!cancelled) alert('Erreur de chargement : ' + friendlyError(e));
      } finally {
        if (!cancelled) setDataLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [session?.user?.id]);

  const reload = async () => {
    if (!session?.user) return;
    try {
      const fresh = await loadUserData(session.user.id);
      setData(fresh);
    } catch (e) { console.error(e); }
  };

  const filteredBets = useMemo(() => {
    if (period === 'all') return data.bets;
    const days = { '7d': 7, '30d': 30, '90d': 90 }[period];
    if (!days) return data.bets;
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    cutoff.setHours(0, 0, 0, 0);
    return data.bets.filter(b => parseLocalDate(b.date) >= cutoff);
  }, [data.bets, period]);

  const allTimeProfit = useMemo(
    () => data.bets.reduce((s, b) => s + calcProfit(b.stake, b.odds, b.status), 0),
    [data.bets]
  );

  const stats = useMemo(() => {
    const { settings } = data;
    const bets = filteredBets;
    const bankroll = settings.initialBankroll + allTimeProfit;
    const unitBase = settings.rollingUnit ? bankroll : settings.initialBankroll;
    const unitSize = (unitBase * settings.unitSizePercent) / 100;
    const settled = bets.filter(b => b.status === 'won' || b.status === 'lost');
    const wins = bets.filter(b => b.status === 'won').length;
    const losses = bets.filter(b => b.status === 'lost').length;
    const pushes = bets.filter(b => b.status === 'push' || b.status === 'void').length;
    const pending = bets.filter(b => b.status === 'pending').length;
    const totalStaked = settled.reduce((s, b) => s + Number(b.stake || 0), 0);
    const periodProfit = bets.reduce((s, b) => s + calcProfit(b.stake, b.odds, b.status), 0);
    const roi = totalStaked > 0 ? (periodProfit / totalStaked) * 100 : 0;
    const winRate = wins + losses > 0 ? (wins / (wins + losses)) * 100 : 0;
    const unitsUp = unitSize > 0 ? periodProfit / unitSize : 0;
    return { bankroll, totalProfit: periodProfit, roi, winRate, wins, losses, pushes, pending, totalStaked, unitSize, unitsUp };
  }, [data.settings, filteredBets, allTimeProfit]);

  const chartData = useMemo(() => {
    const sorted = [...filteredBets]
      .filter(b => b.status !== 'pending')
      .sort((a, b) => parseLocalDate(a.date) - parseLocalDate(b.date));
    let running = data.settings.initialBankroll;
    const points = [{ date: 'Départ', bankroll: running, idx: 0 }];
    sorted.forEach((b, i) => {
      running += calcProfit(b.stake, b.odds, b.status);
      points.push({
        date: parseLocalDate(b.date).toLocaleDateString('fr-CA', { month: 'short', day: 'numeric' }),
        bankroll: Math.round(running * 100) / 100,
        idx: i + 1,
      });
    });
    return points;
  }, [filteredBets, data.settings.initialBankroll]);

  const sportStats = useMemo(() => {
    const groups = {};
    filteredBets.forEach(b => {
      if (b.status === 'pending') return;
      if (!groups[b.sport]) groups[b.sport] = { sport: b.sport, profit: 0, count: 0, wins: 0, losses: 0 };
      groups[b.sport].profit += calcProfit(b.stake, b.odds, b.status);
      groups[b.sport].count++;
      if (b.status === 'won') groups[b.sport].wins++;
      if (b.status === 'lost') groups[b.sport].losses++;
    });
    return Object.values(groups).sort((a, b) => b.profit - a.profit);
  }, [filteredBets]);

  const addBet = async (bet, opts = {}) => {
    if (!session?.user) return;
    if (!opts.keepOpen) setShowAddBet(false);
    try {
      if (editingBet) {
        const updated = await sbUpdateBet(session.user.id, editingBet.id, bet);
        setData(prev => ({ ...prev, bets: prev.bets.map(b => b.id === editingBet.id ? updated : b) }));
        setEditingBet(null);
      } else {
        const created = await sbInsertBet(session.user.id, bet);
        setData(prev => ({ ...prev, bets: [created, ...prev.bets] }));
      }
    } catch (e) {
      alert('Erreur sauvegarde : ' + friendlyError(e));
      reload();
    }
  };

  const addBetsBulk = async (bets) => {
    if (!session?.user || !bets.length) return { ok: 0, fail: 0 };
    let ok = 0, fail = 0;
    const created = [];
    for (const b of bets) {
      try {
        const c = await sbInsertBet(session.user.id, b);
        created.push(c);
        ok++;
      } catch (e) {
        console.error('Bulk insert error', e);
        fail++;
      }
    }
    if (created.length) {
      setData(prev => ({ ...prev, bets: [...created.reverse(), ...prev.bets] }));
    }
    return { ok, fail };
  };

  const updateBetStatus = async (id, status) => {
    if (!session?.user) return;
    const prevBets = data.bets;
    setData(prev => ({ ...prev, bets: prev.bets.map(b => b.id === id ? { ...b, status } : b) }));
    try {
      await patchBetStatus(session.user.id, id, status);
    } catch (e) {
      alert('Erreur statut : ' + friendlyError(e));
      setData(prev => ({ ...prev, bets: prevBets }));
    }
  };

  const deleteBet = async (id) => {
    if (!session?.user) return;
    const prevBets = data.bets;
    setData(prev => ({ ...prev, bets: prev.bets.filter(b => b.id !== id) }));
    try {
      await sbDeleteBet(session.user.id, id);
    } catch (e) {
      alert('Erreur suppression : ' + friendlyError(e));
      setData(prev => ({ ...prev, bets: prevBets }));
    }
  };

  const updateSettings = async (settings) => {
    if (!session?.user) return;
    setData(prev => ({ ...prev, settings: { ...prev.settings, ...settings } }));
    try {
      await updateProfile(session.user.id, { ...data.settings, ...settings });
    } catch (e) {
      alert('Erreur réglages : ' + friendlyError(e));
      reload();
    }
  };

  const resetAll = async () => {
    if (!session?.user) return;
    if (!confirm('Effacer TOUS tes paris? Cette action est irréversible.')) return;
    try {
      const { error } = await supabase.from('bets').delete().eq('user_id', session.user.id);
      if (error) throw error;
      setData(prev => ({ ...prev, bets: [] }));
    } catch (e) {
      alert('Erreur : ' + friendlyError(e));
    }
  };

  const exportData = () => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bet-tracker-${localDateString()}.json`;
    a.click();
  };

  const importData = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const imported = JSON.parse(event.target.result);
        if (!imported.settings || !Array.isArray(imported.bets)) { alert('Fichier invalide.'); return; }
        if (!confirm(`Importer ${imported.bets.length} paris dans ton compte (en plus des existants)?`)) return;
        for (const b of imported.bets) {
          try { await sbInsertBet(session.user.id, b); } catch (err) { console.error(err); }
        }
        await reload();
        alert('Import terminé.');
      } catch (err) {
        alert('Erreur de lecture du fichier.');
      }
    };
    reader.readAsText(file);
  };

  const handleLogout = async () => {
    if (!confirm('Se déconnecter ?')) return;
    await signOut();
  };

  if (!authReady) {
    return <div style={{ minHeight: '100vh', background: '#0A0A0B', color: '#71717A', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13 }}>⟳ Chargement...</div>;
  }
  if (recoveryMode && session) {
    return <ResetPasswordScreen onDone={() => { setRecoveryMode(false); alert('Mot de passe mis à jour. Tu es connecté.'); }} />;
  }
  if (!session) return <AuthScreen />;

  const c = data.settings.currency;

  return (
    <div style={{ minHeight: '100vh', background: '#0A0A0B', color: '#FAFAF9', paddingBottom: 100 }}>
      <div style={{ padding: '32px 20px 16px', borderBottom: '1px solid #1A1A1E' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4 }}>
          <div>
            <div style={{ fontSize: 10, color: '#71717A', letterSpacing: '0.2em', textTransform: 'uppercase', marginBottom: 4 }}>
              Bankroll Actuel
            </div>
            <div className="serif" style={{ fontSize: 42, lineHeight: 1, color: '#FAFAF9' }}>
              {stats.bankroll.toFixed(2)} <span style={{ fontSize: 18, color: '#71717A' }}>{c}</span>
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div className="mono" style={{
              fontSize: 16, fontWeight: 600,
              color: stats.totalProfit >= 0 ? '#4ADE80' : '#F87171',
            }}>
              {stats.totalProfit >= 0 ? '+' : ''}{stats.totalProfit.toFixed(2)}
            </div>
            <div style={{ fontSize: 11, color: '#71717A', marginTop: 2 }}>
              {stats.unitsUp >= 0 ? '+' : ''}{stats.unitsUp.toFixed(2)} unités
            </div>
          </div>
        </div>
      </div>

      <div style={{ padding: '20px', maxWidth: 700, margin: '0 auto' }}>
        {view === 'dashboard' && (
          <div className="fade-in">
            <PeriodFilter period={period} onChange={setPeriod} />

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12, marginBottom: 20 }}>
              <StatCard label={`P&L ${period === 'all' ? 'Total' : period}`} value={`${stats.totalProfit >= 0 ? '+' : ''}${stats.totalProfit.toFixed(2)}`} accent={stats.totalProfit >= 0 ? 'green' : 'red'} />
              <StatCard label="ROI" value={`${stats.roi.toFixed(2)}%`} accent={stats.roi >= 0 ? 'green' : 'red'} />
              <StatCard label="Win Rate" value={`${stats.winRate.toFixed(1)}%`} accent={stats.winRate >= 52.4 ? 'green' : 'neutral'} />
              <StatCard label="Record" value={`${stats.wins}-${stats.losses}${stats.pushes ? `-${stats.pushes}` : ''}`} accent="neutral" />
            </div>

            {chartData.length > 1 && (
              <div className="card" style={{ padding: 20, marginBottom: 20 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                  <h3 className="serif" style={{ margin: 0, fontSize: 22 }}>Évolution</h3>
                  <span style={{ fontSize: 11, color: '#71717A', letterSpacing: '0.1em', textTransform: 'uppercase' }}>Bankroll</span>
                </div>
                <ResponsiveContainer width="100%" height={180}>
                  <LineChart data={chartData} margin={{ top: 5, right: 5, left: 0, bottom: 5 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1F1F22" vertical={false} />
                    <XAxis dataKey="date" stroke="#52525B" style={{ fontSize: 10 }} tickLine={false} axisLine={false} />
                    <YAxis stroke="#52525B" style={{ fontSize: 10 }} tickLine={false} axisLine={false} width={50} domain={['auto', 'auto']} />
                    <Tooltip
                      contentStyle={{ background: '#141416', border: '1px solid #2A2A2F', borderRadius: 8, fontSize: 12 }}
                      labelStyle={{ color: '#A1A1AA' }}
                      formatter={(v) => [`${v} ${c}`, 'Bankroll']}
                    />
                    <ReferenceLine y={data.settings.initialBankroll} stroke="#52525B" strokeDasharray="4 4" label={{ value: 'Break-even', position: 'insideTopLeft', fill: '#71717A', fontSize: 10 }} />
                    <Line type="monotone" dataKey="bankroll" stroke="#D4A574" strokeWidth={2} dot={{ fill: '#D4A574', r: 3 }} activeDot={{ r: 5 }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            )}

            <CLVCard bets={filteredBets} />
            <AdvancedStats bets={filteredBets} currency={c} />
            <BetTypeBreakdown bets={filteredBets} currency={c} />

            <button
              onClick={() => setView('analytics')}
              className="btn-primary"
              style={{ width: '100%', justifyContent: 'center', padding: 14, marginBottom: 20, fontSize: 14 }}
            >
              📊 Voir les Analytics détaillés
            </button>

            {sportStats.length > 0 && (
              <div className="card" style={{ padding: 20, marginBottom: 20 }}>
                <h3 className="serif" style={{ margin: '0 0 16px 0', fontSize: 22 }}>Performance par Sport</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {sportStats.map(s => (
                    <div key={s.sport} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderBottom: '1px solid #1F1F22' }}>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 14 }}>{s.sport}</div>
                        <div style={{ fontSize: 11, color: '#71717A', marginTop: 2 }}>{s.wins}W - {s.losses}L · {s.count} paris</div>
                      </div>
                      <div className="mono" style={{ fontSize: 14, fontWeight: 600, color: s.profit >= 0 ? '#4ADE80' : '#F87171' }}>
                        {s.profit >= 0 ? '+' : ''}{s.profit.toFixed(2)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="card" style={{ padding: 16, marginBottom: 20, borderLeft: '3px solid #D4A574' }}>
              <div style={{ display: 'flex', gap: 12 }}>
                <AlertCircle size={16} style={{ color: '#D4A574', flexShrink: 0, marginTop: 2 }} />
                <div style={{ fontSize: 13, color: '#A1A1AA', lineHeight: 1.5 }}>
                  <strong style={{ color: '#FAFAF9' }}>Break-even à -110 :</strong> 52,4% de win rate. Les pros visent 55%+.
                  Unité actuelle : <span className="mono" style={{ color: '#D4A574' }}>{stats.unitSize.toFixed(2)} {c}</span>
                </div>
              </div>
            </div>

            {data.bets.length === 0 && (
              <div style={{ textAlign: 'center', padding: '40px 20px', color: '#71717A' }}>
                <Target size={40} style={{ opacity: 0.3, marginBottom: 12 }} />
                <p style={{ margin: 0, fontSize: 14 }}>Aucun pari encore enregistré.</p>
                <p style={{ fontSize: 12, marginTop: 8 }}>Ajoute ton premier pari pour commencer le tracking.</p>
              </div>
            )}
          </div>
        )}

        {view === 'analytics' && (
          <AnalyticsView
            bets={data.bets}
            currency={c}
            currentBankroll={stats.bankroll}
            unitSize={stats.unitSize}
            onBack={() => setView('dashboard')}
          />
        )}

        {view === 'history' && (
          <HistoryView bets={data.bets} currency={c} onUpdate={updateBetStatus} onDelete={deleteBet} onEdit={(bet) => { setEditingBet(bet); setShowAddBet(true); }} />
        )}

        {view === 'calendar' && (
          <CalendarView
            bets={data.bets}
            currency={c}
            onUpdate={updateBetStatus}
            onDelete={deleteBet}
            onEdit={(bet) => { setEditingBet(bet); setShowAddBet(true); }}
            onAddBet={(date) => { setAddBetDate(date); setShowAddBet(true); }}
          />
        )}

        {view === 'settings' && (
          <SettingsView
            data={data}
            displayName={data.settings.displayName || session.user.email}
            currentBankroll={stats.bankroll}
            onUpdate={updateSettings}
            onReset={resetAll}
            onExport={exportData}
            onImport={importData}
            onLogout={handleLogout}
          />
        )}
      </div>

      <button
        onClick={() => setShowAddBet(true)}
        style={{
          position: 'fixed', bottom: 90, right: 20, zIndex: 50,
          background: '#D4A574', color: '#0A0A0B', border: 'none',
          width: 56, height: 56, borderRadius: '50%', cursor: 'pointer',
          boxShadow: '0 10px 30px rgba(212, 165, 116, 0.3)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}
      >
        <Plus size={24} strokeWidth={2.5} />
      </button>

      <div style={{
        position: 'fixed', bottom: 0, left: 0, right: 0,
        background: 'rgba(10, 10, 11, 0.95)', backdropFilter: 'blur(20px)',
        borderTop: '1px solid #222226', padding: '8px 12px',
        paddingBottom: 'max(8px, env(safe-area-inset-bottom))',
        display: 'flex', justifyContent: 'space-around', zIndex: 40,
      }}>
        <div className={`nav-item ${view === 'dashboard' ? 'active' : ''}`} onClick={() => setView('dashboard')}>
          <Home size={20} />
          <span>Tableau</span>
        </div>
        <div className={`nav-item ${view === 'history' ? 'active' : ''}`} onClick={() => setView('history')}>
          <List size={20} />
          <span>Historique</span>
        </div>
        <div className={`nav-item ${view === 'calendar' ? 'active' : ''}`} onClick={() => setView('calendar')}>
          <Calendar size={20} />
          <span>Calendrier</span>
        </div>
        <div className={`nav-item ${view === 'settings' ? 'active' : ''}`} onClick={() => setView('settings')}>
          <SettingsIcon size={20} />
          <span>Réglages</span>
        </div>
      </div>

      {showAddBet && (
        <AddBetModal
          onAdd={addBet}
          onBulkAdd={addBetsBulk}
          onClose={() => { setShowAddBet(false); setEditingBet(null); setAddBetDate(null); }}
          unitSize={stats.unitSize}
          currency={c}
          editingBet={editingBet}
          defaultDate={addBetDate}
          geminiApiKey={data.settings.geminiApiKey || ''}
        />
      )}
    </div>
  );
}

function AddBetModal({ onAdd, onBulkAdd, onClose, unitSize, currency, editingBet, defaultDate, geminiApiKey }) {
  const [mode, setMode] = useState('single');
  const [form, setForm] = useState(() => {
    if (editingBet) {
      return {
        date: editingBet.date,
        sport: editingBet.sport,
        match: editingBet.match || '',
        description: editingBet.description || '',
        betType: editingBet.betType || 'Moneyline',
        odds: String(editingBet.odds || ''),
        stake: String(editingBet.stake || unitSize.toFixed(2)),
        status: editingBet.status || 'pending',
        notes: editingBet.notes || '',
        legs: editingBet.legs || [],
        closingOdds: editingBet.closingOdds == null ? '' : String(editingBet.closingOdds),
        marketType: editingBet.marketType || '',
        signals: Array.isArray(editingBet.signals) ? editingBet.signals : [],
        grade: editingBet.grade || '',
      };
    }
    return {
      date: defaultDate || localDateString(),
      sport: 'MLB',
      match: '',
      description: '',
      betType: 'Moneyline',
      odds: '',
      stake: unitSize.toFixed(2),
      status: 'pending',
      notes: '',
      legs: [],
      closingOdds: '',
      marketType: '',
      signals: [],
      grade: '',
    };
  });

  const [games, setGames] = useState([]);
  const [loadingGames, setLoadingGames] = useState(false);
  const [gamesError, setGamesError] = useState(null);
  const [showGamesList, setShowGamesList] = useState(false);

  const isParlay = form.betType === 'Parlay';
  const parlayOdds = isParlay ? calcParlayOdds(form.legs) : 0;
  const effectiveOdds = isParlay ? parlayOdds : form.odds;
  const pot = calcProfit(form.stake, effectiveOdds, 'won');
  const imp = oddsToImplied(effectiveOdds);

  const addLeg = () => {
    setForm(f => ({
      ...f,
      legs: [...f.legs, { sport: 'MLB', match: '', description: '', odds: '' }],
    }));
  };

  const updateLeg = (i, field, val) => {
    setForm(f => {
      const legs = [...f.legs];
      legs[i] = { ...legs[i], [field]: val };
      return { ...f, legs };
    });
  };

  const removeLeg = (i) => {
    setForm(f => ({ ...f, legs: f.legs.filter((_, idx) => idx !== i) }));
  };

  useEffect(() => {
    setGames([]); setShowGamesList(false); setGamesError(null);
  }, [form.sport, form.date]);

  const loadGames = async () => {
    setLoadingGames(true); setGamesError(null);
    const { games: g, error } = await fetchESPNGames(form.sport, form.date);
    setGames(g); setGamesError(error); setShowGamesList(true); setLoadingGames(false);
  };

  const liveCLV = !isParlay ? calcCLV(form.odds, form.closingOdds) : null;

  const toggleSignal = (k) => {
    setForm(f => ({
      ...f,
      signals: f.signals.includes(k) ? f.signals.filter(s => s !== k) : [...f.signals, k],
    }));
  };

  const buildBet = () => {
    if (isParlay) {
      const autoDesc = form.legs.map(l => l.description).join(' + ');
      return {
        ...form,
        sport: 'Parlay',
        match: `Parlay ${form.legs.length} jambes`,
        description: autoDesc,
        odds: Number(parlayOdds),
        stake: Number(form.stake),
        legs: form.legs,
        closingOdds: form.closingOdds === '' ? null : Number(form.closingOdds),
      };
    }
    return {
      ...form,
      stake: Number(form.stake),
      odds: Number(form.odds),
      legs: [],
      closingOdds: form.closingOdds === '' ? null : Number(form.closingOdds),
    };
  };

  const validate = () => {
    if (isParlay) {
      if (form.legs.length < 2) { alert('Un parlay nécessite au moins 2 jambes.'); return false; }
      if (form.legs.some(l => !l.odds || !l.description)) { alert('Remplis toutes les jambes.'); return false; }
      if (!form.stake) { alert('Entre une mise.'); return false; }
      return true;
    }
    if (!form.description || !form.odds || !form.stake) { alert('Remplis les champs requis.'); return false; }
    return true;
  };

  const handleSubmit = () => {
    if (!validate()) return;
    onAdd(buildBet());
  };

  const handleSubmitAndContinue = () => {
    if (!validate()) return;
    onAdd(buildBet(), { keepOpen: true });
    // Reset only per-bet fields, keep sticky context
    setForm(f => ({
      ...f,
      match: '',
      description: '',
      odds: '',
      closingOdds: '',
      signals: [],
      notes: '',
      status: 'pending',
      legs: isParlay ? [{ sport: 'MLB', match: '', description: '', odds: '' }, { sport: 'MLB', match: '', description: '', odds: '' }] : [],
    }));
    setGames([]); setShowGamesList(false); setGamesError(null);
  };

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.7)', backdropFilter: 'blur(4px)', zIndex: 100, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
      <div onClick={e => e.stopPropagation()} className="fade-in" style={{ background: '#141416', borderTop: '1px solid #2A2A2F', width: '100%', maxWidth: 600, maxHeight: '92vh', overflowY: 'auto', borderRadius: '20px 20px 0 0', padding: 24, paddingBottom: 'max(24px,env(safe-area-inset-bottom))' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <h2 className="serif" style={{ fontSize: 26 }}>{editingBet ? '✏️ Modifier' : mode === 'bulk' ? '📥 Import en masse' : isParlay ? '🎯 Parlay' : 'Nouveau Pari'}</h2>
          <button onClick={onClose} style={{ background: 'transparent', border: 'none', color: '#71717A', cursor: 'pointer', fontSize: 20 }}>✕</button>
        </div>

        {!editingBet && (
          <div style={{ display: 'flex', gap: 4, marginBottom: 16, padding: 4, background: '#0A0A0B', border: '1px solid #222226', borderRadius: 10 }}>
            {[
              { k: 'single', l: '✏️ Saisie' },
              { k: 'bulk', l: '📥 Texte' },
              { k: 'photo', l: '📷 Photo' },
            ].map(t => (
              <button key={t.k} onClick={() => setMode(t.k)} style={{
                flex: 1, padding: '8px 4px', borderRadius: 6, fontSize: 11,
                background: mode === t.k ? '#D4A574' : 'transparent',
                color: mode === t.k ? '#0A0A0B' : '#A1A1AA',
                border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontWeight: 600,
              }}>{t.l}</button>
            ))}
          </div>
        )}

        {mode === 'bulk' && !editingBet ? (
          <BulkImportSection
            defaultDate={defaultDate}
            currency={currency}
            unitSize={unitSize}
            onBulkAdd={onBulkAdd}
            onClose={onClose}
          />
        ) : mode === 'photo' && !editingBet ? (
          <PhotoImportSection
            defaultDate={defaultDate}
            currency={currency}
            geminiApiKey={geminiApiKey}
            onBulkAdd={onBulkAdd}
            onClose={onClose}
          />
        ) : (

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div><label className="label">Date</label><input type="date" className="input" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} /></div>
            <div>
              <label className="label">Type de pari</label>
              <select className="input" value={form.betType} onChange={e => setForm({ ...form, betType: e.target.value, legs: e.target.value === 'Parlay' ? (form.legs.length < 2 ? [{ sport: 'MLB', match: '', description: '', odds: '' }, { sport: 'MLB', match: '', description: '', odds: '' }] : form.legs) : form.legs })}>
                {BET_TYPES.map(t => <option key={t} value={t}>{t === 'Parlay' ? '🎯 Parlay' : t}</option>)}
              </select>
            </div>
          </div>

          {isParlay ? (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <label className="label" style={{ marginBottom: 0 }}>Jambes du parlay ({form.legs.length})</label>
                {form.legs.length < 8 && (
                  <button onClick={addLeg} style={{ background: 'transparent', border: 'none', color: '#D4A574', fontSize: 11, cursor: 'pointer', fontFamily: 'inherit', textTransform: 'uppercase', letterSpacing: '.1em', fontWeight: 700 }}>
                    + Ajouter jambe
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {form.legs.map((leg, i) => (
                  <div key={i} style={{ background: '#0A0A0B', border: '1px solid #2A2A2F', borderRadius: 10, padding: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <span style={{ fontSize: 12, color: '#D4A574', fontWeight: 700 }}>Jambe {i + 1}</span>
                      {form.legs.length > 2 && (
                        <button onClick={() => removeLeg(i)} style={{ background: 'transparent', border: 'none', color: '#71717A', cursor: 'pointer', fontSize: 14 }}>✕</button>
                      )}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
                      <div>
                        <label className="label">Sport</label>
                        <select className="input" value={leg.sport} onChange={e => updateLeg(i, 'sport', e.target.value)} style={{ fontSize: 12 }}>
                          {SPORT_LEAGUES.map(s => <option key={s.label} value={s.label}>{s.emoji} {s.label}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="label">Cote (US) *</label>
                        <input className="input mono" type="number" placeholder="-127" value={leg.odds} onChange={e => updateLeg(i, 'odds', e.target.value)} style={{ fontSize: 12 }} />
                      </div>
                    </div>
                    <div style={{ marginBottom: 8 }}>
                      <label className="label">Match</label>
                      <input className="input" placeholder="ex: Cubs vs Phillies" value={leg.match} onChange={e => updateLeg(i, 'match', e.target.value)} style={{ fontSize: 12 }} />
                    </div>
                    <div>
                      <label className="label">Sélection *</label>
                      <input className="input" placeholder="ex: Cubs ML, Under 7" value={leg.description} onChange={e => updateLeg(i, 'description', e.target.value)} style={{ fontSize: 12 }} />
                    </div>
                  </div>
                ))}
              </div>

              {form.legs.length >= 2 && form.legs.every(l => l.odds) && (
                <div className="card-elevated" style={{ padding: 14, marginTop: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
                    <span style={{ color: '#71717A' }}>Cote parlay estimée</span>
                    <span className="mono" style={{ color: '#D4A574', fontWeight: 700, fontSize: 16 }}>{formatOdds(parlayOdds)}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 6 }}>
                    <span style={{ color: '#71717A' }}>Gain potentiel</span>
                    <span className="mono" style={{ color: '#4ADE80', fontWeight: 700 }}>+{pot.toFixed(2)} {currency}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                    <span style={{ color: '#71717A' }}>Prob. implicite</span>
                    <span className="mono" style={{ color: '#A1A1AA' }}>{(imp * 100).toFixed(1)}%</span>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div><label className="label">Sport</label>
                  <select className="input" value={form.sport} onChange={e => setForm({ ...form, sport: e.target.value })}>
                    {SPORT_LEAGUES.map(s => <option key={s.label} value={s.label}>{s.emoji} {s.label}</option>)}
                  </select>
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                  {SPORT_LEAGUES.find(s => s.label === form.sport)?.path && (
                    <div style={{ width: '100%' }}>
                      <label className="label">ESPN</label>
                      <button type="button" onClick={loadGames} disabled={loadingGames} style={{ background: '#1C1C1F', border: '1px solid #2A2A2F', color: '#D4A574', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', fontWeight: 700, borderRadius: 8, padding: '10px 12px', width: '100%' }}>
                        {loadingGames ? '⟳ ...' : '📡 Charger'}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <label className="label">Match</label>
                <input className="input" placeholder="ex: NYY @ BOS" value={form.match} onChange={e => setForm({ ...form, match: e.target.value })} />
                {showGamesList && renderGames(games, gamesError, form, setForm, setShowGamesList)}
              </div>

              <div><label className="label">Description *</label><input className="input" placeholder="ex: Red Sox ML, Under 8.5" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div><label className="label">Cote (US) *</label><input className="input mono" type="number" placeholder="-110 ou +150" value={form.odds} onChange={e => setForm({ ...form, odds: e.target.value })} /></div>
                <div><label className="label">Mise ({currency}) *</label><input className="input mono" type="number" step="0.01" value={form.stake} onChange={e => setForm({ ...form, stake: e.target.value })} /></div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  <label className="label">Type de marché</label>
                  <select className="input" value={form.marketType} onChange={e => setForm({ ...form, marketType: e.target.value })}>
                    <option value="">—</option>
                    {MARKET_TYPES.map(m => <option key={m.k} value={m.k}>{m.l}</option>)}
                  </select>
                </div>
                <div>
                  <label className="label">Cote closing</label>
                  <input className="input mono" type="number" placeholder="ex: -125" value={form.closingOdds} onChange={e => setForm({ ...form, closingOdds: e.target.value })} />
                  {liveCLV != null && (
                    <div className="mono" style={{ fontSize: 11, marginTop: 4, color: liveCLV >= 2 ? '#4ADE80' : liveCLV >= 0 ? '#A1A1AA' : '#F87171', fontWeight: 700 }}>
                      CLV {liveCLV >= 0 ? '+' : ''}{liveCLV.toFixed(1)}% {liveCLV >= 2 ? '✅' : liveCLV <= -1 ? '⚠️' : ''}
                    </div>
                  )}
                </div>
              </div>

              <div>
                <label className="label">Signaux activés</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {SIGNALS.map(s => {
                    const on = form.signals.includes(s.k);
                    return (
                      <button
                        key={s.k}
                        type="button"
                        onClick={() => toggleSignal(s.k)}
                        style={{
                          padding: '6px 10px', borderRadius: 16, fontSize: 11, cursor: 'pointer',
                          background: on ? '#D4A574' : 'transparent',
                          color: on ? '#0A0A0B' : '#A1A1AA',
                          border: `1px solid ${on ? '#D4A574' : '#2A2A2F'}`,
                          fontFamily: 'JetBrains Mono, monospace', fontWeight: 600,
                          transition: 'all .12s',
                        }}
                      >{s.l}</button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="label">Note du pari (style Action Network)</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {GRADES.map(g => {
                    const on = form.grade === g;
                    const color = gradeColor(g);
                    return (
                      <button
                        key={g}
                        type="button"
                        onClick={() => setForm(f => ({ ...f, grade: f.grade === g ? '' : g }))}
                        style={{
                          padding: '8px 14px', borderRadius: 8, fontSize: 13, cursor: 'pointer',
                          background: on ? color : 'transparent',
                          color: on ? '#0A0A0B' : color,
                          border: `1px solid ${color}`,
                          fontFamily: 'JetBrains Mono, monospace', fontWeight: 700,
                          transition: 'all .12s', minWidth: 48,
                        }}
                      >{g}</button>
                    );
                  })}
                </div>
              </div>

              {form.odds && form.stake && (
                <div className="card-elevated" style={{ padding: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 6 }}><span style={{ color: '#71717A' }}>Gain potentiel</span><span className="mono" style={{ color: '#4ADE80', fontWeight: 700 }}>+{pot.toFixed(2)} {currency}</span></div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 6 }}><span style={{ color: '#71717A' }}>Prob. implicite</span><span className="mono" style={{ color: '#A1A1AA' }}>{(imp * 100).toFixed(1)}%</span></div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}><span style={{ color: '#71717A' }}>En unités</span><span className="mono" style={{ color: '#A1A1AA' }}>{(Number(form.stake) / unitSize).toFixed(2)}u</span></div>
                </div>
              )}
            </>
          )}

          {isParlay && (
            <div>
              <label className="label">Mise ({currency}) *</label>
              <input className="input mono" type="number" step="0.01" placeholder="20.00" value={form.stake} onChange={e => setForm({ ...form, stake: e.target.value })} />
            </div>
          )}

          <div><label className="label">Notes</label><textarea className="input" rows={2} placeholder="Raisonnement, contexte..." value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} style={{ resize: 'vertical', fontFamily: 'inherit' }} /></div>

          <div>
            <label className="label">Statut</label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 6 }}>
              {[{ k: 'pending', l: 'Attente' }, { k: 'won', l: 'Gagné' }, { k: 'lost', l: 'Perdu' }, { k: 'push', l: 'Push' }].map(s => (
                <button key={s.k} onClick={() => setForm({ ...form, status: s.k })} style={{ padding: 8, borderRadius: 6, fontSize: 12, cursor: 'pointer', background: form.status === s.k ? '#D4A574' : 'transparent', color: form.status === s.k ? '#0A0A0B' : '#A1A1AA', border: `1px solid ${form.status === s.k ? '#D4A574' : '#2A2A2F'}`, fontFamily: 'inherit', fontWeight: 600 }}>
                  {s.l}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: editingBet ? 'row' : 'column', gap: 8, marginTop: 8 }}>
            <button onClick={handleSubmit} className="btn-primary" style={{ padding: 14, fontSize: 15, flex: 1, justifyContent: 'center' }}>
              {editingBet ? '💾 Sauvegarder' : isParlay ? '🎯 Enregistrer le parlay' : '✅ Enregistrer'}
            </button>
            {!editingBet && (
              <button onClick={handleSubmitAndContinue} className="btn-ghost" style={{ padding: 14, fontSize: 14, justifyContent: 'center', borderColor: '#D4A574', color: '#D4A574' }}>
                ✅ Enregistrer + autre pari
              </button>
            )}
          </div>
        </div>
        )}
      </div>
    </div>
  );
}

function BulkImportSection({ defaultDate, currency, unitSize, onBulkAdd, onClose }) {
  const [bulkDate, setBulkDate] = useState(defaultDate || localDateString());
  const [defaultStake, setDefaultStake] = useState(unitSize.toFixed(2));
  const [text, setText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const parsed = useMemo(() => {
    const lines = text.split('\n').map(l => l.replace(/\r$/, '').trim()).filter(Boolean);
    const sportLabels = new Set(SPORT_LEAGUES.map(s => s.label));
    const validGrades = new Set(GRADES);
    return lines.map((line, i) => {
      const parts = line.split('|').map(p => p.trim());
      if (parts.length < 4) return { i, line, error: 'Au moins 4 champs requis : SPORT | MATCH | DESC | COTE' };
      const [sport, match, description, oddsStr, stakeStr, gradeStr] = parts;
      if (!sportLabels.has(sport)) return { i, line, error: `Sport inconnu : "${sport}"` };
      if (!description) return { i, line, error: 'Description manquante' };
      const odds = Number(oddsStr);
      if (!odds || isNaN(odds)) return { i, line, error: `Cote invalide : "${oddsStr}"` };
      const stakeRaw = stakeStr || defaultStake;
      const stake = Number(stakeRaw);
      if (!stake || stake <= 0 || isNaN(stake)) return { i, line, error: `Mise invalide : "${stakeRaw}"` };
      const grade = gradeStr && validGrades.has(gradeStr) ? gradeStr : null;
      return {
        i,
        bet: {
          date: bulkDate,
          sport,
          match: match || '',
          description,
          betType: 'Moneyline',
          odds,
          stake,
          status: 'pending',
          notes: '',
          legs: [],
          closingOdds: null,
          marketType: null,
          signals: [],
          grade,
        },
      };
    });
  }, [text, bulkDate, defaultStake]);

  const validBets = parsed.filter(p => p.bet);
  const errors = parsed.filter(p => p.error);

  const handleImport = async () => {
    if (validBets.length === 0) { alert('Aucun pari valide à importer.'); return; }
    if (errors.length > 0 && !confirm(`${errors.length} ligne(s) avec erreur seront ignorées. Importer les ${validBets.length} pari(s) valides ?`)) return;
    setSubmitting(true);
    const { ok, fail } = await onBulkAdd(validBets.map(p => p.bet));
    setSubmitting(false);
    alert(`${ok} pari(s) importé(s)${fail ? `, ${fail} échec(s)` : ''}.`);
    onClose();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ padding: 12, background: '#0A0A0B', border: '1px solid #2A2A2F', borderRadius: 8 }}>
        <div style={{ fontSize: 11, color: '#71717A', textTransform: 'uppercase', letterSpacing: '.1em', fontWeight: 600, marginBottom: 8 }}>Format par ligne</div>
        <div className="mono" style={{ fontSize: 11, color: '#A1A1AA', lineHeight: 1.6 }}>
          SPORT | MATCH | DESCRIPTION | COTE | MISE | NOTE<br />
          <span style={{ color: '#52525B' }}>(les 4 premiers requis · MISE/NOTE optionnels · note = A+, A, ..., C-)</span>
        </div>
        <div className="mono" style={{ fontSize: 11, color: '#D4A574', marginTop: 8, lineHeight: 1.6 }}>
          MLB | Cubs vs Cardinals | Cubs ML | -123 | 60<br />
          NHL | LA vs COL | Under 5.5 | -105 | 90 | A<br />
          WNBA | LA vs WAS | Over 166 | -110
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div>
          <label className="label">Date (tous les paris)</label>
          <input type="date" className="input" value={bulkDate} onChange={e => setBulkDate(e.target.value)} />
        </div>
        <div>
          <label className="label">Mise par défaut ({currency})</label>
          <input type="number" step="0.01" className="input mono" value={defaultStake} onChange={e => setDefaultStake(e.target.value)} />
        </div>
      </div>

      <div>
        <label className="label">Paris à importer ({parsed.length} ligne{parsed.length > 1 ? 's' : ''})</label>
        <textarea
          className="input mono"
          value={text}
          onChange={e => setText(e.target.value)}
          rows={10}
          placeholder={`MLB | Cubs vs Cardinals | Cubs ML | -123 | 60\nNHL | LA vs COL | Under 5.5 | -105\nWNBA | LA vs WAS | Over 166 | -110 | 90 | B+`}
          style={{ resize: 'vertical', fontSize: 12, lineHeight: 1.5 }}
        />
      </div>

      {parsed.length > 0 && (
        <div style={{ maxHeight: 240, overflowY: 'auto', border: '1px solid #2A2A2F', borderRadius: 8, padding: 8, background: '#0A0A0B' }}>
          {parsed.map(p => (
            <div key={p.i} style={{ padding: '6px 8px', borderBottom: '1px solid #1A1A1E', fontSize: 11 }}>
              {p.bet ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ color: '#4ADE80', fontWeight: 700 }}>✓</span>
                  <span style={{ fontSize: 10, padding: '1px 6px', background: '#2A2A2F', color: '#A1A1AA', borderRadius: 3 }}>{p.bet.sport}</span>
                  <span style={{ flex: 1, color: '#FAFAF9' }}>{p.bet.description}</span>
                  <span className="mono" style={{ color: '#D4A574' }}>{formatOdds(p.bet.odds)} · {p.bet.stake}{currency.slice(0, 3)}</span>
                  {p.bet.grade && <span className="mono" style={{ padding: '1px 5px', background: '#1C1C1F', color: '#D4A574', borderRadius: 3, fontWeight: 700 }}>{p.bet.grade}</span>}
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ color: '#F87171', fontWeight: 700 }}>✗</span>
                  <span style={{ color: '#F87171', fontSize: 10 }}>L{p.i + 1} · {p.error}</span>
                  <span style={{ color: '#52525B', fontFamily: 'JetBrains Mono, monospace', fontSize: 10, marginLeft: 'auto' }}>{p.line.slice(0, 30)}...</span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <button
        onClick={handleImport}
        disabled={submitting || validBets.length === 0}
        className="btn-primary"
        style={{ padding: 14, fontSize: 15, justifyContent: 'center', opacity: submitting || validBets.length === 0 ? 0.5 : 1 }}
      >
        {submitting ? '⟳ Import en cours...' : `📥 Importer ${validBets.length} pari${validBets.length > 1 ? 's' : ''}`}
      </button>
    </div>
  );
}

function PhotoImportSection({ defaultDate, currency, geminiApiKey, onBulkAdd, onClose }) {
  const [date, setDate] = useState(defaultDate || localDateString());
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [extracted, setExtracted] = useState(null);
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const hasKey = !!geminiApiKey && geminiApiKey.length > 10;

  const onFileChange = (e) => {
    setError(null);
    setExtracted(null);
    const f = e.target.files?.[0];
    if (!f) return;
    setFile(f);
    setPreviewUrl(URL.createObjectURL(f));
  };

  const analyze = async () => {
    if (!file) { setError('Sélectionne une photo d\'abord.'); return; }
    if (!hasKey) { setError('Configure ta clé Gemini dans Réglages.'); return; }
    setAnalyzing(true);
    setError(null);
    try {
      const bets = await extractBetsFromImage(geminiApiKey, file);
      if (!bets.length) {
        setError('Aucun pari détecté sur la photo. Essaie un screenshot plus net.');
      } else {
        setExtracted(bets.map(b => ({ ...b, _selected: true })));
      }
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setAnalyzing(false);
    }
  };

  const updateBet = (i, patch) => {
    setExtracted(prev => prev.map((b, idx) => idx === i ? { ...b, ...patch } : b));
  };

  const handleImport = async () => {
    if (!extracted) return;
    const selected = extracted.filter(b => b._selected && b.description && b.odds && b.stake > 0);
    if (!selected.length) { alert('Aucun pari sélectionné valide.'); return; }
    setSubmitting(true);
    const payload = selected.map(b => ({
      date,
      sport: b.sport,
      match: b.match,
      description: b.description,
      betType: b.sport === 'Parlay' ? 'Parlay' : 'Moneyline',
      odds: Number(b.odds),
      stake: Number(b.stake),
      status: b.status || 'pending',
      notes: b.notes || '',
      legs: [],
      closingOdds: null,
      marketType: b.marketType || null,
      signals: [],
      grade: null,
    }));
    const { ok, fail } = await onBulkAdd(payload);
    setSubmitting(false);
    alert(`${ok} pari(s) importé(s)${fail ? `, ${fail} échec(s)` : ''}.`);
    onClose();
  };

  const statusColor = s => s === 'won' ? '#4ADE80' : s === 'lost' ? '#F87171' : s === 'push' ? '#D4A574' : '#A1A1AA';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {!hasKey && (
        <div style={{ padding: 12, background: '#2A1A0F', border: '1px solid #D4A574', borderRadius: 8, fontSize: 12, color: '#D4A574', lineHeight: 1.5 }}>
          ⚠️ Aucune clé Gemini configurée. Va dans <strong>Réglages → OCR Gemini</strong> pour en ajouter une (gratuit chez{' '}
          <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer" style={{ color: '#FAFAF9' }}>aistudio.google.com/apikey</a>).
        </div>
      )}

      <div>
        <label className="label">Date (tous les paris)</label>
        <input type="date" className="input" value={date} onChange={e => setDate(e.target.value)} />
      </div>

      <div>
        <label className="label">Screenshot du bet slip</label>
        <label style={{ display: 'block', padding: 24, border: '2px dashed #2A2A2F', borderRadius: 10, background: '#0A0A0B', textAlign: 'center', cursor: 'pointer' }}>
          <input
            type="file"
            accept="image/*"
            capture="environment"
            onChange={onFileChange}
            style={{ display: 'none' }}
          />
          {file ? (
            <div>
              <div style={{ fontSize: 13, color: '#FAFAF9', marginBottom: 4 }}>{file.name}</div>
              <div style={{ fontSize: 11, color: '#71717A' }}>({Math.round(file.size / 1024)} KB) · Tape pour changer</div>
            </div>
          ) : (
            <div>
              <div style={{ fontSize: 32, marginBottom: 8 }}>📷</div>
              <div style={{ fontSize: 13, color: '#A1A1AA' }}>Tape pour choisir / prendre une photo</div>
            </div>
          )}
        </label>
        {previewUrl && (
          <img src={previewUrl} alt="aperçu" style={{ display: 'block', maxWidth: '100%', maxHeight: 200, marginTop: 10, borderRadius: 8, border: '1px solid #2A2A2F' }} />
        )}
      </div>

      {error && (
        <div style={{ padding: 10, background: '#2A1A1A', border: '1px solid #F87171', borderRadius: 6, fontSize: 12, color: '#F87171' }}>
          {error}
        </div>
      )}

      {!extracted && (
        <button
          onClick={analyze}
          disabled={!file || !hasKey || analyzing}
          className="btn-primary"
          style={{ padding: 14, fontSize: 15, justifyContent: 'center', opacity: !file || !hasKey || analyzing ? 0.5 : 1 }}
        >
          {analyzing ? '⟳ Gemini analyse...' : '✨ Analyser la photo'}
        </button>
      )}

      {extracted && (
        <>
          <div style={{ fontSize: 11, color: '#A1A1AA', padding: '6px 0' }}>
            {extracted.length} pari(s) extraits. Vérifie/édite avant import.
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {extracted.map((b, i) => (
              <div key={i} style={{
                padding: 10, background: b._selected ? '#0A0A0B' : 'rgba(10,10,11,0.4)',
                border: `1px solid ${b._selected ? '#2A2A2F' : '#1A1A1E'}`,
                borderRadius: 8, opacity: b._selected ? 1 : 0.5,
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <input
                    type="checkbox"
                    checked={b._selected}
                    onChange={e => updateBet(i, { _selected: e.target.checked })}
                    style={{ width: 18, height: 18, accentColor: '#D4A574' }}
                  />
                  <span style={{ fontSize: 10, padding: '2px 8px', background: '#2A2A2F', color: '#A1A1AA', borderRadius: 3, fontWeight: 700 }}>{b.sport}</span>
                  <span style={{ fontSize: 10, padding: '2px 8px', color: statusColor(b.status), border: `1px solid ${statusColor(b.status)}`, borderRadius: 3, fontWeight: 700, textTransform: 'uppercase' }}>{b.status}</span>
                </div>
                <input
                  className="input"
                  value={b.description}
                  onChange={e => updateBet(i, { description: e.target.value })}
                  placeholder="Description"
                  style={{ marginBottom: 6, fontSize: 13 }}
                />
                <input
                  className="input"
                  value={b.match || ''}
                  onChange={e => updateBet(i, { match: e.target.value })}
                  placeholder="Match"
                  style={{ marginBottom: 6, fontSize: 12 }}
                />
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
                  <input
                    className="input mono"
                    type="number"
                    value={b.odds}
                    onChange={e => updateBet(i, { odds: Number(e.target.value) })}
                    placeholder="Cote"
                    style={{ fontSize: 12 }}
                  />
                  <input
                    className="input mono"
                    type="number"
                    step="0.01"
                    value={b.stake}
                    onChange={e => updateBet(i, { stake: Number(e.target.value) })}
                    placeholder="Mise"
                    style={{ fontSize: 12 }}
                  />
                  <select
                    className="input"
                    value={b.status}
                    onChange={e => updateBet(i, { status: e.target.value })}
                    style={{ fontSize: 12 }}
                  >
                    <option value="pending">En attente</option>
                    <option value="won">Gagné</option>
                    <option value="lost">Perdu</option>
                    <option value="push">Push</option>
                  </select>
                </div>
              </div>
            ))}
          </div>
          <button
            onClick={handleImport}
            disabled={submitting}
            className="btn-primary"
            style={{ padding: 14, fontSize: 15, justifyContent: 'center', marginTop: 6, opacity: submitting ? 0.5 : 1 }}
          >
            {submitting ? '⟳ Import...' : `📥 Importer ${extracted.filter(b => b._selected).length} pari(s)`}
          </button>
          <button
            onClick={() => { setExtracted(null); setFile(null); setPreviewUrl(null); }}
            className="btn-ghost"
            style={{ padding: 10, fontSize: 12, justifyContent: 'center' }}
          >
            🔄 Recommencer
          </button>
        </>
      )}
    </div>
  );
}
