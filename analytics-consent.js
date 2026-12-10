/* MediFinder India — full-page analytics consent.
   Analytics remains denied until the visitor explicitly accepts. */
(function () {
  'use strict';
  var GTM_ID = 'GTM-MX2BL7RS';
  var STORAGE_KEY = 'mf_analytics_consent_v1';
  var saved = null;
  try { saved = localStorage.getItem(STORAGE_KEY); } catch (e) {}

  window.dataLayer = window.dataLayer || [];
  function gtag(){ window.dataLayer.push(arguments); }
  window.gtag = window.gtag || gtag;

  gtag('consent', 'default', {
    analytics_storage: saved === 'accepted' ? 'granted' : 'denied',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    functionality_storage: 'granted',
    security_storage: 'granted',
    wait_for_update: 500
  });

  var first = document.getElementsByTagName('script')[0];
  var loader = document.createElement('script');
  loader.async = true;
  loader.src = 'https://www.googletagmanager.com/gtm.js?id=' + encodeURIComponent(GTM_ID);
  if (first && first.parentNode) first.parentNode.insertBefore(loader, first);
  else document.head.appendChild(loader);

  function saveChoice(grant) {
    var choice = grant ? 'accepted' : 'rejected';
    try { localStorage.setItem(STORAGE_KEY, choice); } catch (e) {}
    gtag('consent', 'update', {
      analytics_storage: grant ? 'granted' : 'denied',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied'
    });
    saved = choice;
    var page = document.getElementById('mf-analytics-consent-page');
    if (page) page.remove();
    document.body.style.overflow = '';
  }

  function showConsentPage() {
    if (saved === 'accepted' || saved === 'rejected') return;
    if (document.getElementById('mf-analytics-consent-page')) return;

    var page = document.createElement('main');
    page.id = 'mf-analytics-consent-page';
    page.setAttribute('aria-labelledby', 'mf-consent-title');
    page.style.cssText = 'position:fixed;inset:0;z-index:2147483001;width:100%;height:100%;min-height:100dvh;overflow-y:auto;display:grid;place-items:center;box-sizing:border-box;padding:24px;background:radial-gradient(circle at 85% 10%,rgba(255,255,255,.22),transparent 28%),linear-gradient(145deg,#a9001d 0%,#df0628 54%,#f36b78 100%);font:15px/1.6 Arial,sans-serif;color:#202533;';
    page.innerHTML = `
      <section style="width:min(100%,520px);box-sizing:border-box;padding:clamp(24px,6vw,38px);border:1px solid rgba(255,255,255,.65);border-radius:26px;background:#fff;box-shadow:0 24px 70px rgba(60,0,12,.24);">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:28px;">
          <div style="display:grid;place-items:center;width:42px;height:42px;border-radius:14px;background:#fff0f2;color:#d90025;font-size:21px;"><i class="fa-solid fa-heart-pulse" aria-hidden="true"></i></div>
          <div style="font-size:15px;font-weight:900;letter-spacing:.3px;color:#202533;">MEDI<span style="color:#d90025;">FINDER</span> <span style="font-size:10px;color:#7c8492;">INDIA</span></div>
        </div>
        <div style="display:inline-flex;align-items:center;gap:7px;padding:6px 10px;border-radius:30px;background:#fff0f2;color:#c50024;font-size:10px;font-weight:800;letter-spacing:1px;text-transform:uppercase;"><i class="fa-solid fa-shield-halved"></i> Your privacy choices</div>
        <h1 id="mf-consent-title" style="margin:15px 0 10px;font-size:clamp(27px,6vw,34px);line-height:1.15;font-weight:800;color:#202533;">Your privacy matters</h1>
        <p style="margin:0 0 14px;color:#596273;font-size:14px;">MediFinder India would like to use Google Analytics to understand website visits and improve the service.</p>
        <p style="margin:0 0 24px;padding:13px 14px;border-left:3px solid #d90025;border-radius:0 10px 10px 0;background:#fff7f8;color:#596273;font-size:12px;">Analytics stays off unless you choose <strong>Accept analytics</strong>. If you choose Reject, analytics remains off. Your choice is saved on this device and this page will not appear again.</p>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <button type="button" id="mf-consent-reject" style="min-height:48px;border:1px solid #d9dee7;border-radius:12px;background:#fff;color:#333b49;padding:12px 14px;font-size:13px;font-weight:800;cursor:pointer;">Reject</button>
          <button type="button" id="mf-consent-accept" style="min-height:48px;border:0;border-radius:12px;background:#d90025;color:#fff;padding:12px 14px;font-size:13px;font-weight:800;cursor:pointer;box-shadow:0 7px 16px rgba(217,0,37,.2);">Accept analytics</button>
        </div>
        <p style="margin:18px 0 0;text-align:center;font-size:11px;color:#8b93a1;">Read our <a href="/privacy.html" style="color:#c50024;font-weight:700;text-decoration:underline;">Privacy Policy</a>.</p>
      </section>`;
    document.body.appendChild(page);
    document.body.style.overflow = 'hidden';
    document.getElementById('mf-consent-reject').addEventListener('click', function () { saveChoice(false); });
    document.getElementById('mf-consent-accept').addEventListener('click', function () { saveChoice(true); });
  }

  function init() {
    if (saved === 'accepted' || saved === 'rejected') return;
    showConsentPage();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();