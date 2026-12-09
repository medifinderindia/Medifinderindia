(function (window, document) {
    'use strict';
    if (window.__mfGa4Initialized) return;
    window.__mfGa4Initialized = true;

    var measurementId = 'G-SMV1LJYMMQ';
    window.dataLayer = window.dataLayer || [];
    window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
    window.gtag('js', new Date());
    window.gtag('config', measurementId, {
        send_page_view: false,
        allow_google_signals: false,
        allow_ad_personalization_signals: false
    });

    var gaScript = document.createElement('script');
    gaScript.async = true;
    gaScript.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(measurementId);
    var firstScript = document.getElementsByTagName('script')[0];
    if (firstScript && firstScript.parentNode) firstScript.parentNode.insertBefore(gaScript, firstScript);
    else document.head.appendChild(gaScript);

    function sendPageView() {
        window.gtag('event', 'page_view', {
            page_title: document.title || 'MediFinder India',
            page_location: window.location.origin + window.location.pathname,
            page_path: window.location.pathname
        });
    }

    window.mfTrackEvent = function (eventName, details) {
        var allowedEvents = ['view_item', 'add_to_cart', 'begin_checkout', 'purchase',
            'lab_booking_started', 'lab_booking_completed',
            'nurse_booking_started', 'nurse_booking_completed',
            'ambulance_booking_started', 'ambulance_booking_completed'];
        if (allowedEvents.indexOf(eventName) === -1) return;
        details = details && typeof details === 'object' ? details : {};
        var safe = {};
        if (typeof details.currency === 'string' && /^[A-Z]{3}$/.test(details.currency)) safe.currency = details.currency;
        if (typeof details.value === 'number' && isFinite(details.value) && details.value >= 0) safe.value = details.value;
        if (Number.isInteger(details.item_count) && details.item_count >= 0) safe.item_count = details.item_count;
        if (['medicine', 'lab', 'nurse', 'ambulance'].indexOf(details.service_category) !== -1) safe.service_category = details.service_category;
        if (['COD', 'ONLINE'].indexOf(details.payment_method) !== -1) safe.payment_method = details.payment_method;
        window.gtag('event', eventName, safe);
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', sendPageView, { once: true });
    else sendPageView();
})(window, document);
