const SB = process.env.SUPABASE_URL || 'https://rnpbglinkpsikeszcjcl.supabase.co';
const KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_Ogc4JOrhQXAl9zRTDU0y3g_oGnitfuZ';
const SITE = 'https://www.medifinderindia.com';
const COLS = 'id,product_name,name,brand_name,generic_name,category,sub_category,pack_size,manufacturer,mrp,selling_price,unit_price,stock_qty,description,image_url,image_url_2,image_url_3,image_url_4,is_rx,updated_at';
const STATIC_LASTMOD = '2026-12-23'; // canonical sitemap metadata updated
const STATIC_PAGES = [['/home.html', '1.0', 'weekly'], ['/login', '0.8', 'monthly'], ['/signup', '0.8', 'monthly'], ['/products', '0.9', 'daily'], ['/about', '0.8', 'monthly'], ['/grievance', '0.5', 'monthly'], ['/contact', '0.7', 'monthly'], ['/faq', '0.7', 'monthly'], ['/terms', '0.5', 'monthly'], ['/privacy', '0.5', 'monthly'], ['/refund', '0.5', 'monthly'], ['/info.html', '0.6', 'monthly']];

const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = s => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70);
const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.]/g, '')); return isFinite(n) ? n : 0; };
const money = n => '₹' + (Math.round(n * 100) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const nameOf = m => m.product_name || m.name || 'Product';
const imagesOf = m => [...new Set([m.image_url, m.image_url_2, m.image_url_3, m.image_url_4].filter(v => typeof v === 'string' && /^https?:\/\//i.test(v.trim())).map(v => v.trim()))];
const priceOf = m => num(m.selling_price) || num(m.unit_price) || num(m.mrp);
const urlOf = m => '/product/' + m.id + '-' + slug(nameOf(m));
const trunc = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : s; };

async function q(path) {
  const r = await fetch(SB + '/rest/v1/' + path, { headers: { apikey: KEY, Authorization: 'Bearer ' + KEY } });
  if (!r.ok) throw new Error('supabase ' + r.status);
  return r.json();
}
async function listAll() {
  // Page through the complete visible catalogue; Supabase REST responses can
  // be capped, so a single 1,000-row request can silently omit later products.
  const all = [], pageSize = 500, maxPages = 100;
  for (let page = 0; page < maxPages; page++) {
    const start = page * pageSize, end = start + pageSize - 1;
    const url = SB + '/rest/v1/medicines?select=' + COLS +
      '&is_visible=eq.true&order=updated_at.desc,id.asc&limit=' + pageSize;
    const response = await fetch(url, {
      headers: { apikey: KEY, Authorization: 'Bearer ' + KEY, Range: start + '-' + end }
    });
    if (!response.ok) throw new Error('supabase ' + response.status);
    const rows = await response.json();
    all.push(...rows);
    if (rows.length < pageSize) return all;
  }
  throw new Error('Product catalogue exceeds the safe pagination limit');
}

const CSS = `:root{--red:#e02020;--red-d:#b71c1c;--ink:#111827;--mut:#6b7280;--line:#e8ecf2;--bg:#f5f7fb}*{box-sizing:border-box}html,body{margin:0}body{font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;background:var(--bg);color:#1f2937;line-height:1.6}a{color:var(--red)}
.top{background:linear-gradient(90deg,#9f1515,#e02020,#9f1515);color:#fff;text-align:center;font-size:11.5px;font-weight:700;padding:7px 12px}
.head{display:flex;align-items:center;justify-content:space-between;gap:10px;background:#fff;padding:10px 16px;border-bottom:1px solid var(--line);position:sticky;top:0;z-index:5}
.brand{display:flex;align-items:center;gap:8px;text-decoration:none;color:var(--ink);font-weight:800}.brand img{width:34px;height:34px}.brand b{color:var(--red)}
.nav{display:flex;gap:6px;flex-wrap:wrap}.nav a{text-decoration:none;color:#4b5563;font-weight:700;font-size:13px;padding:8px 12px;border-radius:12px}.nav a:hover,.nav a.on{background:#fff4f4;color:var(--red)}
.wrap{max-width:1080px;margin:0 auto;padding:18px 14px 40px}h1{font-size:26px;margin:6px 0 4px;color:var(--ink)}.sub{color:var(--mut);margin:0 0 16px}
.crumbs{font-size:12.5px;color:var(--mut);margin:4px 0 10px}.crumbs a{text-decoration:none}
.chips{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 16px}.chips a{background:#fff;border:1px solid var(--line);border-radius:999px;padding:6px 13px;text-decoration:none;font-size:13px;font-weight:700;color:#374151}.chips a.on,.chips a:hover{background:var(--red);color:#fff;border-color:var(--red)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:14px}
.card{background:#fff;border:1px solid var(--line);border-radius:16px;overflow:hidden;text-decoration:none;color:inherit;display:flex;flex-direction:column;transition:.2s}.card:hover{box-shadow:0 10px 24px rgba(17,24,39,.08);transform:translateY(-2px)}
.card .im{aspect-ratio:1/1;background:#f3f4f6;display:flex;align-items:center;justify-content:center}.card img{width:100%;height:100%;object-fit:contain}
.card .bd{padding:10px 12px 14px}.card h3{font-size:14px;margin:0 0 3px;color:var(--ink);line-height:1.35}.card .mt{font-size:12px;color:var(--mut)}
.pr{font-weight:800;color:var(--ink)}.pr s{font-weight:500;color:#9ca3af;font-size:12px;margin-left:5px}.off{color:#0a7d3b;font-size:12px;font-weight:700;margin-left:5px}
.pd{display:grid;grid-template-columns:minmax(0,420px) 1fr;gap:26px;background:#fff;border:1px solid var(--line);border-radius:18px;padding:20px}
.pd .pic{background:#f3f4f6;border-radius:14px;aspect-ratio:1/1;display:flex;align-items:center;justify-content:center}.pd .pic img{width:100%;height:100%;object-fit:contain}
.pd .big{font-size:26px;font-weight:800;margin:6px 0}.tag{display:inline-block;font-size:12px;font-weight:700;border-radius:999px;padding:3px 10px;background:#ecfdf3;color:#0a7d3b}.tag.no{background:#fff1f1;color:var(--red)}
table.spec{border-collapse:collapse;width:100%;margin:12px 0;font-size:14px}.spec td{padding:7px 0;border-bottom:1px solid var(--line)}.spec td:first-child{color:var(--mut);width:38%}
.btn{display:inline-block;background:linear-gradient(135deg,#e02020,#ff5a5a);color:#fff;text-decoration:none;font-weight:800;padding:12px 22px;border-radius:14px;margin-top:6px}
.note{font-size:12.5px;color:var(--mut);background:#fff;border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin-top:16px}
.foot{background:#111827;color:#cbd5e1;font-size:13px;padding:22px 14px;text-align:center}.foot a{color:#fff;margin:0 8px;text-decoration:none}
.empty{background:#fff;border:1px dashed var(--line);border-radius:16px;padding:30px;text-align:center;color:var(--mut)}
@media(max-width:720px){.pd{grid-template-columns:1fr}h1{font-size:22px}}

/* Premium mobile-first shopping layout */
.head{flex-wrap:nowrap;gap:8px;padding:10px 12px}
.brand{flex:0 0 auto;gap:6px;white-space:nowrap}.brand img{width:32px;height:32px}.brand span{font-size:15px}
.nav{flex:1 1 auto;min-width:0;max-width:none;flex-wrap:nowrap;overflow-x:auto;white-space:nowrap;scrollbar-width:none;gap:2px}
.nav::-webkit-scrollbar{display:none}.nav a{flex:0 0 auto;font-size:12px;padding:8px 9px}
.head-cart{flex:0 0 38px;width:38px;height:38px;display:grid;place-items:center;border:1px solid #f1d5d8;border-radius:12px;background:#fff7f7;color:var(--red);text-decoration:none;font-size:16px}
.wrap{max-width:1120px;padding:16px 14px 96px}
.pd-shell{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:26px;background:#fff;border:1px solid var(--line);border-radius:22px;padding:22px;box-shadow:0 8px 30px rgba(20,30,50,.045)}
.pd-gallery{min-width:0}.pd-main-image{aspect-ratio:1/1;background:#fff;border:1px solid #f0f1f4;border-radius:18px;display:flex;align-items:center;justify-content:center;overflow:hidden}
.pd-main-image img{width:100%;height:100%;object-fit:contain}
.pd-thumbs{display:flex;gap:9px;overflow-x:auto;padding:10px 2px}
.pd-thumb{width:64px;height:64px;flex:0 0 64px;padding:4px;border:1px solid var(--line);background:#fff;border-radius:10px;cursor:pointer}
.pd-thumb.active{border:2px solid var(--red)}.pd-thumb img{width:100%;height:100%;object-fit:contain}
.pd-info{min-width:0;display:flex;flex-direction:column;align-items:flex-start}
.pd-info h1{font-size:clamp(22px,3vw,30px);line-height:1.3;letter-spacing:-.5px;margin:2px 0 8px}
.pd-brand{font-size:14px;color:var(--mut);margin-bottom:14px}
.pd-price-line{display:flex;align-items:baseline;flex-wrap:wrap;gap:9px;margin:5px 0 12px}
.pd-price{font-size:30px;font-weight:800;line-height:1.2;color:var(--ink)}.pd-mrp{font-size:16px;color:#9ca3af}
.pd-stock{display:inline-flex;align-items:center;gap:6px;padding:6px 11px;border-radius:999px;background:#ecfdf3;color:#087443;font-size:12px;font-weight:800}
.pd-stock.no{background:#fff1f1;color:var(--red)}.pd-pack{font-size:13px;color:#566174;margin:14px 0 4px}
.pd-actions{display:grid;grid-template-columns:1fr 1fr;gap:10px;width:100%;margin:18px 0 10px}
.pd-action{display:flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:12px 14px;border-radius:13px;text-decoration:none;font-size:14px;font-weight:800;text-align:center}
.pd-action.primary{background:linear-gradient(135deg,#e02020,#c5162e);color:#fff;box-shadow:0 7px 16px rgba(224,32,32,.18)}
.pd-action.secondary{background:#fff;border:1.5px solid #e02020;color:#c5162e}
.pd-full-detail{display:inline-flex;align-items:center;gap:7px;margin:8px 0 4px;color:#b71c1c;font-size:13px;font-weight:800;text-decoration:none}
.pd-trust{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.pd-trust span{background:#f7f8fa;border:1px solid #edf0f3;border-radius:10px;padding:8px 10px;font-size:11px;font-weight:700;color:#596273}
.pd-detail-sections{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:16px 0}
.pd-detail-sections details{background:#fff;border:1px solid var(--line);border-radius:14px;padding:14px 16px;min-width:0}
.pd-detail-sections details:first-child{grid-row:span 2}
.pd-detail-sections summary{cursor:pointer;list-style:none;font-size:14px;font-weight:800;color:var(--ink);display:flex;justify-content:space-between;gap:12px}
.pd-detail-sections summary::-webkit-details-marker{display:none}
.pd-detail-sections summary:after{content:'+';color:var(--red);font-size:18px;line-height:1}
.pd-detail-sections details[open] summary:after{content:'−'}
.pd-detail-sections p{font-size:13px;color:#586273;line-height:1.7;margin:12px 0 0}
.pd-detail-sections table{margin:10px 0 0}.pd-mobile-sticky{display:none}
@media(max-width:720px){
.head{padding:9px 10px;gap:5px}.brand img{width:29px;height:29px}.brand span{font-size:13px}
.nav{max-width:calc(100vw - 190px)}.nav a{font-size:11px;padding:7px 8px}
.head-cart{width:35px;height:35px;flex-basis:35px}.wrap{padding:12px 10px 104px}
.pd-shell{grid-template-columns:1fr;gap:15px;padding:12px;border-radius:17px}
.pd-main-image{aspect-ratio:1/1;max-height:430px}.pd-info h1{font-size:23px}.pd-price{font-size:28px}
.pd-detail-sections{grid-template-columns:1fr}.pd-detail-sections details:first-child{grid-row:auto}
.pd-mobile-sticky{position:fixed;z-index:20;left:0;right:0;bottom:0;display:grid;grid-template-columns:1fr 1fr;gap:9px;padding:10px 12px calc(10px + env(safe-area-inset-bottom));background:rgba(255,255,255,.97);border-top:1px solid var(--line);box-shadow:0 -8px 24px rgba(20,30,50,.09);backdrop-filter:blur(12px)}
.pd-mobile-sticky .pd-action{min-height:46px;margin:0}
}
@media(max-width:380px){.brand span{font-size:12px}.nav{max-width:calc(100vw - 174px)}.nav a{padding:7px 6px}}
`;

const NAVJS = `<script>(function(){var cache={};function ok(h){try{var u=new URL(h,location.href);if(u.origin!==location.origin)return null;var p=u.pathname;return(p==='/products'||/^\\/(product|category)\\/[^\\/]+$/.test(p))?p:null}catch(e){return null}}
function get(p){return cache[p]||(cache[p]=fetch(p,{credentials:'same-origin'}).then(function(r){if(!r.ok)throw 0;return r.text()}).then(function(t){return new DOMParser().parseFromString(t,'text/html')}))}
function swap(d){var s=function(x,r){return(r||document).querySelector(x)};s('main.wrap').innerHTML=s('main.wrap',d).innerHTML;document.title=d.title;
['meta[name="description"]:content','link[rel="canonical"]:href','meta[property="og:url"]:content','meta[name="robots"]:content'].forEach(function(z){var a=z.split(':'),n=s(a[0]),m=s(a[0],d);if(n&&m)n.setAttribute(a[1],m.getAttribute(a[1]))});
[].forEach.call(document.querySelectorAll('script[data-ld]'),function(e){e.remove()});[].forEach.call(d.querySelectorAll('script[data-ld]'),function(e){var n=document.createElement('script');n.type='application/ld+json';n.setAttribute('data-ld','1');n.textContent=e.textContent;document.head.appendChild(n)});
[].forEach.call(document.querySelectorAll('.nav a'),function(a){a.classList.toggle('on',ok(a.getAttribute('href'))===location.pathname||(a.getAttribute('href')==='/products'&&/^\\/(product|category)\\//.test(location.pathname)))})}
function go(p,push){get(p).then(function(d){if(push)history.pushState({},'',p);swap(d);window.scrollTo(0,0)}).catch(function(){location.href=p})}
document.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('[data-product-thumb]');if(b){var img=document.getElementById('product-main-image');if(img){img.src=b.getAttribute('data-src');document.querySelectorAll('[data-product-thumb]').forEach(function(x){x.classList.toggle('active',x===b)})}return}if(e.defaultPrevented||e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;var a=e.target.closest&&e.target.closest('a[href]');if(!a||a.target==='_blank')return;var p=ok(a.getAttribute('href'));if(!p)return;e.preventDefault();if(p!==location.pathname)go(p,true);else scrollTo(0,0)});
document.addEventListener('mouseover',function(e){var a=e.target.closest&&e.target.closest('a[href]');var p=a&&ok(a.getAttribute('href'));if(p)get(p)});
document.addEventListener('touchstart',function(e){var a=e.target.closest&&e.target.closest('a[href]');var p=a&&ok(a.getAttribute('href'));if(p)get(p)},{passive:true});
addEventListener('popstate',function(){var p=ok(location.href);if(p)go(p,false);else location.reload()})})();</script>`;

function layout({ title, desc, path, body, ld = [], robots = 'index, follow, max-image-preview:large', image, imageAlt }) {
  const url = SITE + path, full = trunc(title, 40) + ' | MediFinder India', img = image || SITE + '/og-image.png';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>${esc(full)}</title>
<meta name="description" content="${esc(desc)}"><meta name="robots" content="${robots}"><link rel="canonical" href="${url}">
<link rel="icon" href="/favicon.ico" sizes="any"><link rel="icon" type="image/png" sizes="96x96" href="/favicon-96.png"><link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png"><link rel="manifest" href="/manifest.json">
<meta property="og:type" content="website"><meta property="og:site_name" content="MediFinder India"><meta property="og:locale" content="en_IN"><meta property="og:url" content="${url}"><meta property="og:title" content="${esc(full)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:image" content="${esc(img)}"><meta property="og:image:alt" content="${esc(imageAlt || title)}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(full)}"><meta name="twitter:description" content="${esc(desc)}"><meta name="twitter:image" content="${esc(img)}"><meta name="twitter:image:alt" content="${esc(imageAlt || title)}">
<meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="theme-color" content="#e02020">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet">
${ld.map(o => '<script type="application/ld+json" data-ld="1">' + JSON.stringify(o).replace(/</g, '\\u003c') + '</script>').join('\n')}
<style>${CSS}</style></head><body>
<div class="top">24/7 Help Desk — Our support team is here for you, any time of day.</div>
<header class="head"><a class="brand" href="/home.html"><img src="/favicon.png" alt="MediFinder India logo"><span>MediFinder <b>India</b></span></a>
<nav class="nav" aria-label="Main navigation"><a href="/home.html">Home</a><a href="/products">Products</a><a href="/about">About</a><a href="/contact">Contact</a></nav><a class="head-cart" href="/home.html#cart" aria-label="Open shopping cart" title="Cart">🛒</a></header>
<main class="wrap">${body}</main>
<footer class="foot"><a href="/products">Products</a><a href="/about">About Us</a><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="/refund">Refund</a><a href="/contact">Contact</a><div style="margin-top:10px;font-size:12px;color:#94a3b8">&copy; 2026 MediFinder India. Products are supplied by licensed partner pharmacies and sellers.</div></footer>
${NAVJS}</body></html>`;
}

const card = m => {
  const p = priceOf(m), mrp = num(m.mrp), off = mrp > p && p > 0 ? Math.round((mrp - p) / mrp * 100) : 0;
  return `<a class="card" href="${urlOf(m)}"><div class="im">${imagesOf(m)[0] ? `<img src="${esc(imagesOf(m)[0])}" alt="${esc(nameOf(m) + (m.brand_name ? ' by ' + m.brand_name : '') + (m.pack_size ? ', ' + m.pack_size : ''))}" loading="lazy">` : ''}</div><div class="bd"><h3>${esc(nameOf(m))}</h3><div class="mt">${esc([m.brand_name, m.pack_size].filter(Boolean).join(' · '))}</div><div class="pr">${money(p)}${off ? `<s>${money(mrp)}</s><span class="off">${off}% off</span>` : ''}</div></div></a>`;
};
const crumbLd = items => ({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: items.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: String(c[0] || 'Page'), item: { '@id': SITE + (c[1] || '/') } })) });
const cats = list => { const m = {}; list.forEach(x => { if (x.category) { const s = slug(x.category); (m[s] = m[s] || { name: x.category, slug: s, n: 0 }).n++; } }); return Object.values(m).sort((a, b) => b.n - a.n); };
const chips = (cs, cur) => `<div class="chips"><a href="/products" class="${cur ? '' : 'on'}">All</a>${cs.map(c => `<a href="/category/${c.slug}" class="${cur === c.slug ? 'on' : ''}">${esc(c.name)} (${c.n})</a>`).join('')}</div>`;

const CATEGORY_COPY = {
  'diapers': 'Compare baby diaper listings by size, pack count, fit and the manufacturer details shown on the package. Check the size guidance and product label before choosing a pack. Availability, seller fulfilment and delivery estimates can vary by location and are confirmed at checkout. MediFinder India displays products from participating sellers; review the listing details and contact the seller or support team if you need help with an order.',
  'detergent-and-laundry': 'Browse laundry and cleaning essentials by product type, brand and pack size. Compare the quantity and product information shown in each listing, and follow the manufacturer instructions printed on the package. Availability, seller fulfilment, delivery areas and charges can change and are confirmed at checkout. MediFinder India helps customers discover products offered by participating sellers and partner pharmacies.',
  'household-items': 'Explore everyday household products from participating sellers. Use each listing to compare the product name, brand, pack size, description and current displayed price. Check the package label and usage directions before purchase. Product availability and delivery options depend on seller stock and your delivery location; final details are confirmed at checkout. Contact support if a listing needs clarification.',
  'syrup': 'Review each syrup listing for its product name, strength or formulation where provided, pack size, manufacturer and label information. Medicines should be used only as directed by a registered medical practitioner or pharmacist. Do not choose or change a medicine based only on an online description. Prescription requirements and supply are checked by the licensed partner pharmacy; stock and delivery are confirmed at checkout.',
  'tablet': 'Compare tablet listings using the product name, strength, pack size and manufacturer information shown on the page. Use medicines only on the advice of a qualified healthcare professional and follow the approved label or prescription. Prescription products are subject to verification by the licensed partner pharmacy. Product availability, seller fulfilment and delivery estimates are confirmed at checkout.',
  'tissue-and-paper': 'Browse tissue and paper essentials by brand, product type and pack information. Compare the quantity and details supplied in each listing before ordering. Products are offered by participating sellers, so availability, fulfilment and delivery options may vary by location. The final stock status, price and delivery charges are confirmed during checkout.'
};

function listPage(list, cs, cur) {
  const c = cur && cs.find(x => x.slug === cur);
  if (cur && !c) return null;
  const items = c ? list.filter(x => slug(x.category) === cur) : list;
  const title = c ? c.name : 'Medicines, Health & Household Products';
  const path = c ? '/category/' + cur : '/products';
  const h1 = c ? c.name : 'Products';
  const desc = c ? `Browse ${c.name} products on MediFinder India. Compare product details, pack information and availability from participating sellers in West Bengal.` : 'Browse medicines, health and household products from licensed partner pharmacies on MediFinder India. Search. Connect. Care.';
  const ld = [crumbLd(c ? [['Home', '/'], ['Products', '/products'], [c.name, path]] : [['Home', '/'], ['Products', '/products']]),
  { '@context': 'https://schema.org', '@type': 'CollectionPage', name: h1, url: SITE + path, mainEntity: { '@type': 'ItemList', itemListElement: items.slice(0, 50).map((m, i) => ({ '@type': 'ListItem', position: i + 1, url: SITE + urlOf(m), name: nameOf(m) })) } }];
  const intro = c ? (CATEGORY_COPY[cur] || `Browse ${c.name} products from participating sellers. Review each product listing and package details before ordering. Availability and delivery are confirmed at checkout.`) : 'Browse medicines, personal care and household essentials offered by participating sellers and licensed partner pharmacies on MediFinder India. Compare the product information, pack sizes and displayed prices on each listing. Delivery availability, seller fulfilment and final charges depend on your delivery PIN code and are confirmed at checkout. For medicine-related decisions, follow a qualified healthcare professional’s advice and the product label; online listings are not a substitute for medical consultation.';
  const body = `<div class="crumbs"><a href="/home.html">Home</a> › <a href="/products">Products</a>${c ? ' › ' + esc(c.name) : ''}</div><h1>${esc(h1)}</h1><p class="sub">${items.length} product${items.length === 1 ? '' : 's'} from licensed partner pharmacies and participating sellers. Order in the MediFinder India app.</p><section class="category-intro"><p>${esc(intro)}</p>${c ? '<p>Browse the available listings below for product-specific information. MediFinder India does not replace professional medical advice; for medicine-related questions, speak with a qualified healthcare professional.</p>' : ''}</section>${chips(cs, cur)}${items.length ? `<div class="grid">${items.map(card).join('')}</div>` : '<div class="empty">No products listed yet. Please check back soon.</div>'}`;
  return layout({ title, desc, path, body, ld, image: items[0] && items[0].image_url });
}
async function reviewSummary(id) {
  try {
    const rows = await q('product_reviews?select=id,rating,review_text,user_name,created_at&medicine_id=eq.' + encodeURIComponent(id) + '&reported=eq.false&order=created_at.desc&limit=100');
    const valid = rows.filter(r => Number(r.rating) >= 1 && Number(r.rating) <= 5);
    const count = valid.length;
    const average = count ? valid.reduce((sum, r) => sum + Number(r.rating), 0) / count : null;
    return { count, average, items: valid.filter(r => String(r.review_text || '').trim()).slice(0, 10) };
  } catch (_) {
    return { count: 0, average: null, items: [] };
  }
}

function productPage(m, list, reviews = { count: 0, average: null, items: [] }) {
  const p = priceOf(m), mrp = num(m.mrp), off = mrp > p && p > 0 ? Math.round((mrp - p) / mrp * 100) : 0, inStock = num(m.stock_qty) > 0;
  const name = nameOf(m), path = urlOf(m), cs = slug(m.category);
  const desc = trunc(m.description, 155) || `Buy ${name}${m.pack_size ? ' (' + m.pack_size + ')' : ''} at ${money(p)} on MediFinder India from a licensed partner pharmacy in West Bengal.`;
  const rows = [['Brand', m.brand_name], ['Manufacturer', m.manufacturer], ['Generic / type', m.generic_name], ['Pack size', m.pack_size], ['Category', m.category], ['Sub-category', m.sub_category]].filter(r => r[1]);
  const ld = [crumbLd([['Home', '/'], ['Products', '/products'], ...(m.category ? [[m.category, '/category/' + cs]] : []), [name, path]]),
  { '@context': 'https://schema.org', '@type': 'Product', name, image: imagesOf(m).length ? imagesOf(m) : undefined, description: trunc(m.description, 500) || undefined, brand: m.brand_name ? { '@type': 'Brand', name: m.brand_name } : undefined, category: m.category || undefined, sku: String(m.id), url: SITE + path, ...(reviews.count ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: reviews.average.toFixed(2), reviewCount: reviews.count, ratingCount: reviews.count, bestRating: 5, worstRating: 1 } } : {}), ...(reviews.items.length ? { review: reviews.items.map(r => ({ '@type': 'Review', author: { '@type': 'Person', name: String(r.user_name || 'Customer') }, datePublished: r.created_at ? new Date(r.created_at).toISOString().slice(0, 10) : undefined, reviewBody: String(r.review_text).slice(0, 2000), reviewRating: { '@type': 'Rating', ratingValue: Number(r.rating), bestRating: 5, worstRating: 1 } })) } : {}), offers: p > 0 ? { '@type': 'Offer', priceCurrency: 'INR', price: p.toFixed(2), availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock', itemCondition: 'https://schema.org/NewCondition', url: SITE + path } : undefined }];

  const appUrl = '/home.html?product=' + encodeURIComponent(m.id);
  const addUrl = appUrl + '&action=add';
  const buyUrl = appUrl + '&action=buy';
  const productImages = imagesOf(m);
  const gallery = productImages.length ? productImages : [];
  const body = `<div class="crumbs"><a href="/home.html">Home</a> › <a href="/products">Products</a>${m.category ? ' › <a href="/category/' + cs + '">' + esc(m.category) + '</a>' : ''} › ${esc(name)}</div>
<section class="pd-shell">
  <div class="pd-gallery">
    <div class="pd-main-image"><img id="product-main-image" src="${esc(gallery[0] || '')}" alt="${esc(name + (m.brand_name ? ' by ' + m.brand_name : '') + (m.pack_size ? ', ' + m.pack_size : ''))}" fetchpriority="high"></div>
    ${gallery.length > 1 ? '<div class="pd-thumbs" aria-label="Product images">' + gallery.map((src,i) => '<button type="button" class="pd-thumb ' + (i===0?'active':'') + '" data-product-thumb data-src="' + esc(src) + '" aria-label="View image ' + (i+1) + '"><img src="' + esc(src) + '" alt="" loading="lazy"></button>').join('') + '</div>' : ''}
  </div>
  <div class="pd-info">
    <h1>${esc(name)}</h1>
    ${m.brand_name ? '<div class="pd-brand">by ' + esc(m.brand_name) + (m.manufacturer ? ' · manufactured by ' + esc(m.manufacturer) : '') + '</div>' : (m.manufacturer ? '<div class="pd-brand">Manufactured by ' + esc(m.manufacturer) + '</div>' : '')}
    <div class="pd-price-line"><span class="pd-price">${money(p)}</span>${off ? '<s class="pd-mrp">' + money(mrp) + '</s><span class="off">' + off + '% off</span>' : ''}</div>
    <span class="pd-stock ${inStock ? '' : 'no'}">${inStock ? '✓ In stock' : 'Currently unavailable'}</span>
    ${m.pack_size ? '<p class="pd-pack">Pack size: <strong>' + esc(m.pack_size) + '</strong></p>' : ''}
    ${m.category ? '<p class="pd-pack">Category: ' + esc(m.category) + '</p>' : ''}
    ${inStock ? '<div class="pd-actions"><a class="pd-action secondary" href="' + addUrl + '">＋ Add to cart</a><a class="pd-action primary" href="' + buyUrl + '">⚡ Buy now</a></div>' : '<p class="note">This product is currently unavailable. Please browse other products.</p>'}
    <a class="pd-full-detail" href="${appUrl}">View complete product details <span>→</span></a>
    <div class="pd-trust"><span>✓ Secure checkout</span><span>✓ Live stock recheck</span><span>✓ Licensed partner seller</span></div>
    <div class="note">Products are supplied by participating licensed partner pharmacies or sellers. Final stock, seller approval, delivery availability and charges are rechecked in the MediFinder app before an order is confirmed.</div>
  </div>
</section>
<section class="pd-detail-sections">
  <details open><summary>Product information</summary>${rows.length ? '<table class="spec">' + rows.map(r => '<tr><td>' + esc(r[0]) + '</td><td>' + esc(r[1]) + '</td></tr>').join('') + '</table>' : '<p>Detailed product attributes will appear here when supplied by the catalogue partner.</p>'}</details>
  <details open><summary>Product description</summary><p>${m.description ? esc(m.description).replace(/\n+/g, '<br>') : 'Product details are provided by the catalogue partner. Check the pack label and consult a pharmacist if you need help.'}</p></details>
  <details><summary>Seller and delivery information</summary><p>Supplied by a participating seller or licensed partner pharmacy. Delivery availability, estimated time and delivery fees depend on your delivery address and are shown in the app checkout before you place an order.</p></details>
  <details><summary>Need help?</summary><p>Contact MediFinder India support at <a href="mailto:support@medifinderindia.com">support@medifinderindia.com</a> for assistance with an order or product listing.</p></details>
</section>
${reviews.count ? '<section class="pd-detail-sections"><details open><summary>Customer reviews (' + reviews.count + ') — ' + reviews.average.toFixed(1) + '/5</summary>' + (reviews.items.length ? reviews.items.map(r => '<p><strong>' + esc(r.user_name || 'Customer') + ' · ' + Number(r.rating).toFixed(1) + '/5</strong>' + (r.created_at ? ' · ' + esc(new Date(r.created_at).toLocaleDateString('en-IN')) : '') + '<br>' + esc(r.review_text) + '</p>').join('') : '<p>Customer ratings are available; written reviews have not been submitted yet.</p>') + '</details></section>' : ''}
${inStock ? '<div class="pd-mobile-sticky"><a class="pd-action secondary" href="' + addUrl + '">＋ Add to cart</a><a class="pd-action primary" href="' + buyUrl + '">⚡ Buy now</a></div>' : ''}`;
  const more = list.filter(x => x.id !== m.id && x.category === m.category).slice(0, 8);
  return layout({ title: name + (m.pack_size ? ' ' + m.pack_size : ''), desc, path, ld, image: imagesOf(m)[0], imageAlt: name + (m.brand_name ? ' by ' + m.brand_name : '') + (m.pack_size ? ', ' + m.pack_size : '') + ' product image', body: body + (more.length ? `<h2 style="margin:26px 0 12px">More in ${esc(m.category)}</h2><div class="grid">${more.map(card).join('')}</div>` : '') });
}

function notFound(res) {
  res.statusCode = 404; res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(layout({ title: 'Page not found', desc: 'This page could not be found.', path: '/products', robots: 'noindex, follow', body: '<h1>Page not found</h1><p class="sub">We could not find that page. <a href="/products">Browse all products</a>.</p>' }));
}

module.exports = async (req, res) => {
  const u = new URL(req.url, SITE), r = u.searchParams.get('r');
  try {
    if (r === 'sitemap') {
      const list = await listAll(), cs = cats(list), day = d => String(d || '').slice(0, 10) || new Date().toISOString().slice(0, 10), today = new Date().toISOString().slice(0, 10);
      const rows = STATIC_PAGES.map(s => [s[0], STATIC_LASTMOD, s[2], s[1]])
        .concat(cs.map(c => ['/category/' + c.slug, today, 'daily', '0.7']))
        .concat(list.map(m => [urlOf(m), day(m.updated_at), 'weekly', '0.6', m]));
      res.setHeader('Content-Type', 'application/xml; charset=utf-8'); res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
      return res.end('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n' + rows.map(x => { const m = x[4]; const imageTags = m ? imagesOf(m).map(src => `<image:image><image:loc>${esc(src)}</image:loc><image:title>${esc(nameOf(m))}</image:title></image:image>`).join('') : ''; return `  <url><loc>${SITE}${esc(x[0])}</loc><lastmod>${x[1]}</lastmod><changefreq>${x[2]}</changefreq><priority>${x[3]}</priority>${imageTags}</url>`; }).join('\n') + '\n</urlset>\n');
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=3600');
    if (r === 'products' || r === 'category') {
      const list = await listAll(), html = listPage(list, cats(list), r === 'category' ? slug(u.searchParams.get('slug')) : null);
      return html ? res.end(html) : notFound(res);
    }
    if (r === 'product') {
      const id = parseInt(String(u.searchParams.get('id') || '').split('-')[0], 10);
      if (!(id > 0)) return notFound(res);
      const row = await q('medicines?select=' + COLS + '&id=eq.' + id + '&is_visible=eq.true&limit=1');
      if (!row.length) return notFound(res);
      const m = row[0], canon = urlOf(m);
      if (u.searchParams.get('id') !== canon.split('/product/')[1]) { res.statusCode = 301; res.setHeader('Location', canon); return res.end(); }
      const [catalogue, reviews] = await Promise.all([listAll(), reviewSummary(m.id)]);
      return res.end(productPage(m, catalogue, reviews));
    }
    return notFound(res);
  } catch (e) {
    res.statusCode = 503; res.setHeader('Retry-After', '120'); res.setHeader('Content-Type', 'text/plain'); res.end('Temporarily unavailable');
  }
};
