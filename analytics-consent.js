/* MediFinder India — privacy-first Google Analytics consent + GTM loader.
   Default analytics consent is denied. GTM is loaded only after the default consent
   state is registered; the GA4 Google tag fires only after the visitor accepts analytics. */
(function () {
  'use strict';
  var GTM_ID = 'GTM-MX2BL7RS';
  var STORAGE_KEY = 'mf_analytics_consent_v1';
  var saved = null;
  try { saved = localStorage.getItem(STORAGE_KEY); } catch (e) {}

  window.dataLayer = window.dataLayer || [];
  function gtag(){ window.dataLayer.push(arguments); }
  window.gtag = window.gtag || gtag;

  var accepted = saved === 'accepted';
  gtag('consent', 'default', {
    analytics_storage: accepted ? 'granted' : 'denied',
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

  function updateConsent(grant) {
    gtag('consent', 'update', {
      analytics_storage: grant ? 'granted' : 'denied',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied'
    });
    try { localStorage.setItem(STORAGE_KEY, grant ? 'accepted' : 'rejected'); } catch (e) {}
    var panel = document.getElementById('mf-analytics-consent');
    if (panel) panel.remove();
    showManageButton();
  }

  function showManageButton() {
    // Keep the consent control unobtrusive: place it in the site footer instead
    // of showing a fixed floating pill on every page.
    if (document.getElementById('mf-consent-manage')) return;
    var footer = document.querySelector('footer, .footer, .foot');
    if (!footer) return;
    var manage = document.createElement('button');
    manage.id = 'mf-consent-manage';
    manage.type = 'button';
    manage.textContent = 'Privacy settings';
    manage.setAttribute('aria-label', 'Open analytics privacy settings');
    manage.style.cssText = 'display:inline-block;margin:8px 0;padding:4px 0;border:0;background:transparent;color:inherit;text-decoration:underline;font:inherit;font-size:12px;cursor:pointer;';
    manage.addEventListener('click', function () { showBanner(true); });
    footer.appendChild(manage);
  }

  function showBanner(force) {
    if (!force && saved) { showManageButton(); return; }
    if (document.getElementById('mf-analytics-consent')) return;
    var panel = document.createElement('section');
    panel.id = 'mf-analytics-consent';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'mf-consent-title');
    panel.style.cssText = 'position:fixed;left:14px;right:14px;bottom:14px;z-index:2147483001;max-width:560px;margin:0 auto;background:#fff;color:#202124;border:1px solid #e5e7eb;border-radius:16px;padding:18px;box-shadow:0 10px 40px rgba(0,0,0,.22);font:14px/1.5 Arial,sans-serif;';
    panel.innerHTML = '<div id="mf-consent-title" style="font-size:17px;font-weight:700;margin-bottom:7px;">Your privacy matters</div><p style="margin:0 0 14px;color:#555;">MediFinder India uses Google Analytics to understand website visits and improve the service. Analytics stays off unless you choose Accept. You can change this choice anytime in Privacy settings.</p><div style="display:flex;gap:9px;flex-wrap:wrap;"><button type="button" id="mf-consent-reject" style="flex:1;min-width:105px;border:1px solid #d1d5db;border-radius:10px;background:#fff;color:#333;padding:11px 14px;font-weight:700;">Reject</button><button type="button" id="mf-consent-accept" style="flex:1;min-width:130px;border:0;border-radius:10px;background:#d6334a;color:#fff;padding:11px 14px;font-weight:700;">Accept analytics</button></div>';
    document.body.appendChild(panel);
    document.getElementById('mf-consent-reject').addEventListener('click', function () { updateConsent(false); });
    document.getElementById('mf-consent-accept').addEventListener('click', function () { updateConsent(true); });
  }

  function init() {
    if (saved === 'accepted' || saved === 'rejected') showManageButton();
    else showBanner(false);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();