/* =====================================================================
   MediFinder India — Smart Product Import Module (Merchant Portal)
   Supports: QR / Barcode Scan, Excel/CSV Upload, PDF Upload,
             AI Auto-Fill (Catalog + OpenFoodFacts + Optional Gemini Key)
   All heavy libs (html5-qrcode, SheetJS, PDF.js) are lazy-loaded on use.
===================================================================== */
(function () {
  'use strict';
  if (window.__mfSmartImportLoaded) return;
  window.__mfSmartImportLoaded = true;

  const LIBS = {
    qr: 'https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js',
    xlsx: 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js',
    pdf: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
    pdfWorker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
  };

  const GEMINI_KEY_STORAGE = 'mf_merchant_gemini_key';
  const loadedScripts = {};
  function loadScript(src) {
    if (loadedScripts[src]) return loadedScripts[src];
    loadedScripts[src] = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { delete loadedScripts[src]; reject(new Error('Failed to load ' + src)); };
      document.head.appendChild(s);
    });
    return loadedScripts[src];
  }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function toast(msg, type) {
    if (typeof window.MFMerchantToast === 'function') window.MFMerchantToast(msg, type);
    else console.log('[SmartImport]', msg);
  }

  let queue = [];
  let activeTab = 'scan';
  let qrScanner = null;
  let scanning = false;
  let modalEl = null;

  function makeItem(partial) {
    const mrp = Number(partial.mrp || partial.price || 0) || 0;
    const price = Number(partial.price || partial.mrp || 0) || 0;
    return {
      _id: 'si_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      selected: true,
      barcode: String(partial.barcode || '').trim(),
      name: String(partial.name || '').trim(),
      generic: String(partial.generic || '').trim(),
      brand: String(partial.brand || '').trim(),
      category: String(partial.category || 'General Medicine').trim(),
      packSize: String(partial.packSize || '').trim(),
      mrp: mrp,
      price: price || mrp,
      stock: Math.max(0, Number(partial.stock || 10) || 10),
      gst: partial.gst === '' || partial.gst == null ? '' : Number(partial.gst),
      rxRequired: !!(partial.rxRequired),
      description: String(partial.description || '').trim(),
      image: String(partial.image || '').trim(),
      source: String(partial.source || 'manual')
    };
  }

  function injectStyles() {
    if (document.getElementById('mf-si-styles')) return;
    const st = document.createElement('style');
    st.id = 'mf-si-styles';
    st.textContent = `
      .mf-si-backdrop{position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,.58);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:12px}
      .mf-si-modal{background:var(--card,#fff);color:var(--ink,#0f172a);width:min(960px,100%);max-height:92vh;border-radius:18px;box-shadow:0 24px 60px rgba(0,0,0,.28);display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--line,#e2e8f0)}
      .mf-si-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;border-bottom:1px solid var(--line,#e2e8f0)}
      .mf-si-head h3{margin:0;font-size:17px;font-weight:800}
      .mf-si-close{width:34px;height:34px;border-radius:10px;border:1px solid var(--line,#e2e8f0);background:transparent;color:inherit;cursor:pointer;font-size:18px;line-height:1}
      .mf-si-tabs{display:flex;gap:8px;padding:10px 18px;border-bottom:1px solid var(--line,#e2e8f0);overflow-x:auto;flex-shrink:0}
      .mf-si-tab{padding:8px 14px;border-radius:999px;border:1px solid var(--line,#e2e8f0);background:transparent;color:inherit;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap}
      .mf-si-tab.active{background:#D6334A;color:#fff;border-color:#D6334A}
      .mf-si-body{padding:16px 18px;overflow-y:auto;flex:1}
      .mf-si-panel{display:none}
      .mf-si-panel.active{display:block}
      .mf-si-drop{border:2px dashed #cbd5e1;border-radius:14px;padding:24px 16px;text-align:center;cursor:pointer;transition:border-color .15s,background .15s}
      .mf-si-drop:hover{border-color:#D6334A;background:rgba(214,51,74,.04)}
      .mf-si-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px}
      .mf-si-input{flex:1;min-width:160px;height:40px;padding:0 12px;border:1px solid var(--line,#cbd5e1);border-radius:10px;background:var(--bg,#fff);color:inherit;font-size:13.5px}
      .mf-si-btn{height:38px;padding:0 14px;border-radius:10px;border:1px solid var(--line,#cbd5e1);background:var(--card,#fff);color:inherit;font-size:13px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
      .mf-si-btn.primary{background:#D6334A;color:#fff;border-color:#D6334A}
      .mf-si-btn.ai{background:linear-gradient(135deg,#6366f1,#9333ea);color:#fff;border:0}
      .mf-si-btn:disabled{opacity:.55;cursor:not-allowed}
      #mf-si-qr-reader{max-width:360px;margin:10px auto;border-radius:12px;overflow:hidden;border:1px solid var(--line,#e2e8f0)}
      .mf-si-queue-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin:16px 0 8px}
      .mf-si-table-wrap{overflow-x:auto;border:1px solid var(--line,#e2e8f0);border-radius:12px}
      .mf-si-table{width:100%;border-collapse:collapse;font-size:12.5px}
      .mf-si-table th,.mf-si-table td{padding:8px;border-bottom:1px solid var(--line,#e2e8f0);text-align:left;vertical-align:middle}
      .mf-si-table th{background:rgba(148,163,184,.12);font-weight:700;white-space:nowrap}
      .mf-si-table input[type="text"],.mf-si-table input[type="number"]{width:100%;min-width:74px;padding:5px 7px;border:1px solid var(--line,#cbd5e1);border-radius:7px;background:var(--bg,#fff);color:inherit;font-size:12px}
      .mf-si-thumb{width:40px;height:40px;border-radius:8px;object-fit:cover;background:#f1f5f9;border:1px solid var(--line,#e2e8f0);display:block}
      .mf-si-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 18px;border-top:1px solid var(--line,#e2e8f0);flex-wrap:wrap}
      .mf-si-status{font-size:12.5px;color:var(--muted,#64748b)}
      .mf-si-progress{height:6px;background:rgba(148,163,184,.25);border-radius:999px;overflow:hidden;margin-top:6px;display:none}
      .mf-si-progress > i{display:block;height:100%;width:0%;background:#16a34a;transition:width .2s}
      .mf-si-ai-key{display:flex;gap:8px;align-items:center;flex-wrap:wrap;background:rgba(99,102,241,.07);border:1px solid rgba(99,102,241,.22);padding:10px 12px;border-radius:12px;margin-top:10px;font-size:12px}
      @media(max-width:640px){
        .mf-si-modal{max-height:96vh;border-radius:14px}
        .mf-si-head,.mf-si-body,.mf-si-foot{padding:12px}
      }
    `;
    document.head.appendChild(st);
  }

  /* ---- Lookup helpers: MediFinder DB -> OpenFoodFacts -> Optional Gemini ---- */
  async function lookupInCatalog(queryOrBarcode) {
    const sb = window.MFMerchantSB;
    if (!sb || !queryOrBarcode) return null;
    const clean = String(queryOrBarcode).replace(/[%,()]/g, '').trim();
    if (!clean) return null;
    try {
      const { data } = await sb
        .from('medicines')
        .select('product_name,generic_name,brand_name,category,pack_size,mrp,selling_price,gst_rate,is_rx,description,image_url')
        .or(`product_name.ilike.%${clean}%,generic_name.ilike.%${clean}%,brand_name.ilike.%${clean}%`)
        .limit(1);
      if (data && data.length) {
        const m = data[0];
        return {
          name: m.product_name || '',
          generic: m.generic_name || '',
          brand: m.brand_name || '',
          category: m.category || '',
          packSize: m.pack_size || '',
          mrp: m.mrp || 0,
          price: m.selling_price || m.mrp || 0,
          gst: m.gst_rate == null ? '' : m.gst_rate,
          rxRequired: !!m.is_rx,
          description: m.description || '',
          image: m.image_url || ''
        };
      }
    } catch (e) { console.warn('[SmartImport] catalog lookup:', e); }
    return null;
  }

  async function lookupOpenFoodFactsByBarcode(code) {
    try {
      const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json`);
      if (!res.ok) return null;
      const json = await res.json();
      const p = json && json.product;
      if (!p || (!p.product_name && !p.product_name_en)) return null;
      return {
        name: p.product_name || p.product_name_en || '',
        brand: (p.brands || '').split(',')[0].trim(),
        category: (p.categories || '').split(',').slice(-1)[0]?.trim() || 'Personal Care',
        packSize: p.quantity || '',
        description: p.generic_name || p.ingredients_text || '',
        image: p.image_front_url || p.image_url || ''
      };
    } catch (e) { return null; }
  }

  async function searchOpenFoodFacts(name) {
    try {
      const url = `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(name)}&search_simple=1&action=process&json=1&page_size=1`;
      const res = await fetch(url);
      if (!res.ok) return null;
      const json = await res.json();
      const p = json && json.products && json.products[0];
      if (!p) return null;
      return {
        brand: (p.brands || '').split(',')[0].trim(),
        category: (p.categories || '').split(',').slice(-1)[0]?.trim() || '',
        packSize: p.quantity || '',
        description: p.generic_name || '',
        image: p.image_front_small_url || p.image_front_url || p.image_url || ''
      };
    } catch (e) { return null; }
  }

  async function enrichBatchWithGemini(items, attempt) {
    if (!items.length) return { ok: false, results: [] };
    const tries = attempt || 0;
    try {
      const payload = items.map(it => ({ name: it.name, packSize: it.packSize || '', barcode: it.barcode || '' }));
      const res = await fetch('/api/ai-product', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: payload })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        const retryable = res.status >= 500 || res.status === 429;
        if (retryable && tries < 2 && data.code !== 'GEMINI_KEY_MISSING') {
          await new Promise(r => setTimeout(r, 1500 * (tries + 1)));
          return enrichBatchWithGemini(items, tries + 1);
        }
        return { ok: false, code: data.code || 'ERROR', error: data.error || ('HTTP ' + res.status), results: [] };
      }
      return { ok: true, results: Array.isArray(data.results) ? data.results : [] };
    } catch (e) {
      if (tries < 2) {
        await new Promise(r => setTimeout(r, 1500 * (tries + 1)));
        return enrichBatchWithGemini(items, tries + 1);
      }
      console.warn('[SmartImport] /api/ai-product failed:', e);
      return { ok: false, code: 'NETWORK', error: e.message, results: [] };
    }
  }

  function applyAiResult(item, ai) {
    if (!ai) return;
    if (ai.name && ai.name.length >= 2 && (!item.name || item.name.length < ai.name.length)) item.name = ai.name;
    if (ai.generic) item.generic = item.generic || ai.generic;
    if (ai.brand) item.brand = item.brand || ai.brand;
    if (ai.packSize) item.packSize = item.packSize || ai.packSize;
    if (ai.description) item.description = item.description || ai.description;
    if (ai.category && (!item.category || item.category === 'General Medicine')) item.category = ai.category;
    if (typeof ai.rxRequired === 'boolean' && !item.rxRequired) item.rxRequired = ai.rxRequired;
  }

  async function aiAutoFillItem(item) {
    const cat = await lookupInCatalog(item.barcode || item.name);
    if (cat) {
      item.name = item.name || cat.name;
      item.generic = item.generic || cat.generic;
      item.brand = item.brand || cat.brand;
      item.category = item.category && item.category !== 'General Medicine' ? item.category : (cat.category || item.category);
      item.packSize = item.packSize || cat.packSize;
      item.mrp = item.mrp || cat.mrp;
      item.price = item.price || cat.price;
      item.description = item.description || cat.description;
      item.image = item.image || cat.image;
      if (!item.rxRequired && cat.rxRequired) item.rxRequired = true;
    }
    if (!item.brand || !item.description || !item.generic) {
      const g = await enrichBatchWithGemini([item]);
      if (g.ok && g.results[0]) applyAiResult(item, g.results[0]);
    }
    if (!item.image || !item.description || !item.brand) {
      const off = item.barcode ? await lookupOpenFoodFactsByBarcode(item.barcode) : await searchOpenFoodFacts(item.name);
      if (off) {
        item.name = item.name || off.name || '';
        item.brand = item.brand || off.brand || '';
        item.packSize = item.packSize || off.packSize || '';
        item.description = item.description || off.description || '';
        item.image = item.image || off.image || '';
        if ((!item.category || item.category === 'General Medicine') && off.category) item.category = off.category;
      }
    }
    return item;
  }

  /* ---- Parsers ---- */
  function mapRowObject(raw) {
    const pick = (patterns) => {
      for (const k of Object.keys(raw)) {
        const nk = k.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (patterns.some(p => nk.includes(p))) return raw[k];
      }
      return '';
    };
    const name = String(pick(['productname', 'medicinename', 'itemname', 'product', 'medicine', 'item', 'name']) || '').trim();
    if (!name) return null;
    const mrp = Number(String(pick(['mrp', 'listprice'])).replace(/[^0-9.]/g, '')) || 0;
    const price = Number(String(pick(['sellingprice', 'saleprice', 'rate', 'price', 'ptr'])).replace(/[^0-9.]/g, '')) || mrp;
    const rxRaw = String(pick(['rx', 'prescription']) || '').toLowerCase();
    return makeItem({
      barcode: pick(['barcode', 'ean', 'upc', 'sku', 'qr']),
      name,
      generic: pick(['generic', 'salt', 'composition']),
      brand: pick(['brand', 'company', 'manufacturer', 'mkt']),
      category: pick(['category', 'type', 'group']) || 'General Medicine',
      packSize: pick(['packsize', 'pack', 'unit', 'size', 'qtyperpack']),
      mrp: mrp || price,
      price: price || mrp,
      stock: Number(String(pick(['stock', 'quantity', 'qty', 'avail'])).replace(/[^0-9]/g, '')) || 10,
      gst: String(pick(['gst', 'tax'])).replace(/[^0-9.]/g, ''),
      rxRequired: /^(yes|true|1|rx|y)$/.test(rxRaw),
      description: pick(['description', 'desc', 'details']),
      image: pick(['imageurl', 'image', 'photo', 'img']),
      source: 'excel'
    });
  }

  async function handleExcelFile(file) {
    setStatus('Loading Excel reader...');
    try {
      await loadScript(LIBS.xlsx);
      const buf = await file.arrayBuffer();
      const wb = window.XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = window.XLSX.utils.sheet_to_json(ws, { defval: '' });
      const items = rows.map(mapRowObject).filter(Boolean);
      if (!items.length) {
        setStatus('No product rows found. Use the Sample CSV format.');
        toast('No valid product rows found in file', 'error');
        return;
      }
      queue = queue.concat(items);
      renderQueue();
      setStatus(`Added ${items.length} products from "${file.name}". Click "AI Auto-Fill" to fetch images & details.`);
      toast(`Loaded ${items.length} products from ${file.name}`);
    } catch (e) {
      console.error(e);
      setStatus('Failed to read Excel/CSV file: ' + e.message);
      toast('Could not read file', 'error');
    }
  }

  async function handlePdfFile(file) {
    setStatus('Loading PDF reader...');
    try {
      await loadScript(LIBS.pdf);
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = LIBS.pdfWorker;
      const buf = await file.arrayBuffer();
      const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
      let lines = [];
      for (let i = 1; i <= Math.min(pdf.numPages, 25); i++) {
        const page = await pdf.getPage(i);
        const content = await page.getTextContent();
        const byY = {};
        for (const it of content.items) {
          const y = Math.round((it.transform && it.transform[5]) || 0);
          (byY[y] = byY[y] || []).push(it.str);
        }
        Object.keys(byY).map(Number).sort((a, b) => b - a).forEach(y => {
          const line = byY[y].join(' ').replace(/\s+/g, ' ').trim();
          if (line.length >= 4) lines.push(line);
        });
      }
      const skipRe = /^(invoice|tax|gstin|bill to|ship to|date|page|total|subtotal|grand total|bank|ifsc|signature|terms|authorised|phone|email|address|sr\.?\s*no|hsn|created by|generated by|powered by|printed on|software|marg|busy|tally|subject to|e\.\s*&\s*o\.e)/i;
      const items = [];
      for (const line of lines) {
        if (skipRe.test(line)) continue;
        const priceMatches = line.match(/(?:₹|Rs\.?\s*)?(\d{1,5}(?:\.\d{1,2})?)/g) || [];
        const nums = priceMatches.map(s => Number(s.replace(/[^0-9.]/g, ''))).filter(n => n > 0 && n < 50000);
        if (!nums.length) continue;
        const namePart = line
          .replace(/^\d+[\).\s-]+/, '')
          .replace(/(?:₹|Rs\.?)\s*\d+(?:\.\d{1,2})?/gi, '')
          .replace(/\b\d+(?:\.\d{1,2})?\b/g, ' ')
          .replace(/\s+/g, ' ').trim();
        if (namePart.length < 3 || !/[a-zA-Z]{3,}/.test(namePart)) continue;
        const mrp = nums.length >= 2 ? Math.max(nums[nums.length - 1], nums[nums.length - 2]) : nums[nums.length - 1];
        const price = nums.length >= 2 ? Math.min(nums[nums.length - 1], nums[nums.length - 2]) : mrp;
        items.push(makeItem({ name: namePart.slice(0, 90), mrp, price, stock: 10, source: 'pdf' }));
        if (items.length >= 150) break;
      }
      if (!items.length) {
        setStatus('No product lines detected in this PDF. Try a text-based PDF invoice or Excel/CSV.');
        toast('Could not detect products in PDF', 'error');
        return;
      }
      queue = queue.concat(items);
      renderQueue();
      setStatus(`Extracted ${items.length} possible products from "${file.name}". Review & click "AI Auto-Fill".`);
      toast(`Extracted ${items.length} products from PDF`);
    } catch (e) {
      console.error(e);
      setStatus('Failed to read PDF: ' + e.message);
      toast('Could not parse PDF', 'error');
    }
  }

  async function addBarcodeProduct(code) {
    const clean = String(code || '').trim();
    if (!clean) return;
    setStatus(`Searching barcode / QR: ${clean} ...`);
    const item = makeItem({ barcode: clean, name: '', source: 'scan' });
    await aiAutoFillItem(item);
    if (!item.name) item.name = 'Scanned Product ' + clean;
    queue.unshift(item);
    renderQueue();
    setStatus(item.image ? `Found "${item.name}" with image!` : `Added "${item.name}". Edit price/stock & upload.`);
    toast(`Scanned: ${item.name}`);
  }

  async function startCamera() {
    const readerId = 'mf-si-qr-reader';
    const btn = modalEl.querySelector('#mf-si-cam-btn');
    if (scanning) { await stopCamera(); return; }
    try {
      btn.disabled = true;
      btn.textContent = 'Starting camera...';
      await loadScript(LIBS.qr);
      qrScanner = new window.Html5Qrcode(readerId);
      let lastCode = '', lastTime = 0;
      await qrScanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 240, height: 160 } },
        async (decoded) => {
          const now = Date.now();
          if (decoded === lastCode && now - lastTime < 3000) return;
          lastCode = decoded; lastTime = now;
          await addBarcodeProduct(decoded);
        },
        () => {}
      );
      scanning = true;
      btn.textContent = 'Stop Camera';
      btn.disabled = false;
      setStatus('Camera active — point at any medicine barcode or QR code.');
    } catch (e) {
      console.error(e);
      scanning = false;
      btn.disabled = false;
      btn.textContent = 'Start Camera Scanner';
      setStatus('Camera unavailable or permission denied. You can enter barcode manually below.');
      toast('Camera access denied / unavailable', 'error');
    }
  }

  async function stopCamera() {
    if (qrScanner) {
      try { if (scanning) await qrScanner.stop(); qrScanner.clear(); } catch (e) {}
      qrScanner = null;
    }
    scanning = false;
    const btn = modalEl && modalEl.querySelector('#mf-si-cam-btn');
    if (btn) btn.textContent = 'Start Camera Scanner';
  }

  function downloadSampleCsv() {
    const csv = [
      'barcode,name,generic_name,brand,category,pack_size,mrp,selling_price,stock,gst,rx_required,description,image_url',
      '8901234567890,Dolo 650 Tablet,Paracetamol 650mg,Micro Labs,Pain Relief,15 Tablets,34,30,50,12,No,Fever and pain relief tablet,',
      '8909876543210,Pantocid 40 Tablet,Pantoprazole 40mg,Sun Pharma,General Medicine,15 Tablets,175,152,30,12,Yes,Acidity and GERD relief tablet,'
    ].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    a.download = 'medifinder-product-import-sample.csv';
    a.click();
  }

  function setStatus(msg) {
    const el = modalEl && modalEl.querySelector('#mf-si-status');
    if (el) el.textContent = msg;
  }

  function renderQueue() {
    if (!modalEl) return;
    const wrap = modalEl.querySelector('#mf-si-queue-area');
    const uploadBtn = modalEl.querySelector('#mf-si-upload-btn');
    const count = queue.filter(x => x.selected && x.name.trim()).length;
    uploadBtn.textContent = `Upload Selected (${count})`;
    uploadBtn.disabled = count === 0;
    if (!queue.length) {
      wrap.innerHTML = `<div style="text-align:center;padding:18px;color:var(--muted,#64748b);font-size:13px;border:1px dashed var(--line,#cbd5e1);border-radius:12px">Import queue is empty — scan a barcode/QR or upload an Excel/CSV/PDF file above.</div>`;
      return;
    }
    wrap.innerHTML = `<div class="mf-si-table-wrap"><table class="mf-si-table">
      <thead><tr><th></th><th>Img</th><th>Product Name</th><th>Brand</th><th>Category</th><th>MRP (₹)</th><th>Price (₹)</th><th>Stock</th><th>RX</th><th></th></tr></thead>
      <tbody>${queue.map((it, idx) => `
        <tr data-idx="${idx}">
          <td><input type="checkbox" class="si-chk" ${it.selected ? 'checked' : ''}></td>
          <td>${it.image ? `<img class="mf-si-thumb" src="${esc(it.image)}" alt="">` : `<div class="mf-si-thumb" style="display:grid;place-items:center;font-size:10px;color:#94a3b8">No</div>`}</td>
          <td><input type="text" class="si-f" data-k="name" value="${esc(it.name)}" placeholder="Product name"></td>
          <td><input type="text" class="si-f" data-k="brand" value="${esc(it.brand)}" placeholder="Brand"></td>
          <td><input type="text" class="si-f" data-k="category" value="${esc(it.category)}" placeholder="Category"></td>
          <td><input type="number" class="si-f" data-k="mrp" value="${esc(it.mrp)}" min="0" step="0.01"></td>
          <td><input type="number" class="si-f" data-k="price" value="${esc(it.price)}" min="0" step="0.01"></td>
          <td><input type="number" class="si-f" data-k="stock" value="${esc(it.stock)}" min="0" step="1"></td>
          <td style="text-align:center"><input type="checkbox" class="si-rx" ${it.rxRequired ? 'checked' : ''}></td>
          <td><button type="button" class="mf-si-btn si-ai-one" title="AI Auto-Fill this row" style="height:28px;padding:0 8px">AI</button> <button type="button" class="mf-si-btn si-del" title="Remove" style="height:28px;padding:0 8px">×</button></td>
        </tr>`).join('')}
      </tbody></table></div>`;

    wrap.querySelectorAll('tr[data-idx]').forEach(tr => {
      const idx = Number(tr.dataset.idx);
      const it = queue[idx];
      tr.querySelector('.si-chk').addEventListener('change', (e) => { it.selected = e.target.checked; const c = queue.filter(x => x.selected && x.name.trim()).length; uploadBtn.textContent = `Upload Selected (${c})`; uploadBtn.disabled = c === 0; });
      tr.querySelector('.si-rx').addEventListener('change', (e) => { it.rxRequired = e.target.checked; });
      tr.querySelectorAll('.si-f').forEach(inp => {
        inp.addEventListener('input', () => {
          const k = inp.dataset.k;
          it[k] = (k === 'mrp' || k === 'price' || k === 'stock') ? Number(inp.value || 0) : inp.value;
          const c = queue.filter(x => x.selected && x.name.trim()).length;
          uploadBtn.textContent = `Upload Selected (${c})`; uploadBtn.disabled = c === 0;
        });
      });
      tr.querySelector('.si-del').addEventListener('click', () => { queue.splice(idx, 1); renderQueue(); });
      tr.querySelector('.si-ai-one').addEventListener('click', async (e) => {
        e.target.disabled = true; e.target.textContent = '...';
        await aiAutoFillItem(it);
        renderQueue();
        setStatus(`AI auto-filled "${it.name}"`);
      });
    });
  }

  async function aiFillAll() {
    const btn = modalEl.querySelector('#mf-si-ai-all');
    const targets = queue.filter(x => x.selected && x.name.trim());
    if (!targets.length) { toast('Add products to the queue first', 'error'); return; }
    btn.disabled = true;
    const prog = modalEl.querySelector('#mf-si-progress');
    const bar = prog.querySelector('i');
    prog.style.display = 'block';
    bar.style.width = '5%';

    // 1. Fast MediFinder catalog match + OpenFoodFacts image lookup
    let aiCount = 0;
    let geminiMissing = false;
    const BATCH = 10;
    for (let i = 0; i < targets.length; i += BATCH) {
      const slice = targets.slice(i, i + BATCH);
      setStatus(`Gemini AI filling details (${Math.min(i + BATCH, targets.length)}/${targets.length})...`);
      const g = await enrichBatchWithGemini(slice, 0);
      if (g.ok) {
        g.results.forEach((ai, k) => {
          const target = slice[typeof ai.idx === 'number' ? ai.idx : k];
          if (target) { applyAiResult(target, ai); aiCount++; }
        });
      } else if (g.code === 'GEMINI_KEY_MISSING') {
        geminiMissing = true;
      }
      // Also match existing MediFinder catalog & images for each row in batch
      await Promise.all(slice.map(async (it) => {
        const cat = await lookupInCatalog(it.barcode || it.name);
        if (cat) {
          it.generic = it.generic || cat.generic;
          it.brand = it.brand || cat.brand;
          it.image = it.image || cat.image;
          it.description = it.description || cat.description;
          if (!it.rxRequired && cat.rxRequired) it.rxRequired = true;
        }
        if (!it.image) {
          const off = it.barcode ? await lookupOpenFoodFactsByBarcode(it.barcode) : await searchOpenFoodFacts(it.name);
          if (off && off.image) it.image = off.image;
          if (off && !it.brand && off.brand) it.brand = off.brand;
        }
      }));
      bar.style.width = Math.round((Math.min(i + BATCH, targets.length) / targets.length) * 100) + '%';
      if (i + BATCH < targets.length) await new Promise(r => setTimeout(r, 600));
    }

    btn.disabled = false;
    prog.style.display = 'none';
    renderQueue();
    if (geminiMissing) {
      setStatus('GEMINI_API_KEY is not set in Vercel yet — add it in Vercel Environment Variables to enable Gemini AI auto-fill.');
      toast('Add GEMINI_API_KEY in Vercel Settings to enable Gemini AI', 'error');
    } else {
      setStatus(`Gemini AI auto-fill complete! Enriched ${aiCount}/${targets.length} products.`);
      toast(`Gemini AI filled ${aiCount}/${targets.length} products`);
    }
  }

  async function uploadSelected() {
    const saver = window.MFMerchantImportSave;
    if (typeof saver !== 'function') { toast('Save handler not ready', 'error'); return; }
    const targets = queue.filter(x => x.selected && x.name.trim());
    if (!targets.length) return;
    const uploadBtn = modalEl.querySelector('#mf-si-upload-btn');
    const prog = modalEl.querySelector('#mf-si-progress');
    const bar = prog.querySelector('i');
    uploadBtn.disabled = true;
    prog.style.display = 'block';
    let ok = 0, fail = 0;
    const remaining = [];
    for (let i = 0; i < queue.length; i++) {
      const it = queue[i];
      if (!it.selected || !it.name.trim()) { remaining.push(it); continue; }
      setStatus(`Uploading (${ok + fail + 1}/${targets.length}): ${it.name}`);
      try {
        await saver(it);
        ok++;
      } catch (e) {
        console.error('[SmartImport] upload failed:', it.name, e);
        fail++;
        remaining.push(it);
      }
      bar.style.width = Math.round(((ok + fail) / targets.length) * 100) + '%';
    }
    queue = remaining;
    renderQueue();
    prog.style.display = 'none';
    setStatus(`Uploaded ${ok} product(s) for admin approval${fail ? `, ${fail} failed` : ''}.`);
    toast(`Uploaded ${ok} products${fail ? ` (${fail} failed)` : ''}!`, fail && !ok ? 'error' : undefined);
    if (ok && typeof window.MFMerchantRefreshInventory === 'function') {
      try { window.MFMerchantRefreshInventory(); } catch (e) {}
    }
  }

  function closeModal() {
    stopCamera();
    if (modalEl) { modalEl.remove(); modalEl = null; }
  }

  function openModal(initialTab) {
    injectStyles();
    if (modalEl) closeModal();
    activeTab = initialTab || 'scan';
    modalEl = document.createElement('div');
    modalEl.className = 'mf-si-backdrop';
    modalEl.innerHTML = `
      <div class="mf-si-modal" role="dialog" aria-modal="true" aria-label="Smart Product Upload">
        <div class="mf-si-head">
          <h3>Smart Product Upload (QR · Barcode · Excel · PDF + AI)</h3>
          <button type="button" class="mf-si-close" id="mf-si-close" aria-label="Close">×</button>
        </div>
        <div class="mf-si-tabs">
          <button type="button" class="mf-si-tab${activeTab === 'scan' ? ' active' : ''}" data-tab="scan">📷 QR / Barcode Scan</button>
          <button type="button" class="mf-si-tab${activeTab === 'excel' ? ' active' : ''}" data-tab="excel">📊 Excel / CSV</button>
          <button type="button" class="mf-si-tab${activeTab === 'pdf' ? ' active' : ''}" data-tab="pdf">📄 PDF Upload</button>
        </div>
        <div class="mf-si-body">
          <div class="mf-si-panel${activeTab === 'scan' ? ' active' : ''}" data-panel="scan">
            <div class="mf-si-row">
              <button type="button" class="mf-si-btn primary" id="mf-si-cam-btn">Start Camera Scanner</button>
              <input type="text" class="mf-si-input" id="mf-si-manual-code" placeholder="Or type barcode / QR / medicine name">
              <button type="button" class="mf-si-btn" id="mf-si-lookup-btn">Lookup &amp; Add</button>
            </div>
            <div id="mf-si-qr-reader"></div>
          </div>

          <div class="mf-si-panel${activeTab === 'excel' ? ' active' : ''}" data-panel="excel">
            <div class="mf-si-drop" id="mf-si-excel-drop">
              <div style="font-size:15px;font-weight:700;margin-bottom:4px">Tap or drop Excel (.xlsx / .xls) or CSV file</div>
              <div style="font-size:12.5px;color:var(--muted,#64748b)">Columns auto-detected: Name, Brand, Generic, Category, MRP, Price, Stock, GST, RX, Image URL</div>
              <input type="file" id="mf-si-excel-input" accept=".xlsx,.xls,.csv" style="display:none">
            </div>
            <div style="margin-top:10px;text-align:right">
              <button type="button" class="mf-si-btn" id="mf-si-sample-csv">Download Sample CSV</button>
            </div>
          </div>

          <div class="mf-si-panel${activeTab === 'pdf' ? ' active' : ''}" data-panel="pdf">
            <div class="mf-si-drop" id="mf-si-pdf-drop">
              <div style="font-size:15px;font-weight:700;margin-bottom:4px">Tap or drop PDF Invoice / Medicine Price List</div>
              <div style="font-size:12.5px;color:var(--muted,#64748b)">Extracts product names &amp; prices into the queue below for review &amp; AI enrichment.</div>
              <input type="file" id="mf-si-pdf-input" accept=".pdf,application/pdf" style="display:none">
            </div>
          </div>

          <div class="mf-si-queue-head">
            <strong style="font-size:14px">Import Queue</strong>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" class="mf-si-btn ai" id="mf-si-ai-all">✨ AI Auto-Fill Details &amp; Images</button>
              <button type="button" class="mf-si-btn" id="mf-si-clear">Clear Queue</button>
            </div>
          </div>
          <div id="mf-si-queue-area"></div>
        </div>
        <div class="mf-si-foot">
          <div style="flex:1;min-width:200px">
            <div class="mf-si-status" id="mf-si-status">Ready. Scanned/imported items upload as Pending for admin approval.</div>
            <div class="mf-si-progress" id="mf-si-progress"><i></i></div>
          </div>
          <div style="display:flex;gap:8px">
            <button type="button" class="mf-si-btn" id="mf-si-cancel">Close</button>
            <button type="button" class="mf-si-btn primary" id="mf-si-upload-btn" disabled>Upload Selected (0)</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(modalEl);

    modalEl.addEventListener('click', (e) => { if (e.target === modalEl) closeModal(); });
    modalEl.querySelector('#mf-si-close').addEventListener('click', closeModal);
    modalEl.querySelector('#mf-si-cancel').addEventListener('click', closeModal);
    modalEl.querySelectorAll('.mf-si-tab').forEach(t => t.addEventListener('click', () => {
      stopCamera();
      activeTab = t.dataset.tab;
      modalEl.querySelectorAll('.mf-si-tab').forEach(x => x.classList.toggle('active', x === t));
      modalEl.querySelectorAll('.mf-si-panel').forEach(p => p.classList.toggle('active', p.dataset.panel === activeTab));
    }));
    modalEl.querySelector('#mf-si-cam-btn').addEventListener('click', startCamera);
    modalEl.querySelector('#mf-si-lookup-btn').addEventListener('click', async () => {
      const inp = modalEl.querySelector('#mf-si-manual-code');
      if (!inp.value.trim()) return;
      await addBarcodeProduct(inp.value.trim());
      inp.value = '';
    });
    modalEl.querySelector('#mf-si-manual-code').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); modalEl.querySelector('#mf-si-lookup-btn').click(); }
    });
    const exDrop = modalEl.querySelector('#mf-si-excel-drop');
    const exInp = modalEl.querySelector('#mf-si-excel-input');
    exDrop.addEventListener('click', () => exInp.click());
    exInp.addEventListener('change', (e) => { if (e.target.files[0]) handleExcelFile(e.target.files[0]); e.target.value = ''; });
    modalEl.querySelector('#mf-si-sample-csv').addEventListener('click', downloadSampleCsv);

    const pdfDrop = modalEl.querySelector('#mf-si-pdf-drop');
    const pdfInp = modalEl.querySelector('#mf-si-pdf-input');
    pdfDrop.addEventListener('click', () => pdfInp.click());
    pdfInp.addEventListener('change', (e) => { if (e.target.files[0]) handlePdfFile(e.target.files[0]); e.target.value = ''; });

    modalEl.querySelector('#mf-si-ai-all').addEventListener('click', aiFillAll);
    modalEl.querySelector('#mf-si-clear').addEventListener('click', () => { queue = []; renderQueue(); setStatus('Queue cleared.'); });
    modalEl.querySelector('#mf-si-upload-btn').addEventListener('click', uploadSelected);
    renderQueue();
  }

  window.MFSmartProductImport = { open: openModal, close: closeModal };
})();
