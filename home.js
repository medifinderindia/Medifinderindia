/* MediFinder India Home Part 1 enhancement — supplementary UI only */
(function(){
 'use strict';
 function ready(fn){if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',fn);else fn();}
 ready(function(){
  var home=document.getElementById('page-home');if(!home||home.dataset.mfnewReady)return;home.dataset.mfnewReady='1';
  var header=document.getElementById('home-only-header');
  if(header&&!header.querySelector('.mf-new-brand')){
   var brand=document.createElement('div');brand.className='mf-new-brand';brand.innerHTML='<i class="fa-solid fa-heart-pulse mfbrand-mark" aria-hidden="true"></i><div class="mfbrand-name">MEDI<span>FINDER</span><small>India · Your Health, Our Priority</small></div>';
   header.insertBefore(brand,header.firstChild);
  }
  var oldHero=document.getElementById('mf-live-home-demo-structure');
  if(oldHero){
   var hero=document.createElement('section');hero.className='mf-new-hero';hero.setAttribute('aria-label','MediFinder India healthcare and medicine delivery');
   hero.innerHTML='<div class="hero-copy"><span class="hero-pill">Fast • Safe • Reliable</span><h1>MediFinder <em>India</em></h1><h2>Online Medicine &amp; Healthcare at Your Fingertips</h2><div class="hero-checks"><div><i class="fa-solid fa-circle-check"></i>Genuine Medicines</div><div><i class="fa-solid fa-circle-check"></i>Home Delivery</div><div><i class="fa-solid fa-circle-check"></i>Expert Healthcare Support</div></div><a class="mf-shop-cta" href="#mf-products" data-mfnew-shop>Shop Now →</a></div><div class="hero-visual"><img src="https://images.unsplash.com/photo-1559839734-2b71ea197ec2?auto=format&fit=crop&w=900&q=85" width="900" height="600" alt="Healthcare doctor smiling and ready to help"><i class="fa-solid fa-heart-pulse hero-heart" aria-hidden="true"></i></div>';
   oldHero.insertAdjacentElement('afterend',hero);oldHero.remove();
   hero.querySelector('[data-mfnew-shop]').addEventListener('click',function(e){e.preventDefault();var target=document.getElementById('mf-products');if(target)target.scrollIntoView({behavior:'smooth'});});
  }
  var categories=document.querySelector('#page-home .categories-section');
  if(categories&&!home.querySelector('.mf-new-brandstrip')){
   var strip=document.createElement('section');strip.className='mf-new-brandstrip';strip.innerHTML='<h2>SEARCH • CONNECT • CARE</h2><p>Your health in safe hands</p><div class="mf-new-chips"><span class="mf-new-chip"><i class="fa-solid fa-users"></i>Trusted by Thousands of Families</span><span class="mf-new-chip"><i class="fa-solid fa-shop"></i>Licensed Pharmacies Near You</span><span class="mf-new-chip"><i class="fa-solid fa-truck-fast"></i>Care That Reaches Your Doorstep</span><span class="mf-new-chip"><i class="fa-solid fa-shield-heart"></i>Genuine Medicines, Every Time</span></div>';
   categories.insertAdjacentElement('beforebegin',strip);
  }
  if(categories&&!home.querySelector('.mf-new-trust')){
   var trust=document.createElement('section');trust.className='mf-new-trust';trust.setAttribute('aria-label','MediFinder India trust benefits');trust.innerHTML='<div><i class="fa-solid fa-shield-check"></i>100% Genuine Products</div><div><i class="fa-solid fa-truck-fast"></i>Fast Delivery Across India</div><div><i class="fa-solid fa-headset"></i>24x7 Customer Support</div><div><i class="fa-solid fa-lock"></i>Secure &amp; Safe Payments</div><div><i class="fa-solid fa-rotate"></i>Easy Returns &amp; Refunds</div>';categories.insertAdjacentElement('afterend',trust);
  }
  var trust=document.querySelector('.mf-new-trust'),products=document.getElementById('mf-products');
  if(trust&&products&&!home.querySelector('.mf-new-promos')){
   var promos=document.createElement('section');promos.className='mf-new-promos';promos.setAttribute('aria-label','Offers and referral promotions');
   promos.innerHTML='<article class="mf-new-promo"><h3>Flat <strong>20% OFF</strong></h3><p>on Medicines</p><a href="#mf-products" data-promoshop>Shop Now →</a><img src="https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?auto=format&fit=crop&w=500&q=80" width="500" height="500" loading="lazy" alt="Medicine bottles and pharmacy products"></article><article class="mf-new-promo"><h3>Free Delivery</h3><p>On Orders Above ₹499</p><a href="#mf-products" data-promoshop>Order Now →</a><img src="https://images.unsplash.com/photo-1617347454431-f49d7ff5c3a1?auto=format&fit=crop&w=500&q=80" width="500" height="500" loading="lazy" alt="Delivery courier and delivery bag"></article><article class="mf-new-promo"><h3>Refer &amp; Earn</h3><strong>Get 100 Coins</strong><p>Invite Your Friends</p><a href="auth.html?panel=login">Refer Now →</a><img src="https://images.unsplash.com/photo-1513201099705-a9746e1e201f?auto=format&fit=crop&w=500&q=80" width="500" height="500" loading="lazy" alt="Gift box for referral rewards"></article>';
   products.insertAdjacentElement('afterend',promos);promos.querySelectorAll('[data-promoshop]').forEach(function(a){a.addEventListener('click',function(e){e.preventDefault();products.scrollIntoView({behavior:'smooth'});});});
  }
 });
})();