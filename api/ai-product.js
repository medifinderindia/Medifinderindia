// Vercel Serverless Function: /api/ai-product
// Securely calls Google Gemini API using process.env.GEMINI_API_KEY
// (Never exposes API key to the browser!)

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

module.exports = async function handler(req, res) {
  // CORS for merchant.medifinderindia.com and www.medifinderindia.com
  const origin = req.headers.origin || '';
  if (/^https:\/\/(merchant\.|www\.)?medifinderindia\.com$/i.test(origin) || /^http:\/\/localhost(:\d+)?$/i.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(503).json({
      ok: false,
      code: 'GEMINI_KEY_MISSING',
      error: 'GEMINI_API_KEY is not configured in Vercel Environment Variables yet.'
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
    'Return ONLY valid JSON array, no markdown fences, no commentary.',
    '',
    'Products:',
    JSON.stringify(items)
  ].join('\n');

  const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash', 'gemini-flash-latest'];
  try {
    let rawText = '';
    let lastStatus = 0;
    let lastErr = '';
    const tried = [];
    for (const model of MODELS) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 12000);
      let upstream;
      try {
        upstream = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ac.signal,
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.2,
              responseMimeType: 'application/json'
            }
          })
        });
      } catch (fe) {
        clearTimeout(timer);
        lastStatus = 504;
        lastErr = fe.name === 'AbortError' ? `${model} timed out after 12s` : String(fe.message || fe);
        tried.push({ model, status: lastStatus });
        console.error('[ai-product] fetch error:', model, lastErr);
        continue;
      }
      clearTimeout(timer);
      if (upstream.ok) {
        const data = await upstream.json();
        rawText = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts && data.candidates[0].content.parts[0] && data.candidates[0].content.parts[0].text) || '';
        if (rawText) break;
      } else {
        lastStatus = upstream.status;
        lastErr = (await upstream.text()).slice(0, 220);
        tried.push({ model, status: lastStatus });
        console.error('[ai-product] model failed:', model, lastStatus, lastErr);
        if (![404, 429, 500, 503].includes(lastStatus)) break;
      }
    }
    if (!rawText) {
      return res.status(502).json({
        ok: false,
        code: 'GEMINI_UPSTREAM_ERROR',
        error: `Gemini API returned HTTP ${lastStatus}`,
        tried,
        detail: lastErr
      });
    }
    const jsonMatch = rawText.match(/\[[\s\S]*\]/);
    if (!jsonMatch) {
      return res.status(502).json({ ok: false, error: 'Gemini returned invalid JSON.' });
    }
    const results = JSON.parse(jsonMatch[0]);
    return res.status(200).json({ ok: true, results });
  } catch (err) {
    console.error('[ai-product] exception:', err);
    return res.status(500).json({ ok: false, error: err.message || 'AI enrichment failed' });
  }
};
