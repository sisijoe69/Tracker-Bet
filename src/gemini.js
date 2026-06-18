const GEMINI_MODEL = 'gemini-2.0-flash';
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

const VALID_SPORTS = ['MLB', 'NHL', 'NBA', 'WNBA', 'NFL', 'NCAAF', 'NCAAB', 'EPL', 'La Liga', 'Serie A', 'Bundesliga', 'Ligue 1', 'MLS', 'UCL', 'Europa', 'UFC', 'ATP', 'WTA', 'PGA', 'F1', 'Autre'];

const PROMPT = `Tu es un OCR pour un tracker de paris sportifs. Extrais TOUS les paris visibles dans ce screenshot de bookmaker.

Pour CHAQUE pari, retourne :
- sport : un de [${VALID_SPORTS.join(', ')}]. Si parlay multi-jambes → "Parlay". Si soccer international → "Autre".
- match : équipes ou évènement (ex: "Cubs vs Cardinals", "Holloway vs Diaz", "Uzbekistan vs Colombia")
- description : la sélection (ex: "Cubs ML", "Under 5.5", "Holloway by Decision", "Over 8.5")
- marketType : UN de [moneyline, spread, game_total_over, game_total_under, team_total_over, team_total_under, method_bet, player_prop] ou null
- odds : cote américaine entière (ex: -123, 150, -110)
- stake : MISE en dollars, nombre positif
- status : un de [pending, won, lost, push]
- notes : texte court additionnel si "Reg.Only", "Live", ou autre annotation

Règles :
1. Si le montant affiché est en ROUGE/négatif (Loss/-) → c'est le STAKE, status="lost"
2. Si le montant est en VERT/positif (+/Win) → c'est le PROFIT. Calcule le stake :
   - cote négative (ex -153): stake = profit × Math.abs(odds) / 100
   - cote positive (ex +126): stake = profit × 100 / odds
3. Si aucune couleur ni signe (Pending/En attente) → status="pending", stake = montant tel quel
4. "o2½" ou "Over X.Y" → marketType="game_total_over"
5. "u2½" ou "Under X.Y" → marketType="game_total_under"
6. "ML" tout court → marketType="moneyline"
7. Spread/Handicap → marketType="spread"
8. Pour les PARLAYS multi-jambes : 1 SEUL pari avec description = toutes les jambes jointes par " + ", sport="Parlay", match="Parlay N jambes"
9. "Reg.Only" = note "Regulation only"

Retourne UNIQUEMENT du JSON strict, pas de markdown, pas de commentaire :
{"bets": [{"sport":"...", "match":"...", "description":"...", "marketType":"...", "odds":-123, "stake":60, "status":"lost", "notes":""}]}`;

const responseSchema = {
  type: 'OBJECT',
  properties: {
    bets: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          sport: { type: 'STRING' },
          match: { type: 'STRING' },
          description: { type: 'STRING' },
          marketType: { type: 'STRING', nullable: true },
          odds: { type: 'NUMBER' },
          stake: { type: 'NUMBER' },
          status: { type: 'STRING' },
          notes: { type: 'STRING', nullable: true },
        },
        required: ['sport', 'description', 'odds', 'stake', 'status'],
      },
    },
  },
  required: ['bets'],
};

async function fileToCompressedBase64(file, maxDim = 1280, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const base64 = dataUrl.split(',')[1];
        resolve({ base64, mimeType: 'image/jpeg', width: w, height: h });
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export async function extractBetsFromImage(apiKey, file) {
  if (!apiKey) throw new Error('Clé Gemini manquante. Configure-la dans Réglages.');
  if (!file) throw new Error('Aucune image fournie.');

  const { base64, mimeType } = await fileToCompressedBase64(file);

  const body = {
    contents: [{
      parts: [
        { text: PROMPT },
        { inline_data: { mime_type: mimeType, data: base64 } },
      ],
    }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema,
      temperature: 0.1,
    },
  };

  const res = await fetch(`${GEMINI_ENDPOINT}?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    let msg = `Gemini HTTP ${res.status}`;
    try {
      const errJson = JSON.parse(errText);
      msg = errJson.error?.message || msg;
    } catch {}
    if (res.status === 400 && msg.includes('API key')) msg = 'Clé Gemini invalide. Vérifie dans Réglages.';
    if (res.status === 403) msg = 'Clé Gemini refusée. Vérifie qu\'elle est active sur aistudio.google.com.';
    if (res.status === 429) msg = 'Limite de requêtes Gemini atteinte. Attends 1 min.';
    throw new Error(msg);
  }

  const json = await res.json();
  const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error('Réponse Gemini vide.');

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error('Réponse Gemini illisible (pas du JSON).');
  }

  const raw = Array.isArray(parsed?.bets) ? parsed.bets : [];
  return raw.map(b => ({
    sport: VALID_SPORTS.includes(b.sport) ? b.sport : 'Autre',
    match: String(b.match || '').slice(0, 200),
    description: String(b.description || '').slice(0, 300),
    marketType: ['moneyline', 'spread', 'game_total_over', 'game_total_under', 'team_total_over', 'team_total_under', 'method_bet', 'player_prop'].includes(b.marketType) ? b.marketType : null,
    odds: Number(b.odds) || 0,
    stake: Math.max(0, Number(b.stake) || 0),
    status: ['pending', 'won', 'lost', 'push'].includes(b.status) ? b.status : 'pending',
    notes: String(b.notes || '').slice(0, 200),
  }));
}
