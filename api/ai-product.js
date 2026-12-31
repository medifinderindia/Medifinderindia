// Vercel Serverless Function: /api/ai-product
// Dual-Engine AI: Groq (ultra-fast primary) -> Google Gemini (auto-backup)
// Keys are read ONLY from Vercel Environment Variables (never exposed to browser!)

const VALID_CATEGORIES = [
  'General Medicine',
  'Pain Relief',
  'Cold & Flu',
  'Vitamins & Supplements',
  'Diabetes Care',
  'Heart Care',
  'Digestive & Acidity',
  'Eye & Ear Care',
  'Skin Care',
  'Baby & Mother Care',
  'Personal Care',
  'Medical Device',
  'Antibiotics',
  'Grocery'
];

function parseResults(rawText) {
  if (!rawText) return null;
  try {
    const parsed = JSON.parse(rawText);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.results)) return parsed.results;
    if (parsed && Array.isArray(parsed.products)) return parsed.products;
    if (parsed && Array.isArray(parsed.items)) return parsed.items;
  } catch (e) {}
  const match = rawText.match(/\[[\s\S]*\]/);
  if (match) {
    try { return JSON.parse(match[0]); } catch (e) {}
  }
  return null;
}

async function fetchWithTimeout(url, options, ms) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function tryGroq(groqKey, prompt, tried) {
  const MODELS = ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'];
  for (const model of MODELS) {
    try {
      const upstream = await fetchWithTimeout(
        'https://api.groq.com/openai/v1/chat/completions',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${groqKey}`
          },
          body: JSON.stringify({
            model,
            temperature: 0.2,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: 'You are an Indian pharmacy catalog assistant. Always respond with valid JSON object {"results": [...]} only.' },
              { role: 'user', content: prompt + '\nWrap the array in {"results": [...]}.' }
            ]
          })
        },
        9000
      );
      if (upstream.ok) {
        const data = await upstream.json();
        const raw = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        const results = parseResults(raw);
        if (results && results.length) {
          return { ok: true, provider: 'groq', model, results };
        }
        tried.push({ provider: 'groq', model, status: 'bad_json' });
      } else {
        const errTxt = (await upstream.text()).slice(0, 180);
        tried.push({ provider: 'groq', model, status: upstream.status, detail: errTxt });
        if (![404, 429, 500, 502, 503, 504].includes(upstream.status)) break;
      }
    } catch (e) {
      tried.push({ provider: 'groq', model, status: e.name === 'AbortError' ? 'timeout' : 'network' });
    }
  }
  return { ok: false };
}

async function tryGemini(geminiKey, prompt, tried) {
  const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash', 'gemini-flash-latest'];
  for (const model of MODELS) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`;
      const upstream = await fetchWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.2,
              responseMimeType: 'application/json'
            }
          })
        },
        11000
      );
      if (upstream.ok) {
        const data = await upstream.json();
        const raw = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts && data.candidates[0].content.parts[0] && data.candidates[0].content.parts[0].text;
        const results = parseResults(raw);
        if (results && results.length) {
          return { ok: true, provider: 'gemini', model, results };
        }
        tried.push({ provider: 'gemini', model, status: 'bad_json' });
      } else {
        const errTxt = (await upstream.text()).slice(0, 180);
        tried.push({ provider: 'gemini', model, status: upstream.status, detail: errTxt });
        if (![404, 429, 500, 502, 503, 504].includes(upstream.status)) break;
      }
    } catch (e) {
      tried.push({ provider: 'gemini', model, status: e.name === 'AbortError' ? 'timeout' : 'network' });
    }
  }
  return { ok: false };
}

module.exports = async function handler(req, res) {
  const origin = req.headers.origin || '';
  if (/^https:\/\/(merchant\.|www\.)?medifinderindia\.com$/i.test(origin) || /^http:\/\/localhost(:\d+)?$/i.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!groqKey && !geminiKey) {
    return res.status(503).json({
      ok: false,
      code: 'GEMINI_KEY_MISSING',
      error: 'Neither GROQ_API_KEY nor GEMINI_API_KEY is configured in Vercel Environment Variables.'
    });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }
  body = body || {};

  const rawItems = Array.isArray(body.items)
    ? body.items
    : (body.name ? [{ name: body.name, packSize: body.packSize || '', barcode: body.barcode || '' }] : []);

  const items = rawItems
    .map((it, idx) => ({
      idx,
      name: String((it && it.name) || '').trim().slice(0, 120),
      packSize: String((it && it.packSize) || '').trim().slice(0, 40),
      barcode: String((it && it.barcode) || '').trim().slice(0, 40)
    }))
    .filter(it => it.name.length >= 2)
    .slice(0, 20);

  if (!items.length) {
    return res.status(400).json({ ok: false, error: 'No product names provided.' });
  }

  const prompt = [
    'You are an Indian pharmacy catalog assistant for MediFinder India.',
    'For each product below (which may be abbreviated from a pharmacy PDF/invoice), return a JSON array of objects in the EXACT same order.',
    'Each object MUST have these exact keys:',
    '- idx (number, matching input idx)',
    '- name (cleaned readable product name, fix obvious truncation only if sure)',
    '- generic (generic/salt composition, e.g. "Clonazepam 0.5mg", "Famotidine 20mg", empty string if unsure)',
    '- brand (Indian pharma manufacturer/brand, e.g. "Sun Pharma", "Cipla", "Torrent", empty string if unsure)',
    '- category (MUST be one of: ' + VALID_CATEGORIES.join(', ') + ')',
    '- packSize (e.g. "10 Tablets", "5ml Eye Drop", empty string if unknown)',
    '- dosageForm (e.g. "Tablet", "Capsule", "Syrup", "Eye Drop", "Cream", "Injection", "Device", empty string if unknown)',
    '- description (concise 1-sentence factual customer description, no medical claims/dosage advice)',
    '- rxRequired (boolean: true for Schedule H/H1/X prescription medicines like clonazepam, antibiotics, steroids; false for OTC/general items)',
    '',
    'Products:',
    JSON.stringify(items)
  ].join('\n');

  const tried = [];
  if (groqKey) {
    const g = await tryGroq(groqKey, prompt, tried);
    if (g.ok) return res.status(200).json(g);
  }
  if (geminiKey) {
    const gm = await tryGemini(geminiKey, prompt, tried);
    if (gm.ok) return res.status(200).json(gm);
  }

  return res.status(502).json({
    ok: false,
    code: 'AI_UPSTREAM_ERROR',
    error: 'Both Groq and Gemini failed temporarily.',
    tried
  });
};
