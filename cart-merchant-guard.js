/* MediFinder India — single-merchant cart guard.
 * Keeps the existing cart/checkout implementation and only prevents mixing sellers.
 * Database checkout functions independently enforce the same rule.
 */
(function () {
  'use strict';
  if (window.__mfMerchantCartGuardInstalled) return;
  window.__mfMerchantCartGuardInstalled = true;

  var originalAddToCart = window.addToCart;
  if (typeof originalAddToCart !== 'function') {
    console.error('[merchant-cart] existing addToCart function was not found; guard not installed');
    return;
  }

  function toast(message, type) {
    if (typeof window.showToast === 'function') window.showToast(message, type || 'info');
    else window.alert(message);
  }

  async function merchantIdFor(item) {
    var direct = item && (
      item.merchantId || item.merchant_id ||
      (item.dataset && (item.dataset.merchantId || item.dataset.merchant_id)) ||
      item['data-merchant-id']
    );
    if (direct !== undefined && direct !== null && String(direct).trim()) return String(direct).trim();

    var id = item && (item.id || item.medicine_id);
    if (!id || !window.supabaseClient) return '';
    var result = await window.supabaseClient
      .from('medicines')
      .select('merchant_id')
      .eq('id', id)
      .maybeSingle();
    if (result.error || !result.data || result.data.merchant_id == null) return '';
    return String(result.data.merchant_id);
  }

  window.addToCart = async function (product) {
    if (!product || !product.id) {
      toast('Product details could not be verified. Please refresh and try again.', 'error');
      return false;
    }

    // Restore a suspended Buy Now cart before applying a normal Add to Cart action.
    if (typeof window.mfRestoreBuyNowCart === 'function' &&
        window.__mfBuyNowCheckout) {
      try { window.mfRestoreBuyNowCart(); } catch (e) {}
    }

    var incomingMerchant = await merchantIdFor(product);
    if (!incomingMerchant) {
      toast('We could not verify this product seller. Please refresh the product before adding it.', 'error');
      return false;
    }

    var cart = Array.isArray(window.currentCart) ? window.currentCart : [];
    // currentCart is a top-level lexical binding in user.js, so read it directly when available.
    try { cart = currentCart; } catch (e) {}
    var existingMerchantIds = [];
    for (var i = 0; i < cart.length; i++) {
      var mid = await merchantIdFor(cart[i]);
      if (!mid) {
        toast('Your existing cart has an item whose seller cannot be verified. Remove it or refresh your cart before continuing.', 'error');
        return false;
      }
      if (existingMerchantIds.indexOf(mid) === -1) existingMerchantIds.push(mid);
    }

    if (existingMerchantIds.some(function (mid) { return mid !== incomingMerchant; })) {
      var accepted = window.confirm(
        'Your cart already contains products from another merchant.\n\n' +
        'One order can contain products from only one merchant.\n\n' +
        'Choose OK to clear the current cart and shop from this merchant, or Cancel to keep your current cart.'
      );
      if (!accepted) return false;

      try { currentCart = []; } catch (e) {}
      try { localStorage.setItem('medi_cart', '[]'); } catch (e) {}
      if (typeof window.mfSyncCartToServer === 'function') {
        var synced = await window.mfSyncCartToServer([]);
        if (synced === false) {
          toast('The cart could not be switched safely. Please try again.', 'error');
          return false;
        }
      }
      if (typeof window.updateCartNavBadge === 'function') window.updateCartNavBadge();
    }

    return originalAddToCart(product);
  };


  // Match the server-authoritative NimbusPost customer charge:
  // under ₹499, customer pays quote minus ₹30 (minimum ₹0), or ₹60 when
  // the actual courier quote is ₹100+; ₹499+ keeps the existing free-delivery rule.
  var originalStandardFee = window.getStandardDeliveryFee;
  if (typeof originalStandardFee === 'function') {
    window.getStandardDeliveryFee = function (tierDeliveryFee) {
      try {
        if (selectedDeliverySpeed === 'manual' && cartNimbusPostQuote &&
            Date.parse(cartNimbusPostQuote.expires_at || '') > Date.now()) {
          var subtotal = currentCart.reduce(function (sum, item) {
            return sum + (Number(item.price) * Number(item.qty));
          }, 0);
          var courierRate = Number(cartNimbusPostQuote.rate);
          if (subtotal >= 499) return 0;
          if (Number.isFinite(courierRate) && courierRate >= 0) {
            return courierRate >= 100 ? 60 : Math.max(0, courierRate - 30);
          }
        }
      } catch (e) {}
      return originalStandardFee(tierDeliveryFee);
    };
  }

  var originalRefreshQuote = window.refreshNimbusPostQuoteAndBill;
  if (typeof originalRefreshQuote === 'function') {
    window.refreshNimbusPostQuoteAndBill = async function (force) {
      var result = await originalRefreshQuote(force);
      try {
        if (cartNimbusPostQuote) {
          var subtotal = currentCart.reduce(function (sum, item) {
            return sum + (Number(item.price) * Number(item.qty));
          }, 0);
          var raw = Number(cartNimbusPostQuote.rate);
          var customerFee = subtotal >= 499 ? 0 : (raw >= 100 ? 60 : Math.max(0, raw - 30));
          var hint = document.getElementById('delivery-speed-hint');
          if (hint) {
            hint.textContent = 'NimbusPost confirmed: ' +
              (cartNimbusPostQuote.pickup_pincode || 'verified merchant warehouse') +
              ' → ' + (cartNimbusPostQuote.delivery_pincode || '') +
              ' · Courier ₹' + raw.toFixed(2) +
              ' · Customer delivery ₹' + customerFee.toFixed(2) +
              (cartNimbusPostQuote.quote_name ? ' · ' + cartNimbusPostQuote.quote_name : '');
          }
        }
      } catch (e) {}
      return result;
    };
  }

  console.info('[merchant-cart] single-merchant cart guard active');
})();
