/* MediFinder India — privacy-safe analytics default.
   The full-screen consent popup has been removed site-wide.
   Analytics and advertising storage remain denied; GTM is not loaded. */
(function () {
  'use strict';
  window.dataLayer = window.dataLayer || [];
  function gtag(){ window.dataLayer.push(arguments); }
  window.gtag = window.gtag || gtag;

  gtag('consent', 'default', {
    analytics_storage: 'denied',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    functionality_storage: 'granted',
    security_storage: 'granted'
  });
})();