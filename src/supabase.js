import { createClient } from '@supabase/supabase-js';
import { STORAGE_KEY } from './utils.js';

const SUPABASE_URL = 'https://izaevirxgzamppuumfnw.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml6YWV2aXJ4Z3phbXBwdXVtZm53Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzcxNjI0NjksImV4cCI6MjA5MjczODQ2OX0.J1YBUJPdnRATWz4mnknHroed8-yPLx5E18ZhmfSfLpQ';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true },
});

function isNetworkError(e) {
  const msg = (e?.message || String(e)).toLowerCase();
  return msg.includes('load failed') ||
         msg.includes('failed to fetch') ||
         msg.includes('networkerror') ||
         msg.includes('network request failed') ||
         msg.includes('timeout');
}

async function withRetry(fn, retries = 2) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (!isNetworkError(e) || attempt === retries) throw e;
      await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastErr;
}

function friendlyError(e) {
  if (isNetworkError(e)) return 'Connexion internet instable. Réessaie dans un instant.';
  return e?.message || String(e);
}

export { friendlyError };

export async function signUp(email, password, displayName) {
  return supabase.auth.signUp({
    email,
    password,
    options: { data: { display_name: displayName } },
  });
}

export async function signIn(email, password) {
  return supabase.auth.signInWithPassword({ email, password });
}

export async function signOut() {
  return supabase.auth.signOut();
}

export async function resetPasswordForEmail(email) {
  return supabase.auth.resetPasswordForEmail(email, {
    redirectTo: window.location.origin + window.location.pathname,
  });
}

export async function updatePassword(newPassword) {
  return supabase.auth.updateUser({ password: newPassword });
}

const betFromRow = (r) => ({
  id: r.id,
  date: r.date,
  sport: r.sport,
  match: r.match,
  description: r.description,
  betType: r.bet_type,
  odds: Number(r.odds),
  stake: Number(r.stake),
  status: r.status,
  notes: r.notes || '',
  legs: r.legs || [],
  closingOdds: r.closing_odds == null ? null : Number(r.closing_odds),
  marketType: r.market_type || null,
  signals: Array.isArray(r.signals) ? r.signals : [],
  grade: r.grade || null,
  createdAt: r.created_at || null,
});

const betToRow = (b, userId) => ({
  user_id: userId,
  date: b.date,
  sport: b.sport,
  match: b.match,
  description: b.description,
  bet_type: b.betType,
  odds: Number(b.odds),
  stake: Number(b.stake),
  status: b.status,
  notes: b.notes || '',
  legs: b.legs || [],
  closing_odds: b.closingOdds == null || b.closingOdds === '' ? null : Number(b.closingOdds),
  market_type: b.marketType || null,
  signals: Array.isArray(b.signals) ? b.signals : [],
  grade: b.grade || null,
});

export async function loadUserData(userId) {
  return withRetry(async () => {
    const [profileRes, betsRes] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
      supabase.from('bets').select('*').eq('user_id', userId).order('date', { ascending: false }).order('created_at', { ascending: false }),
    ]);
    if (profileRes.error) throw profileRes.error;
    if (betsRes.error) throw betsRes.error;

    const p = profileRes.data;
    return {
      settings: {
        initialBankroll: Number(p?.initial_bankroll ?? 1000),
        unitSizePercent: Number(p?.unit_size_percent ?? 1),
        currency: p?.currency ?? 'CAD',
        displayName: p?.display_name ?? '',
        rollingUnit: !!p?.rolling_unit,
        geminiApiKey: p?.gemini_api_key || '',
      },
      bets: (betsRes.data || []).map(betFromRow),
    };
  });
}

export async function updateProfile(userId, settings) {
  return withRetry(async () => {
    const payload = {
      id: userId,
      initial_bankroll: Number(settings.initialBankroll),
      unit_size_percent: Number(settings.unitSizePercent),
      currency: settings.currency,
      rolling_unit: !!settings.rollingUnit,
    };
    if (settings.geminiApiKey !== undefined) {
      payload.gemini_api_key = settings.geminiApiKey || null;
    }
    const { error } = await supabase.from('profiles').upsert(payload);
    if (error) throw error;
  });
}

export async function insertBet(userId, bet) {
  return withRetry(async () => {
    const { data, error } = await supabase
      .from('bets')
      .insert(betToRow(bet, userId))
      .select()
      .single();
    if (error) throw error;
    return betFromRow(data);
  });
}

export async function updateBet(userId, id, bet) {
  return withRetry(async () => {
    const row = betToRow(bet, userId);
    delete row.user_id;
    const { data, error } = await supabase
      .from('bets')
      .update(row)
      .eq('id', id)
      .eq('user_id', userId)
      .select()
      .single();
    if (error) throw error;
    return betFromRow(data);
  });
}

export async function patchBetStatus(userId, id, status) {
  return withRetry(async () => {
    const { data, error } = await supabase
      .from('bets')
      .update({ status })
      .eq('id', id)
      .eq('user_id', userId)
      .select()
      .single();
    if (error) throw error;
    return betFromRow(data);
  });
}

export async function deleteBet(userId, id) {
  return withRetry(async () => {
    const { error } = await supabase
      .from('bets')
      .delete()
      .eq('id', id)
      .eq('user_id', userId);
    if (error) throw error;
  });
}

export async function migrateLocalStorageIfNeeded(userId) {
  try {
    if (localStorage.getItem(STORAGE_KEY + ':migrated')) return { migrated: 0 };

    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { migrated: 0 };
    const parsed = JSON.parse(raw);
    const localBetCount = parsed?.bets?.length || 0;
    if (!localBetCount && !parsed?.settings) {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.setItem(STORAGE_KEY + ':migrated', 'empty-' + new Date().toISOString());
      return { migrated: 0 };
    }

    const { count } = await supabase
      .from('bets')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId);

    if ((count ?? 0) > 0) {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.setItem(STORAGE_KEY + ':migrated', 'cleared-existing-' + new Date().toISOString());
      return { migrated: 0 };
    }

    const ok = confirm(
      `Cet appareil contient ${localBetCount} pari(s) sauvegardés localement (avant la version multi-comptes).\n\n` +
      `Importer ces paris dans ton compte actuel ?\n\n` +
      `⚠️ Choisis "Annuler" si tu te connectes au compte de quelqu'un d'autre — sinon ses données seront mélangées avec les tiennes.`
    );

    if (!ok) {
      localStorage.setItem(STORAGE_KEY + ':migrated', 'declined-' + new Date().toISOString());
      return { migrated: 0 };
    }

    if (parsed.settings) await updateProfile(userId, parsed.settings);

    let migrated = 0;
    if (localBetCount) {
      const rows = parsed.bets.map(b => betToRow(b, userId));
      const { error } = await supabase.from('bets').insert(rows);
      if (error) throw error;
      migrated = rows.length;
    }

    localStorage.setItem(STORAGE_KEY + ':migrated', new Date().toISOString());
    localStorage.removeItem(STORAGE_KEY);
    return { migrated };
  } catch (e) {
    console.error('Migration error:', e);
    return { migrated: 0, error: e.message };
  }
}
