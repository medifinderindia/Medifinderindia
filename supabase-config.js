/* ---- session guard (idle auto-logout) ---- */
(function () {
    'use strict';
    if (window.__mfSessionGuard) return;
    window.__mfSessionGuard = true;

    var MF_MAX_IDLE_DAYS = 20;
    var KEY = 'mf_last_active';
    var DAY = 86400000;
    var ADMIN_EMAIL = 'medifinderindia@gmail.com';
    var EMS_PAGES = { ambulance_driver: 'ambulance-partner.html', nurse: 'nurse-patner.html', phlebotomist: 'blood-patner.html' };
    var AUTH_KEY_RE = /^sb-.*-auth-token$/;
    var LOGIN_TRACES = ['selected_role', 'selected_service_type', 'merchantSessionActive', 'userPhone', 'userName', 'admin_auth_in_progress', 'mf_pending_action', KEY];

    var _rm = Storage.prototype.removeItem;     // original, so cleanup never recurses

    function sbKeys() {
        var out = [];
        try {
            for (var i = 0; i < localStorage.length; i++) {
                var k = localStorage.key(i);
                if (k && /^sb-.*-auth-token/.test(k)) out.push(k);
            }
        } catch (e) {}
        return out;
    }
    function touch() { try { localStorage.setItem(KEY, String(Date.now())); } catch (e) {} }

    // ---- full local wipe (used by logout, idle logout, and any signOut) ----
    function wipeLoginTraces() {
        try { LOGIN_TRACES.forEach(function (k) { _rm.call(localStorage, k); }); } catch (e) {}
        try { sessionStorage.removeItem('mf_splash_shown'); sessionStorage.removeItem('mf_oauth_pending'); } catch (e) {}
    }
    // Catches EVERY supabase signOut (user.js, marchent.js, rider.js ... any page):
    // supabase-js removes the "sb-...-auth-token" key when the session ends.
    Storage.prototype.removeItem = function (k) {
        var r = _rm.apply(this, arguments);
        try { if (this === window.localStorage && AUTH_KEY_RE.test(String(k))) wipeLoginTraces(); } catch (e) {}
        return r;
    };

    // ---- read the stored session synchronously (no network) ----
    function readUser() {
        try {
            var keys = sbKeys();
            for (var i = 0; i < keys.length; i++) {
                var j = JSON.parse(localStorage.getItem(keys[i]) || 'null');
                if (!j) continue;
                if (j.currentSession) j = j.currentSession;
                if (j && (j.access_token || j.user)) return j.user || {};
            }
        } catch (e) {}
        return null;
    }
    // role + service_type -> own page. Returns null if it can't be known offline.
    function routeFor(user) {
        if (!user) return null;
        if (user.email === ADMIN_EMAIL && localStorage.getItem('admin_auth_in_progress') !== 'true') return 'admin.html';
        var role = localStorage.getItem('selected_role') || (user.user_metadata && user.user_metadata.role) || 'user';
        if (role === 'merchant') return 'marchent.html';
        if (role === 'delivery') return 'rider.html';
        if (role === 'service') {
            var st = localStorage.getItem('selected_service_type') || '';
            return EMS_PAGES[st] || null;       // unknown service type -> let the splash look it up
        }
        return 'user.html';
    }
    function tooManyRedirects() {
        try {
            var log = JSON.parse(sessionStorage.getItem('mf_guard_log') || '[]'), now = Date.now();
            log = log.filter(function (t) { return now - t < 6000; }); log.push(now);
            sessionStorage.setItem('mf_guard_log', JSON.stringify(log));
            return log.length > 4;
        } catch (e) { return false; }
    }
    function go(path) { if (!tooManyRedirects()) location.replace(path); }

    // ---- public API for every page ----
    window.mfRouteFromCache = function () { return routeFor(readUser()); };
    window.mfHasSession = function () { return sbKeys().length > 0; };
    window.mfLogout = async function (redirectTo) {
        try {
            var c = window.supabaseClient;
            if (c && c.auth) {
                await Promise.race([c.auth.signOut(), new Promise(function (r) { setTimeout(r, 3500); })]);
            }
        } catch (e) {}
        try { sbKeys().forEach(function (k) { _rm.call(localStorage, k); }); } catch (e) {}   // even if network failed
        wipeLoginTraces();
        location.replace(redirectTo || 'home.html');
    };

    var p = location.pathname.toLowerCase();
    var isHome = /(^|\/)home\.html$/.test(p);
    var isPublic = /(^|\/)(home|auth|index)\.html$/.test(p) || /\/$/.test(p);

    try {
        var keys = sbKeys();
        var last = Number(localStorage.getItem(KEY) || 0);

        if (keys.length && last && (Date.now() - last) > MF_MAX_IDLE_DAYS * DAY) {
            // idle too long -> local sign-out
            keys.forEach(function (k) { _rm.call(localStorage, k); });
            wipeLoginTraces();
            try { sessionStorage.setItem('mf_auth_notice', JSON.stringify({ msg: 'You were logged out automatically because you did not use MediFinder India for ' + MF_MAX_IDLE_DAYS + ' days. Please log in again.', type: 'error' })); } catch (e) {}
            if (!isPublic) { location.replace('home.html'); }
        } else if (keys.length) {
            touch();
            // (2) home.html is PUBLIC ONLY: a logged-in person is sent to their own page.
            if (isHome) {
                var dest = routeFor(readUser());
                go(dest || 'index.html');       // unknown service type -> splash resolves it from the DB
            }
        }
    } catch (e) {}

    // (4) Back/forward cache: never show a stale page after the session changed.
    window.addEventListener('pageshow', function (ev) {
        if (!ev.persisted) return;
        var has = sbKeys().length > 0;
        if (!isPublic && !has) { go('home.html'); }
        else if (isHome && has) { go(routeFor(readUser()) || 'index.html'); }
    });

    // keep "last active" fresh while the site is actually being used
    var lastWrite = Date.now();
    function tick() { if (sbKeys().length && Date.now() - lastWrite > 600000) { lastWrite = Date.now(); touch(); } }
    document.addEventListener('visibilitychange', function () { if (!document.hidden && sbKeys().length) { lastWrite = Date.now(); touch(); } });
    ['pointerdown', 'keydown', 'scroll'].forEach(function (ev) { document.addEventListener(ev, tick, { passive: true, capture: true }); });
    window.addEventListener('pagehide', function () { if (sbKeys().length) touch(); });
})();

/* ---- end session guard ---- */
// Supabase Configuration (URL & key loaded from supabase-constants.js)
const supabaseClient = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true } });

let otpInterval;
let loginOtpInterval;
let loginOtpExpiresAt = 0;
let signupOtpExpiresAt = 0;

function withTimeout(promise, ms = 20000) {
    let timer;
    return Promise.race([
        Promise.resolve(promise),
        new Promise((resolve) => {
            timer = setTimeout(() => resolve({ data: null, error: { message: '__TIMEOUT__' } }), ms);
        })
    ]).finally(() => clearTimeout(timer));
}

// Resets a submit button back to a clickable "Retry" state after a timeout,
// instead of leaving it permanently disabled/spinning.
function setButtonRetryState(btn, retryLabel) {
    if (!btn) return;
    btn.disabled = false;
    btn.innerHTML = retryLabel;
}

function formatPhoneToE164(phone) {
    let formatted = String(phone || '').trim();
    if (!formatted.startsWith('+')) {
        // plain digits from the +91 field: strip anything that is not a digit, drop a leading 91 / 0
        let d = formatted.replace(/\D/g, '');
        if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
        if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
        formatted = d;
    }
    if (!formatted.startsWith('+')) {
        if (formatted.startsWith('0')) {
            formatted = '+91' + formatted.slice(1);
        } else if (formatted.length === 10) {
            formatted = '+91' + formatted;
        }
    }
    return formatted;
}

function setAuthNotice(msg, type) {
    try { sessionStorage.setItem('mf_auth_notice', JSON.stringify({ msg: msg, type: type || 'error' })); } catch (e) {}
}
function flushAuthNotice() {
    try {
        const raw = sessionStorage.getItem('mf_auth_notice');
        if (!raw) return;
        sessionStorage.removeItem('mf_auth_notice');
        const n = JSON.parse(raw);
        if (n && n.msg && typeof showToast === 'function') showToast(n.msg, n.type || 'error');
    } catch (e) {}
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(flushAuthNotice, 150));
else setTimeout(flushAuthNotice, 150);

// Full-screen branded cover while we resolve the role after Google returns, so the
// visitor never sees a half-built / blank auth page. (No text-only "Logging in" page.)
function showAuthCover() {
    if (document.getElementById('mf-auth-cover')) return;
    const c = document.createElement('div');
    c.id = 'mf-auth-cover';
    c.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:#fff;display:flex;align-items:center;justify-content:center;';
    c.innerHTML = '<div style="width:46px;height:46px;border:4px solid #fde2e2;border-top-color:#D6334A;border-radius:50%;animation:mfspin .8s linear infinite"></div>' +
        '<style>@keyframes mfspin{to{transform:rotate(360deg)}}</style>';
    (document.body || document.documentElement).appendChild(c);
}
function hideAuthCover() {
    const c = document.getElementById('mf-auth-cover');
    if (c) c.remove();
}

async function mfSignupGate(email) {
    try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 8000);
        const res = await fetch(SUPABASE_URL + '/functions/v1/signup-gate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_KEY, 'Authorization': 'Bearer ' + SUPABASE_KEY },
            body: JSON.stringify({ email: String(email || '').trim() }),
            signal: ctrl.signal
        });
        clearTimeout(t);
        if (!res.ok) return { allowed: true, reason: 'gate_unreachable' }; // DB trigger still enforces
        return await res.json();
    } catch (e) { return { allowed: true, reason: 'gate_unreachable' }; }
}
// One real inbox = one account: a.b+x@gmail.com, ab@gmail.com, ab@googlemail.com are the SAME mailbox.
function mfCanonicalEmail(email) {
    let e = String(email || '').trim().toLowerCase();
    const at = e.lastIndexOf('@');
    if (at < 1) return e;
    let local = e.slice(0, at), domain = e.slice(at + 1);
    if (domain === 'googlemail.com') domain = 'gmail.com';
    if (domain === 'gmail.com') local = local.split('+')[0].replace(/\./g, '');
    else local = local.split('+')[0];
    return local + '@' + domain;
}
async function getRegisteredRole(email, phone) {
    try {
        const { data, error } = await withTimeout(supabaseClient.rpc('get_registered_role', {
            p_email: mfCanonicalEmail(email),
            p_phone: phone ? formatPhoneToE164(phone) : ''
        }), 8000);
        if (error) return null;
        return data || null;
    } catch (e) { return null; }
}

const roleRadioButtons = document.querySelectorAll('input[name="signup-role"]');
const dynamicPolicyLink = document.getElementById('dynamic-policy-link');
const loginPolicyLink = document.getElementById('login-dynamic-policy-link');
const loginPolicyRole = document.getElementById('login-policy-role');

function mfPolicyLabel(role) {
    if (role === 'merchant') return 'Merchant Policy';
    if (role === 'delivery') return 'Delivery Partner Policy';
    if (role === 'chamber_provider') return 'Chamber Provider Policy';
    if (role === 'service') return 'Healthcare Partner Policy';
    return 'User Policy';
}
function mfSyncAuthPolicy(role) {
    const label = mfPolicyLabel(role);
    if (dynamicPolicyLink) dynamicPolicyLink.textContent = label;
    if (loginPolicyLink) loginPolicyLink.textContent = label;
    if (loginPolicyRole) loginPolicyRole.textContent = role === 'chamber_provider' ? 'Chamber Provider' : role === 'service' ? 'Healthcare Partner' : role.charAt(0).toUpperCase() + role.slice(1);
}
if (roleRadioButtons) roleRadioButtons.forEach(radio => radio.addEventListener('change', e => mfSyncAuthPolicy(e.target.value)));
document.querySelectorAll('input[name="login-role"]').forEach(radio => radio.addEventListener('change', e => mfSyncAuthPolicy(e.target.value)));
try {
    if (new URLSearchParams(window.location.search).get('partner') === 'chamber_provider') mfSyncAuthPolicy('chamber_provider');
} catch (e) {}

// Helper Function: পলিসি টিক চেক করার জন্য
function checkPolicyAgreement() {
    const policyCheckbox = document.getElementById('policy-agree-checkbox');
    if (policyCheckbox && !policyCheckbox.checked) {
        const currentRole = document.querySelector('input[name="signup-role"]:checked').value;
        let roleName = mfPolicyLabel(currentRole);
        
        showToast(`Failed: Please read and approve the ${roleName}, Terms & Conditions to proceed.`, "error");
        return false;
    }
    return true;
}

supabaseClient.auth.onAuthStateChange(async (event, session) => {
    const path = window.location.pathname.toLowerCase();
    const isAuthPage = path.includes("auth.html");
    // OAuth providers may return to Supabase Site URL ("/") when a redirect URL
    // is not in the allow-list. Treat the splash/root and public landing pages as
    // post-login routing surfaces too; otherwise a successful login can remain
    // stranded on the public storefront instead of opening the user's portal.
    const isPostLoginLandingPage =
        isAuthPage || path === "/" || path.endsWith("/index.html") || path.endsWith("/home.html");
    const isPublicPage = isPostLoginLandingPage;

    const isGoogleOAuthCallback = window._mfGoogleOAuthPending === true;

    // Splash should play again on the next entry after a logout.
    if (event === 'SIGNED_OUT') {
        try { sessionStorage.removeItem('mf_splash_shown'); sessionStorage.removeItem('mf_oauth_pending'); } catch (e) {}
        ['selected_role','selected_service_type','merchantSessionActive','userPhone','userName','mf_last_active','mf_pending_action'].forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
        _roleUpdatePromise = null; _roleUpdateUserId = null;
    }

    if (event === "PASSWORD_RECOVERY" && session) {
        const newPassword = await new Promise(resolve => {
            const m = document.createElement('div');
            m.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);z-index:10000;display:flex;align-items:center;justify-content:center;';
            m.innerHTML = `<div style="background:#fff;border-radius:16px;padding:24px;width:90%;max-width:360px;text-align:center;">
                <h3 style="margin:0 0 12px;font-size:1rem;color:#2f3542;">New Password</h3>
                <input type="password" id="_pi" style="width:100%;padding:10px 12px;border:1px solid #ddd;border-radius:8px;font-size:0.9rem;margin-bottom:14px;outline:none;" placeholder="Enter your new secure password">
                <div style="display:flex;gap:10px;">
                    <button onclick="this.closest('div[style]').remove()" style="flex:1;padding:10px;border:1px solid #ddd;border-radius:8px;background:#fff;cursor:pointer;font-weight:600;">Cancel</button>
                    <button id="_po" style="flex:1;padding:10px;border:none;border-radius:8px;background:#D6334A;color:#fff;cursor:pointer;font-weight:600;">OK</button>
                </div>
            </div>`;
            document.body.appendChild(m);
            m.querySelector('#_pi').focus();
            m.querySelector('#_po').onclick = () => { const v = m.querySelector('#_pi').value.trim(); m.remove(); resolve(v || null); };
            m.onclick = (e) => { if (e.target === m) { m.remove(); resolve(null); } };
        });
        if (newPassword) {
            supabaseClient.auth.updateUser({ password: newPassword }).then(({ error }) => {
                if (error) showToast("Error updating password: " + error.message, "error");
                else {
                    showToast("Password updated successfully! Please log in.", "success");
                    supabaseClient.auth.signOut();
                    window.location.href = (window.location.pathname.includes('merchant-auth') || /^merchant\./i.test(window.location.hostname)) ? "merchant-auth.html?panel=login" : "auth.html?panel=login";
                }
            });
        }
        return;
    }

    const isSignInLikeEvent = event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED';

    if (session && isSignInLikeEvent) {
        if (isGoogleOAuthCallback) {
            return;
        }
        if (window._mfLoginInFlight) {
            return;
        }

        if (localStorage.getItem('admin_auth_in_progress') === 'true') {
            return;
        }
        const _isAdminSession = session.user.email === "medifinderindia@gmail.com";

        if (event === 'SIGNED_IN' && !_isAdminSession) {
            try {
                await handleOAuthUserRoleUpdate(session.user);
            } catch (e) {
                return; // role mismatch হলে already sign-out + toast হয়ে গেছে, এখানেই থামো
            }
        }

        if (session.user.email === "medifinderindia@gmail.com" && localStorage.getItem('admin_auth_in_progress') === 'true') {
            return;
        }

        if (localStorage.getItem('admin_auth_in_progress') === 'true') {
            return;
        }

        if (isPostLoginLandingPage) {
            redirectUserBasedOnRole(session.user);
        }
    } else if (!session && !isPublicPage) {
        // Don't immediately redirect - check if session is still loading
        setTimeout(() => {
            const currentPath = window.location.pathname.toLowerCase();
            const stillOnProtectedPage = !(currentPath.includes("auth.html") || currentPath.includes("home.html") || /\/(index\.html)?$/.test(currentPath));
            // Only redirect if we're still on a protected page after 2 seconds
            if (stillOnProtectedPage) {
                // Double check session before redirecting
                supabaseClient.auth.getSession().then(({ data: { session: s } }) => {
                    if (!s && !(window.mfHasSession && window.mfHasSession())) {
                        localStorage.removeItem('merchantSessionActive');
                        window.location.href = "home.html";
                    }
                }).catch(() => {});
            }
        }, 2000);
    }
});

function getPendingServiceType() {
    if (window.getMediFinderServiceProfile) {
        const t = window.getMediFinderServiceProfile().service_type;
        if (t) return t;
    }
    const select = document.getElementById('signup-service-type');
    if (select && select.value) return select.value;
    return localStorage.getItem('selected_service_type') || '';
}

// EMS Partner destinations. Each EMS service type lands on its own
// dedicated partner app (there is no generic service.html anymore).
const EMS_PARTNER_PAGES = {
    ambulance_driver: 'ambulance-partner.html',
    nurse: 'nurse-patner.html',
    phlebotomist: 'blood-patner.html'
};
function getServiceRedirectTarget(serviceType) {
    const t = serviceType || getPendingServiceType() || localStorage.getItem('selected_service_type') || '';
    return EMS_PARTNER_PAGES[t] || 'user.html';
}

async function upsertServiceProviderProfile(user, serviceType) {
    if (!serviceType) return;
    await supabaseClient.from('profiles').update({
        service_type: serviceType,
        availability: false,
        kyc_status: 'pending',
        updated_at: new Date().toISOString()
    }).eq('id', user.id);
}

let _roleUpdatePromise = null;
let _roleUpdateUserId = null;
function handleOAuthUserRoleUpdate(user) {
    if (!_roleUpdatePromise || _roleUpdateUserId !== user.id) {
        _roleUpdateUserId = user.id;
        _roleUpdatePromise = _handleOAuthUserRoleUpdateImpl(user).finally(function () {
            // one-shot hint, consumed (see loginWithGoogle)
            try { sessionStorage.removeItem('mf_oauth_role'); localStorage.removeItem('mf_oauth_role'); } catch (e) {}
        });
    }
    return _roleUpdatePromise;
}

async function _handleOAuthUserRoleUpdateImpl(user) {
    let _roleHint = '';
    try { _roleHint = sessionStorage.getItem('mf_oauth_role') || localStorage.getItem('mf_oauth_role') || ''; } catch (e) {}
    const savedRole = _roleHint || localStorage.getItem('selected_role') || 'user';
    console.log('[MediFinder] OAuth role resolve -> hint:', _roleHint || '(none)', '| selected_role:', localStorage.getItem('selected_role'), '| using:', savedRole);

    let _fresh = window._mfGoogleOAuthPending === true;
    try { _fresh = _fresh || sessionStorage.getItem('mf_oauth_pending') === '1'; } catch (e) {}

    const { data: existingProfile, error: _profErr } = await supabaseClient
        .from('profiles')
        .select('role')
        .eq('id', user.id)
        .maybeSingle();

    // If the profile could not be READ (network / token not ready / RLS) we do NOT know whether
    // this account already has a role. Never guess -> never write anything.
    // (This is how an ambulance/partner account could get re-created as "user".)
    if (_profErr) {
        console.warn('[MediFinder] profile read failed:', _profErr.message);
        if (_fresh) {
            setAuthNotice('Could not verify your account. Please check your connection and log in again.', 'error');
            localStorage.removeItem('selected_role');
            await supabaseClient.auth.signOut();
            throw new Error('profile_read_failed');
        }
        return; // already-signed-in session on a flaky network: leave it alone
    }

    const actualRole = existingProfile?.role;

    if (actualRole && !_fresh) {
        localStorage.setItem('selected_role', actualRole);
        return;
    }

    if (actualRole) {
        // This account already belongs to exactly ONE role — profiles.role is the truth.
        if (actualRole !== savedRole) {
            setAuthNotice(`This account is already registered as "${actualRole}". It cannot be used for the "${savedRole}" role. Please log in with the "${actualRole}" role.`, 'error');
            localStorage.removeItem('selected_role');
            await supabaseClient.auth.signOut();
            throw new Error('role_mismatch');
        }
        return; // role matches
    }

    // Brand-new auth user. Make sure this email/phone is not already owned by ANOTHER role
    // (covers the case where Supabase created a separate auth user for the same email).
    const owner = await getRegisteredRole(user.email, user.phone);
    if (owner && owner !== savedRole) {
        setAuthNotice(`This email is already registered as "${owner}". One email can only have one role. Please log in with the "${owner}" role.`, 'error');
        localStorage.removeItem('selected_role');
        await supabaseClient.auth.signOut();
        throw new Error('role_mismatch');
    }

    // First time — set the role once. Trust the role stored at signup (auth metadata) before localStorage.
    const newRole = (user.user_metadata && user.user_metadata.role) || savedRole;
    const { error: _updErr } = await supabaseClient.auth.updateUser({ data: { role: newRole } });
    if (_updErr) console.warn('[MediFinder] updateUser(role) failed:', _updErr.message);

    const { error: _profInsErr } = await supabaseClient.from('profiles').upsert({
        id: user.id,
        email: user.email || '',
        full_name: user.user_metadata?.full_name || user.user_metadata?.name || '',
        role: newRole,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
    }, { onConflict: 'id', ignoreDuplicates: true }); // insert-only: can never overwrite an existing role

    if (_profInsErr) {
        console.error('[MediFinder] profile create failed:', _profInsErr.message);
        setAuthNotice('Could not create your account profile. Please try again, or contact support if this keeps happening.', 'error');
        localStorage.removeItem('selected_role');
        await supabaseClient.auth.signOut();
        throw new Error('profile_create_failed');
    }

    if (newRole === 'merchant') {
        const { error: _mErr } = await supabaseClient.from('merchants').upsert({
            auth_user_id: user.id,
            merchant_name: user.user_metadata?.full_name || user.user_metadata?.name || 'New Merchant',
            email: user.email || '',
            status: 'active'
        }, { onConflict: 'auth_user_id' });
        if (_mErr) console.error('[MediFinder] merchants row create failed:', _mErr.message);
    }
    if (newRole === 'delivery') {
        const { error: _rErr } = await supabaseClient.from('riders').upsert({
            auth_user_id: user.id,
            name: user.user_metadata?.full_name || user.user_metadata?.name || 'New Rider',
            status: 'offline'
        }, { onConflict: 'auth_user_id' });
        if (_rErr) console.error('[MediFinder] riders row create failed:', _rErr.message);
    }
    if (newRole === 'service') {
        const serviceType = getPendingServiceType();
        await upsertServiceProviderProfile(user, serviceType);
        if (serviceType) localStorage.setItem('selected_service_type', serviceType);
    }
}

async function redirectUserBasedOnRole(user) {
    if (localStorage.getItem('admin_auth_in_progress') === 'true') {
        return;
    }

    // অ্যাডমিন ইমেইল হলে সরাসরি অ্যাডমিন প্যানেলে রিডাইরেক্ট
    if (
        user.email === 'medifinderindia@gmail.com' &&
        localStorage.getItem('admin_auth_in_progress') !== 'true'
    ) {
        window.location.href = "admin.html";
        return;
    }

    // The database profile is authoritative. Older accounts can have stale
    // user_metadata.role="user" even when profiles.role is chamber_provider.
    let profileRole = '';
    try {
        const { data: profile, error: profileError } = await supabaseClient
            .from('profiles')
            .select('role')
            .eq('id', user.id)
            .maybeSingle();
        if (!profileError && profile?.role) profileRole = String(profile.role).toLowerCase();
    } catch (e) {
        console.warn('[MediFinder] Could not load profile role for redirect:', e);
    }

    const metadataRole = String(user.user_metadata?.role || '').toLowerCase();
    const storedRole = String(localStorage.getItem('selected_role') || '').toLowerCase();
    const role = profileRole || metadataRole || storedRole || 'user';

    if (role === 'chamber_provider') {
        window.location.replace('chembar-portal.html');
    } else if (role === 'merchant') {
        localStorage.setItem('merchantSessionActive', 'true');
        window.location.replace('marchent.html');
    } else if (role === 'delivery') {
        window.location.replace('rider.html');
    } else if (role === 'service') {
        let serviceType = localStorage.getItem('selected_service_type') || '';
        if (!serviceType) {
            try {
                const { data: profile } = await supabaseClient
                    .from('profiles')
                    .select('service_type')
                    .eq('id', user.id)
                    .maybeSingle();
                if (profile?.service_type) serviceType = profile.service_type;
            } catch (e) {}
        }
        window.location.replace(getServiceRedirectTarget(serviceType));
    } else {
        window.location.replace('user.html');
    }
}

const signupForm = document.getElementById('signup-form');
if (signupForm) {
    signupForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        
        // ১. পলিসি এপ্রুভ চেক
        if (!checkPolicyAgreement()) return;
        
        const name = document.getElementById('signup-name').value;
        const email = document.getElementById('signup-email').value;
        const phone = document.getElementById('signup-phone').value;
        const password = document.getElementById('signup-password').value;
        const confirmPassword = document.getElementById('signup-confirm-password').value;
        const role = document.querySelector('input[name="signup-role"]:checked').value;
        const serviceType = role === 'service' ? getPendingServiceType() : '';

        // phone: exactly 10 digits (Indian mobile, +91 is fixed in the field)
        if (!(window.mfValidIndianPhone ? window.mfValidIndianPhone(phone) : /^[6-9]\d{9}$/.test(phone))) {
            showToast("Signup Failed: Please enter a valid 10-digit mobile number.", "error");
            const _pi = document.getElementById('signup-phone'); if (_pi) _pi.focus();
            return;
        }

        if (password !== confirmPassword) {
            showToast("Signup Failed: Passwords do not match! Please check your typing.", "error");
            return;
        }

        if (role === 'service' && !serviceType) {
            showToast("Signup Failed: Please select your service (Nurse, Ambulance Driver, or Phlebotomist).", "error");
            return;
        }

        localStorage.setItem('selected_role', role);
        if (serviceType) localStorage.setItem('selected_service_type', serviceType);

        const BLOCKED_ADMIN_EMAIL = "medifinderindia@gmail.com";
        if (email === BLOCKED_ADMIN_EMAIL) {
            showToast("Signup Failed: This email is not allowed for registration.", "error");
            return;
        }

        const signupBtn = signupForm.querySelector('button[type="submit"]');
        if (signupBtn) {
            signupBtn.disabled = true;
            signupBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Creating account...';
        }

        const _owner = await getRegisteredRole(email, phone);
        if (_owner) {
            showToast(_owner === role
                ? 'This email or phone is already registered. Please log in instead.'
                : `This email or phone is already registered as "${_owner}". One email/phone can only have one role. Please log in with the "${_owner}" role.`, 'error');
            window._mfLoginInFlight = false;
            if (signupBtn) {
                signupBtn.disabled = false;
                signupBtn.innerHTML = '<i class="fas fa-user-plus"></i> Sign Up';
            }
            return;
        }

        const _gate = await mfSignupGate(email);
        if (_gate && _gate.allowed === false) {
            showToast(_gate.message || 'Signup is not possible right now.', 'error');
            window._mfLoginInFlight = false;
            if (signupBtn) {
                signupBtn.disabled = false;
                signupBtn.innerHTML = '<i class="fas fa-user-plus"></i> Sign Up';
            }
            return;
        }

        // Referral code: if typed but not yet applied, verify it now so it is never silently lost
        const _refCode = ((document.getElementById('referral-code') || {}).value || '').trim().toUpperCase();
        if (_refCode) {
            if (localStorage.getItem('applied_referral_code') !== _refCode) {
                try {
                    const { data: _refOk, error: _refErr } = await withTimeout(supabaseClient.rpc('verify_referral_code', { p_code: _refCode }), 15000);
                    if (!_refErr && _refOk) {
                        localStorage.setItem('applied_referral_code', _refCode);
                    } else if (!_refErr && !_refOk) {
                        localStorage.removeItem('applied_referral_code');
                        showToast('Invalid or already-used referral code. Fix it or clear the field to continue.', 'error');
                        if (signupBtn) { signupBtn.disabled = false; signupBtn.innerHTML = '<i class="fas fa-user-plus"></i> Sign Up'; }
                        return;
                    }
                } catch (_e) { /* offline check: continue, the code stays saved below */ }
            }
            if (!localStorage.getItem('applied_referral_code')) localStorage.setItem('applied_referral_code', _refCode);
        } else {
            localStorage.removeItem('applied_referral_code');
        }

        // Stop the auth listener from racing us: this handler sends the person to THEIR role page itself
        window._mfLoginInFlight = true;

        const { data, error } = await withTimeout(supabaseClient.auth.signUp({
            email: email,
            password: password,
            options: {
                data: Object.assign({ full_name: name, phone_number: phone, role: role }, _refCode ? { referral_code: _refCode } : {}),
                // confirmation mail opens the login panel (not home) so the person lands on their role page after sign-in
                emailRedirectTo: window.location.origin + ((window.location.pathname.includes('merchant-auth') || /^merchant\./i.test(window.location.hostname)) ? '/merchant-auth.html' : '/auth.html') + '?panel=login' + (role === 'chamber_provider' ? '&partner=chamber_provider&next=chembar-portal.html' : '')
            }
        }));

        if (error) {
            window._mfLoginInFlight = false;
            if (error.message === '__TIMEOUT__') {
                showToast("Signup is taking too long. Please check your connection and tap Retry.", "error");
                window._mfLoginInFlight = false;
                setButtonRetryState(signupBtn, '<i class="fas fa-redo"></i> Retry Signup');
                return;
            }
            if (/Database error saving new user/i.test(error.message || '')) {
                showToast("Signup is not possible right now: either this mailbox is already registered, or today's signup limit (200) has been reached. Please log in, or try again tomorrow.", "error");
            } else {
                showToast("Signup Failed! Reason: " + error.message, "error");
            }
            window._mfLoginInFlight = false;
            if (signupBtn) {
                signupBtn.disabled = false;
                signupBtn.innerHTML = '<i class="fas fa-user-plus"></i> Sign Up';
            }
        } else if (data && data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
            // Supabase hides "email already exists" by returning a fake user with no identities.
            // Never write a profile for it.
            showToast('This email is already registered. Please log in with the role you originally signed up with.', 'error');
            window._mfLoginInFlight = false;
            if (signupBtn) {
                signupBtn.disabled = false;
                signupBtn.innerHTML = '<i class="fas fa-user-plus"></i> Sign Up';
            }
        } else {
            // ডাটাবেস ইনসার্ট লজিক এখানে শুরু হবে
            if (data && data.user) {
                const writes = [
                    supabaseClient.from('profiles').upsert({
                        id: data.user.id,
                        email: email,
                        phone: phone || '',
                        full_name: name,
                        role: role,
                        terms_accepted: true,
                        terms_accepted_at: new Date().toISOString(),
                        created_at: new Date().toISOString(),
                        updated_at: new Date().toISOString()
                    }, { onConflict: 'id', ignoreDuplicates: false }).then(() => {}).catch(() => {})
                ];

                if (role === 'merchant') {
                    writes.push(supabaseClient.from('merchants').insert([{
                        auth_user_id: data.user.id,
                        email: email,
                        merchant_name: name
                    }]).then(() => {}).catch(() => {}));
                }
                if (role === 'delivery') {
                    writes.push(supabaseClient.from('riders').upsert({
                        auth_user_id: data.user.id,
                        name: name || 'New Rider',
                        phone: phone || '',
                        status: 'offline'
                    }, { onConflict: 'auth_user_id' }).then(() => {}).catch(() => {}));
                }
                if (role === 'service') {
                    writes.push(upsertServiceProviderProfile(data.user, serviceType).catch(() => {}));
                    if (serviceType) localStorage.setItem('selected_service_type', serviceType);
                }
                await Promise.all(writes);
            }
            // ডাটাবেস ইনসার্ট লজিক শেষ

            showToast("Signup Successful!", "success");

            if (data.session) {
                // Email confirmation off (or auto-confirmed) — session is live, send them straight to their OWN role page
                localStorage.setItem('selected_role', role);
                if (serviceType) localStorage.setItem('selected_service_type', serviceType);
                const _roleUser = Object.assign({}, data.user, { user_metadata: Object.assign({}, data.user.user_metadata || {}, { role: role }) });
                setTimeout(() => redirectUserBasedOnRole(_roleUser), 500);
            } else {
                window._mfLoginInFlight = false;
                // Supabase requires email confirmation before a session exists
                showToast("Please check your email to verify your account, then log in.", "success");
                setTimeout(() => {
                    showView('login');
                    if (signupBtn) {
                        signupBtn.disabled = false;
                        signupBtn.innerHTML = '<i class="fas fa-user-plus"></i> Sign Up';
                    }
                }, 1200);
            }
        }
    });
}

function startOTPTimer() {
    const timerText = document.getElementById('otp-timer-text');
    const resendLink = document.getElementById('resend-otp-link');
    const verifyBtn = document.getElementById('verify-signup-otp-btn');
    const otpInput = document.getElementById('signup-otp-code');
    if (!timerText || !resendLink) return;

    signupOtpExpiresAt = Date.now() + 60000;
    timerText.style.display = "block";
    timerText.textContent = "Code expires in 60s";
    resendLink.style.display = "none";
    resendLink.setAttribute('aria-disabled', 'true');
    resendLink.style.pointerEvents = 'none';
    if (verifyBtn) verifyBtn.disabled = false;

    clearInterval(otpInterval);
    otpInterval = setInterval(() => {
        const timeLeft = Math.max(0, Math.ceil((signupOtpExpiresAt - Date.now()) / 1000));
        if (timeLeft > 0) {
            timerText.textContent = `Code expires in ${timeLeft}s`;
            return;
        }
        clearInterval(otpInterval);
        timerText.textContent = "Code expired. Request a new OTP.";
        if (otpInput) otpInput.value = '';
        if (verifyBtn) verifyBtn.disabled = true;
        resendLink.style.display = "block";
        resendLink.removeAttribute('aria-disabled');
        resendLink.style.pointerEvents = 'auto';
    }, 250);
}

const sendSignupOtpBtn = document.getElementById('send-signup-otp-btn');
if (sendSignupOtpBtn) {
    sendSignupOtpBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        
        // ১. পলিসি এপ্রুভ চেক 
        if (!checkPolicyAgreement()) return;

        const phone = document.getElementById('phone-signup-number').value;
        const name = document.getElementById('otp-name').value;
        const role = document.querySelector('input[name="signup-role"]:checked').value;
        const serviceType = role === 'service' ? getPendingServiceType() : '';

        if (!phone || !name) {
            showToast("Signup Failed: Please enter Name and Phone number first!", "error");
            return;
        }
        if (window.mfValidIndianPhone && !window.mfValidIndianPhone(phone)) {
            showToast("Please enter a valid 10-digit mobile number.", "error");
            return;
        }

        if (role === 'service' && !serviceType) {
            showToast("Signup Failed: Please select your service (Nurse, Ambulance Driver, or Phlebotomist).", "error");
            return;
        }

        localStorage.setItem('selected_role', role);
        if (serviceType) localStorage.setItem('selected_service_type', serviceType);

        const _phoneOwner = await getRegisteredRole('', phone);
        if (_phoneOwner) {
            showToast(_phoneOwner === role
                ? 'This phone number is already registered. Please log in instead.'
                : `This phone number is already registered as "${_phoneOwner}". One phone can only have one role. Please log in with the "${_phoneOwner}" role.`, 'error');
            return;
        }

        const _sendLabel = sendSignupOtpBtn.innerHTML;
        sendSignupOtpBtn.disabled = true;
        sendSignupOtpBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Sending...';

        const { data, error } = await withTimeout(supabaseClient.auth.signInWithOtp({
            phone: formatPhoneToE164(phone),
            options: {
                data: { full_name: name, role: role }
            }
        }));

        sendSignupOtpBtn.disabled = false;
        sendSignupOtpBtn.innerHTML = _sendLabel;

        if (error) {
            showToast(error.message === '__TIMEOUT__'
                ? "OTP request timed out. Please check your connection and try again."
                : "OTP Send Failed! Reason: " + error.message, "error");
        } else {
            showToast("OTP Sent Successfully!", "success");
            document.getElementById('signup-otp-wrapper').classList.remove('hidden-section');
            startOTPTimer();
        }
    });
}

const resendOtpLink = document.getElementById('resend-otp-link');
if (resendOtpLink) {
    resendOtpLink.addEventListener('click', async (e) => {
        e.preventDefault();
        const phone = document.getElementById('phone-signup-number').value;

        if (!signupOtpExpiresAt || Date.now() < signupOtpExpiresAt) {
            showToast("Please wait until the current OTP expires before requesting another.", "info");
            return;
        }
        if (resendOtpLink.dataset.busy === '1') return;
        resendOtpLink.dataset.busy = '1';
        resendOtpLink.style.pointerEvents = 'none';
        const { error } = await supabaseClient.auth.signInWithOtp({ phone: formatPhoneToE164(phone) });
        resendOtpLink.dataset.busy = '0';
        resendOtpLink.style.pointerEvents = '';
        if (error) {
            showToast("Resend OTP Failed! Reason: " + error.message, "error");
        } else {
            const input = document.getElementById('signup-otp-code');
            if (input) input.value = '';
            showToast("A new OTP has been sent successfully!", "success");
            startOTPTimer();
        }
    });
}

const verifySignupOtpBtn = document.getElementById('verify-signup-otp-btn');
if (verifySignupOtpBtn) {
    verifySignupOtpBtn.addEventListener('click', async () => {
        const phone = document.getElementById('phone-signup-number').value;
        const token = document.getElementById('signup-otp-code').value;
        const name = document.getElementById('otp-name')?.value || '';
        const role = document.querySelector('input[name="signup-role"]:checked')?.value || 'user';
        const serviceType = role === 'service' ? getPendingServiceType() : '';

        if (!signupOtpExpiresAt || Date.now() >= signupOtpExpiresAt) {
            if (document.getElementById('signup-otp-code')) document.getElementById('signup-otp-code').value = '';
            if (verifySignupOtpBtn) verifySignupOtpBtn.disabled = true;
            showToast("This OTP has expired. Please request a new code.", "error");
            return;
        }

        if (!token || !/^\\d{6}$/.test(token)) {
            showToast("Please enter a valid OTP code!", "error");
            return;
        }

        // Format phone
        let formattedPhone = formatPhoneToE164(phone);

        verifySignupOtpBtn.disabled = true;
        verifySignupOtpBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Verifying...';

        const { data, error } = await supabaseClient.auth.verifyOtp({
            phone: formattedPhone,
            token: token,
            type: 'sms'
        });

        if (error) {
            showToast("OTP Verification Failed! Reason: " + error.message, "error");
            verifySignupOtpBtn.disabled = false;
            verifySignupOtpBtn.innerHTML = '<i class="fas fa-check-circle"></i> Verify & Signup';
        } else {
            // OTP Verified - create profile
            try {
                const user = data.user;
                if (user) {
                    const { data: _ex, error: _exErr } = await supabaseClient.from('profiles').select('role').eq('id', user.id).maybeSingle();
                    if (_exErr) {
                        await supabaseClient.auth.signOut();
                        showToast('Could not verify your account. Please try again.', 'error');
                        verifySignupOtpBtn.disabled = false;
                        verifySignupOtpBtn.innerHTML = '<i class="fas fa-check-circle"></i> Verify & Signup';
                        return;
                    }
                    if (_ex && _ex.role && _ex.role !== role) {
                        await supabaseClient.auth.signOut();
                        showToast(`This number is already registered as "${_ex.role}". Please log in with the "${_ex.role}" role.`, 'error');
                        verifySignupOtpBtn.disabled = false;
                        verifySignupOtpBtn.innerHTML = '<i class="fas fa-check-circle"></i> Verify & Signup';
                        return;
                    }
                    // Upsert profile with name
                    await supabaseClient.from('profiles').upsert({
                        id: user.id,
                        email: user.email || '',
                        phone: formattedPhone,
                        full_name: name,
                        role: role,
                        terms_accepted: true,
                        terms_accepted_at: new Date().toISOString(),
                        created_at: new Date().toISOString(),
                        updated_at: new Date().toISOString()
                    }, { onConflict: 'id' });

                    // Update user metadata
                    await supabaseClient.auth.updateUser({
                        data: { full_name: name, role: role }
                    });

                    // Create role-specific records
                    if (role === 'merchant') {
                        await supabaseClient.from('merchants').upsert({
                            auth_user_id: user.id,
                            merchant_name: name || 'New Merchant',
                            email: user.email || '',
                            phone: formattedPhone,
                            status: 'active'
                        }, { onConflict: 'auth_user_id' });
                    }

                    if (role === 'delivery') {
                        await supabaseClient.from('riders').upsert({
                            auth_user_id: user.id,
                            name: name || 'New Rider',
                            phone: formattedPhone,
                            status: 'offline'
                        }, { onConflict: 'auth_user_id' });
                    }

                    if (role === 'service') {
                        await upsertServiceProviderProfile(user, serviceType);
                    }
                }
            } catch (profileErr) {
                console.warn('[MediFinder] profile write after OTP signup failed:', profileErr);
            }

            localStorage.setItem('selected_role', role);
            localStorage.setItem('userPhone', formattedPhone);
            localStorage.setItem('userName', name);
            if (serviceType) localStorage.setItem('selected_service_type', serviceType);

            verifySignupOtpBtn.innerHTML = '<i class="fas fa-check-circle"></i> Verified!';

            // Redirect based on the verified account role.
            if (role === 'chamber_provider') {
                window.location.replace('chembar-portal.html');
            } else if (role === 'merchant') {
                window.location.replace('marchent.html');
            } else if (role === 'delivery') {
                window.location.replace('rider.html');
            } else if (role === 'service') {
                window.location.replace(getServiceRedirectTarget(serviceType));
            } else {
                window.location.replace('user.html');
            }
        }
    });
}

const loginForm = document.getElementById('login-form');
if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        
        const email = document.getElementById('login-email').value;
        const password = document.getElementById('login-password').value;
        const roleChecked = document.querySelector('input[name="login-role"]:checked');
        const requestedPartnerRole = new URLSearchParams(window.location.search).get('partner');
        const role = requestedPartnerRole === 'chamber_provider' ? 'chamber_provider' : (roleChecked ? roleChecked.value : 'user');
        if (requestedPartnerRole === 'chamber_provider') {
            const chamberRoleInput = document.getElementById('login-role-chamber');
            if (chamberRoleInput) chamberRoleInput.checked = true;
            localStorage.setItem('selected_role', 'chamber_provider');
            mfSyncAuthPolicy('chamber_provider');
        }

        if (email === "medifinderindia@gmail.com") {
            showToast("Login Failed: Admin access is restricted. Use the Admin Panel.", "error");
            return;
        }

        const loginBtn = loginForm.querySelector('button[type="submit"]');
        if (loginBtn) {
            loginBtn.disabled = true;
            loginBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Logging in...';
        }

        // Verify the actual profile after authentication. Avoid a separate role RPC
        // before sign-in so a slow role lookup cannot hold the Login button spinning.
        window._mfLoginInFlight = true;
        localStorage.setItem('selected_role', role);

        const { data, error } = await withTimeout(supabaseClient.auth.signInWithPassword({
            email: email,
            password: password,
        }), 15000);

        if (error) {
            if (error.message === '__TIMEOUT__') {
                window._mfLoginInFlight = false;
                showToast("Login is taking too long. Please check your connection and tap Retry.", "error");
                setButtonRetryState(loginBtn, '<i class="fas fa-redo"></i> Retry Login');
                return;
            }
            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!emailRegex.test(email)) {
                showToast("Please enter a valid email id!", "error");
            } else {
                let emailExists = null;
                try {
                    const { data: existsData } = await supabaseClient.rpc('check_email_exists', { p_email: email.trim().toLowerCase() });
                    emailExists = existsData;
                } catch (rpcErr) {
                    emailExists = null; // RPC না থাকলে/ফেইল করলে নিচের fallback ব্যবহার হবে
                }

                if (emailExists === false) {
                    showToast("No account found with this email. Please check and try again, or sign up first.", "error");
                } else if (emailExists === true) {
                    showToast("Incorrect password! Please try again.", "error");
                } else {
                    // RPC না থাকলে Supabase-এর generic মেসেজ দেখাও
                    showToast("Login Failed! Reason: " + error.message, "error");
                }
            }
            if (loginBtn) {
                loginBtn.disabled = false;
                loginBtn.innerHTML = '<i class="fas fa-sign-in-alt"></i> Login Now';
            }
        } else {
            const user = data.user;
            try {
                const { data: existingProfile, error: _profReadErr } = await withTimeout(
                    supabaseClient.from('profiles')
                        .select('role, service_type')
                        .eq('id', user.id)
                        .maybeSingle(),
                    8000
                );
                if (_profReadErr?.message === '__TIMEOUT__') {
                    window._mfLoginInFlight = false;
                    await supabaseClient.auth.signOut();
                    showToast("Account verification timed out. Please retry when your connection is stable.", "error");
                    if (loginBtn) { loginBtn.disabled = false; loginBtn.innerHTML = '<i class="fas fa-sign-in-alt"></i> Login Now'; }
                    return;
                }

                // Could not read the profile -> do not guess a role and do not write anything.
                if (_profReadErr) {
                    window._mfLoginInFlight = false;
                    await supabaseClient.auth.signOut();
                    showToast("Could not verify your account. Please check your connection and log in again.", "error");
                    if (loginBtn) {
                        loginBtn.disabled = false;
                        loginBtn.innerHTML = '<i class="fas fa-sign-in-alt"></i> Login Now';
                    }
                    return;
                }

                const actualRole = existingProfile?.role;

                if (actualRole && actualRole !== role) {
                    // ভুল রোল সিলেক্ট করে লগইন করার চেষ্টা — ব্লক করো
                    window._mfLoginInFlight = false;
                    localStorage.removeItem('selected_role');
                    await supabaseClient.auth.signOut();
                    showToast(`This account is registered as "${actualRole}". Please select the "${actualRole}" role and log in again.`, "error");
                    if (loginBtn) {
                        loginBtn.disabled = false;
                        loginBtn.innerHTML = '<i class="fas fa-sign-in-alt"></i> Login Now';
                    }
                    return;
                }

                const finalRole = actualRole || role;
                const finalServiceType = existingProfile?.service_type || '';

                const profileUpsert = actualRole ? Promise.resolve() : supabaseClient.from('profiles').upsert({
                    id: user.id,
                    email: user.email || email,
                    phone: user.phone || '',
                    role: finalRole,
                    updated_at: new Date().toISOString()
                }, { onConflict: 'id', ignoreDuplicates: true });

                const extraWrites = [];
                if (!actualRole && finalRole === 'merchant') {
                    extraWrites.push(supabaseClient.from('merchants').upsert({
                        auth_user_id: user.id,
                        merchant_name: user.user_metadata?.full_name || user.user_metadata?.name || 'New Merchant',
                        email: user.email || email,
                        status: 'active',
                        updated_at: new Date().toISOString()
                    }, { onConflict: 'auth_user_id' }));
                }
                if (!actualRole && finalRole === 'delivery') {
                    extraWrites.push(supabaseClient.from('riders').upsert({
                        auth_user_id: user.id,
                        name: user.user_metadata?.full_name || user.user_metadata?.name || 'New Rider',
                        email: user.email || email,
                        status: 'offline',
                        updated_at: new Date().toISOString()
                    }, { onConflict: 'auth_user_id' }));
                }
                const writeResult = await withTimeout(Promise.all([profileUpsert, ...extraWrites]), 8000);
                if (writeResult?.error?.message === '__TIMEOUT__') {
                    window._mfLoginInFlight = false;
                    await supabaseClient.auth.signOut();
                    showToast("Account setup timed out. Please retry; no duplicate account will be created.", "error");
                    if (loginBtn) { loginBtn.disabled = false; loginBtn.innerHTML = '<i class="fas fa-sign-in-alt"></i> Login Now'; }
                    return;
                }

                localStorage.setItem('selected_role', finalRole);
                if (finalServiceType) localStorage.setItem('selected_service_type', finalServiceType);

                showToast("Login successful! Redirecting...", "success");

                // Redirect based on the ACTUAL (verified) role
                setTimeout(() => {
                    if (finalRole === 'chamber_provider') {
                        window.location.replace('chembar-portal.html');
                    } else if (finalRole === 'merchant') {
                        window.location.replace('marchent.html');
                    } else if (finalRole === 'delivery') {
                        window.location.replace('rider.html');
                    } else if (finalRole === 'service') {
                        window.location.replace(getServiceRedirectTarget(finalServiceType));
                    } else {
                        window.location.replace('user.html');
                    }
                }, 500);
            } catch (e) {
                window._mfLoginInFlight = false;
                showToast("Login error while verifying role. Please try again.", "error");
                if (loginBtn) {
                    loginBtn.disabled = false;
                    loginBtn.innerHTML = '<i class="fas fa-sign-in-alt"></i> Login Now';
                }
            }
        }
    });
}

const forgotLink = document.getElementById('forgot-password-link');
const forgotModal = document.getElementById('forgot-modal');
const closeForgotModal = document.getElementById('close-forgot-modal');

if (forgotLink && forgotModal) {
    forgotLink.addEventListener('click', (e) => {
        e.preventDefault();
        forgotModal.style.display = 'flex';
    });
}
if (closeForgotModal && forgotModal) {
    closeForgotModal.addEventListener('click', () => {
        forgotModal.style.display = 'none';
    });
}

const sendResetLinkBtn = document.getElementById('send-reset-link-btn');
if (sendResetLinkBtn) {
    sendResetLinkBtn.addEventListener('click', async () => {
        const email = document.getElementById('reset-email').value;
        if (!email) {
            showToast("Reset Failed: Please provide an email address.", "error");
            return;
        }

        const { error } = await supabaseClient.auth.resetPasswordForEmail(email, {
            redirectTo: window.location.origin + window.location.pathname
        });

        if (error) showToast("Reset Link Error: " + error.message, "error");
        else {
            showToast("Password reset link sent to your email successfully!", "success");
            forgotModal.style.display = 'none';
        }
    });
}

const sendOtpBtn = document.getElementById('send-otp-btn');
if (sendOtpBtn) {
    sendOtpBtn.addEventListener('click', async () => {
        const phone = document.getElementById('phone-number').value;
        
        const roleChecked = document.querySelector('input[name="login-role"]:checked');
        if (!roleChecked) {
            showToast("Login Failed: Please select a role first!", "error");
            return;
        }
        localStorage.setItem('selected_role', roleChecked.value);

        if (!phone) {
            showToast("Login Failed: Please enter Phone number!", "error");
            return;
        }
        if (window.mfValidIndianPhone && !window.mfValidIndianPhone(phone)) {
            showToast("Please enter a valid 10-digit mobile number.", "error");
            return;
        }

        // Format phone to E.164 if not already
        let formattedPhone = formatPhoneToE164(phone);

        sendOtpBtn.disabled = true;
        sendOtpBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Sending...';

        const _loginOwner = await getRegisteredRole('', formattedPhone);
        const _pickedRole = roleChecked.value;
        if (_loginOwner && _loginOwner !== _pickedRole) {
            showToast(`This number is registered as "${_loginOwner}". Please select the "${_loginOwner}" role to log in.`, "error");
            sendOtpBtn.disabled = false;
            sendOtpBtn.innerHTML = '<i class="fas fa-paper-plane"></i> Send OTP';
            return;
        }

        // shouldCreateUser:false -> an unknown number can NOT silently create a new account from the login screen
        const { data, error } = await withTimeout(supabaseClient.auth.signInWithOtp({
            phone: formattedPhone,
            options: { shouldCreateUser: false }
        }));

        if (error) {
            let msg = "Error sending OTP: " + error.message;
            if (error.message === '__TIMEOUT__') msg = "OTP request timed out. Please check your connection and try again.";
            else if (/signups? not allowed|not found|user.*not/i.test(error.message)) msg = "No account found with this phone number. Please sign up first.";
            showToast(msg, "error");
            sendOtpBtn.disabled = false;
            sendOtpBtn.innerHTML = '<i class="fas fa-paper-plane"></i> Send OTP';
        } else {
            if (data) {
            document.getElementById('otp-input-wrapper').classList.remove('hidden-section');
            const timerEl = document.getElementById('login-otp-timer');
            if (timerEl) timerEl.style.display = 'block';
            sendOtpBtn.innerHTML = '<i class="fas fa-check"></i> OTP Sent!';
            startLoginOTPTimer();
        }
        }
    });
}

function startLoginOTPTimer() {
    const timerText = document.getElementById('login-otp-timer');
    const resendLink = document.getElementById('login-resend-otp');
    const sendBtn = document.getElementById('send-otp-btn');
    const verifyBtn = document.getElementById('verify-otp-btn');
    const otpInput = document.getElementById('otp-code');
    if (!timerText) return;

    loginOtpExpiresAt = Date.now() + 60000;
    timerText.textContent = 'Code expires in 60s';
    if (resendLink) {
        resendLink.style.display = 'none';
        resendLink.setAttribute('aria-disabled', 'true');
        resendLink.style.pointerEvents = 'none';
    }
    if (sendBtn) sendBtn.style.display = 'none';
    if (verifyBtn) verifyBtn.disabled = false;

    clearInterval(loginOtpInterval);
    loginOtpInterval = setInterval(() => {
        const seconds = Math.max(0, Math.ceil((loginOtpExpiresAt - Date.now()) / 1000));
        timerText.textContent = seconds ? `Code expires in ${seconds}s` : 'Code expired. Request a new OTP.';
        if (seconds <= 0) {
            clearInterval(loginOtpInterval);
            if (otpInput) otpInput.value = '';
            if (verifyBtn) verifyBtn.disabled = true;
            if (resendLink) {
                resendLink.style.display = 'inline';
                resendLink.removeAttribute('aria-disabled');
                resendLink.style.pointerEvents = 'auto';
            }
            if (sendBtn) {
                sendBtn.style.display = 'inline-flex';
                sendBtn.disabled = false;
                sendBtn.innerHTML = '<i class="fas fa-paper-plane"></i> Send OTP';
            }
        }
    }, 250);
}

const verifyOtpBtn = document.getElementById('verify-otp-btn');
if (verifyOtpBtn) {
    verifyOtpBtn.addEventListener('click', async () => {
        const phone = document.getElementById('phone-number').value;
        const token = document.getElementById('otp-code').value;
        const role = localStorage.getItem('selected_role') || 'user';

        if (!loginOtpExpiresAt || Date.now() >= loginOtpExpiresAt) {
            if (document.getElementById('otp-code')) document.getElementById('otp-code').value = '';
            if (verifyOtpBtn) verifyOtpBtn.disabled = true;
            showToast("This OTP has expired. Please request a new code.", "error");
            return;
        }

        if (!token || !/^\\d{6}$/.test(token)) {
            showToast("Please enter a valid OTP code!", "error");
            return;
        }

        // Format phone
        let formattedPhone = formatPhoneToE164(phone);

        verifyOtpBtn.disabled = true;
        verifyOtpBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Verifying...';

        const { data, error } = await supabaseClient.auth.verifyOtp({
            phone: formattedPhone,
            token: token,
            type: 'sms'
        });

        if (error) {
            showToast("Verification Failed! Reason: " + error.message, "error");
            verifyOtpBtn.disabled = false;
            verifyOtpBtn.innerHTML = '<i class="fas fa-check-circle"></i> Verify OTP';
        } else {
            const user = data.user;
            try {
                const { data: existingProfile, error: _profReadErr2 } = await supabaseClient
                    .from('profiles')
                    .select('role, service_type')
                    .eq('id', user.id)
                    .maybeSingle();

                if (_profReadErr2) {
                    await supabaseClient.auth.signOut();
                    showToast("Could not verify your account. Please try again.", "error");
                    verifyOtpBtn.disabled = false;
                    verifyOtpBtn.innerHTML = '<i class="fas fa-check-circle"></i> Verify OTP';
                    return;
                }

                const actualRole = existingProfile?.role;

                if (actualRole && actualRole !== role) {
                    await supabaseClient.auth.signOut();
                    showToast(`This number is registered as "${actualRole}". Please select the "${actualRole}" role and log in again.`, "error");
                    verifyOtpBtn.disabled = false;
                    verifyOtpBtn.innerHTML = '<i class="fas fa-check-circle"></i> Verify OTP';
                    return;
                }

                const finalRole = actualRole || role;
                const finalServiceType = existingProfile?.service_type || '';

                if (!actualRole) {
                    await supabaseClient.from('profiles').upsert({
                        id: user.id,
                        email: user.email || '',
                        phone: formattedPhone,
                        full_name: user.user_metadata?.full_name || user.user_metadata?.name || '',
                        role: finalRole,
                        updated_at: new Date().toISOString()
                    }, { onConflict: 'id', ignoreDuplicates: true });
                }

                if (!actualRole && finalRole === 'merchant') {
                    await supabaseClient.from('merchants').upsert({
                        auth_user_id: user.id,
                        merchant_name: user.user_metadata?.full_name || 'New Merchant',
                        email: user.email || '',
                        phone: formattedPhone,
                        status: 'active',
                        updated_at: new Date().toISOString()
                    }, { onConflict: 'auth_user_id' });
                }
                if (!actualRole && finalRole === 'delivery') {
                    await supabaseClient.from('riders').upsert({
                        auth_user_id: user.id,
                        name: user.user_metadata?.full_name || 'New Rider',
                        phone: formattedPhone,
                        status: 'offline',
                        updated_at: new Date().toISOString()
                    }, { onConflict: 'auth_user_id' });
                }

                localStorage.setItem('selected_role', finalRole);
                if (finalServiceType) localStorage.setItem('selected_service_type', finalServiceType);
                localStorage.setItem('userPhone', formattedPhone);

                verifyOtpBtn.innerHTML = '<i class="fas fa-check-circle"></i> Verified!';

                if (finalRole === 'chamber_provider') {
                    window.location.replace('chembar-portal.html');
                } else if (finalRole === 'merchant') {
                    window.location.replace('marchent.html');
                } else if (finalRole === 'delivery') {
                    window.location.replace('rider.html');
                } else if (finalRole === 'service') {
                    window.location.replace(getServiceRedirectTarget(finalServiceType));
                } else {
                    window.location.replace('user.html');
                }
            } catch (profileErr) {
                showToast("Login error while verifying role. Please try again.", "error");
                verifyOtpBtn.disabled = false;
                verifyOtpBtn.innerHTML = '<i class="fas fa-check-circle"></i> Verify OTP';
            }
        }
    });
}

function mfAuthOAuthRedirect(provider) {
    const authPath = (window.location.pathname.includes('merchant-auth') || /^merchant\./i.test(window.location.hostname)) ? '/merchant-auth.html' : '/auth.html';
    const url = new URL(window.location.origin + authPath);
    url.searchParams.set('oauth', provider);
    const next = new URLSearchParams(window.location.search).get('next');
    if (next === 'chembar-portal.html') url.searchParams.set('next', next);
    return url.toString();
}

async function loginWithGoogle(roleValue) {
    localStorage.setItem('selected_role', roleValue);
    try { sessionStorage.setItem('mf_oauth_role', roleValue); localStorage.setItem('mf_oauth_role', roleValue); } catch (e) {}
    console.log('[MediFinder] Google login clicked, role =', roleValue);
    // Marks "a Google round-trip is in flight" so ANY page we land on afterwards
    // (auth.html OR the splash, if Supabase falls back to the Site URL) resolves
    // role + mismatch BEFORE showing anything.
    try { sessionStorage.setItem('mf_oauth_pending', '1'); } catch (e) {}

    // Android APK: Google blocks sign-in inside an embedded WebView, so the APK opens it in a
    // Chrome Custom Tab and comes back through its deep link (see mfLoginWithGoogleInApp below).
    // Old APKs without the bridge method, and every normal browser, keep the original flow.
    if (mfAppOAuthAvailable()) { return mfLoginWithGoogleInApp(); }

    const { data, error } = await supabaseClient.auth.signInWithOAuth({
        provider: 'google',
        options: {
            redirectTo: mfAuthOAuthRedirect('google')
        }
    });
    if (error) showToast("Google Auth Error: " + error.message, "error");
}

// Facebook OAuth shares the existing role/profile validation and redirect flow.
// It uses the browser redirect; the Android Google-specific bridge is not reused.
async function loginWithFacebook(roleValue) {
    if (!roleValue) {
        showToast('Please select an account type first.', 'error');
        return;
    }
    if (window._mfFacebookOAuthBusy) return;
    window._mfFacebookOAuthBusy = true;

    const buttons = [
        document.getElementById('facebook-btn'),
        document.getElementById('facebook-signup-btn')
    ].filter(Boolean);
    buttons.forEach(function (button) {
        button.dataset.mfOriginalText = button.innerHTML;
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        const label = button.querySelector('.lbl');
        if (label) label.textContent = 'Connecting…';
    });

    try {
        localStorage.setItem('selected_role', roleValue);
        sessionStorage.setItem('mf_oauth_role', roleValue);
        localStorage.setItem('mf_oauth_role', roleValue);
        sessionStorage.setItem('mf_oauth_pending', '1');

        const { error } = await supabaseClient.auth.signInWithOAuth({
            provider: 'facebook',
            options: {
                redirectTo: mfAuthOAuthRedirect('facebook'),
                scopes: 'public_profile,email'
            }
        });
        if (error) throw error;
        // Supabase redirects the browser to Facebook when OAuth starts successfully.
    } catch (error) {
        console.error('[Medifinder] Facebook OAuth start failed:', error);
        window._mfFacebookOAuthBusy = false;
        try { sessionStorage.removeItem('mf_oauth_pending'); } catch (e) {}
        buttons.forEach(function (button) {
            button.disabled = false;
            button.removeAttribute('aria-busy');
            button.innerHTML = button.dataset.mfOriginalText || button.innerHTML;
        });
        showToast('Facebook sign-in could not start: ' + (error && error.message ? error.message : 'Please try again.'), 'error');
    }
}

// ---------------------------------------------------------------------------------------
// Android APK Google login: Chrome Custom Tab + PKCE + deep link.
// Only runs inside the APK when it exposes MFAndroid.openOAuth / consumeOAuthResult.
// A dedicated PKCE client starts and finishes the OAuth round-trip; the resulting tokens are
// then handed to the normal supabaseClient with setSession(), so every other flow
// (email/password, reset links, role redirects) keeps using the unchanged client.
// The dedicated client's storage key must NOT look like "sb-*-auth-token": the session guard
// wipes login traces whenever such a key is removed.
// ---------------------------------------------------------------------------------------
const MF_APP_OAUTH_REDIRECT = 'com.medifinderindia.app://auth-callback';
const MF_APP_OAUTH_KEY = 'mf-app-oauth';
const MF_APP_OAUTH_TS = 'mf_app_oauth_ts';
const MF_APP_OAUTH_MAX_AGE = 10 * 60 * 1000;
let _mfAppOAuthClient = null;
let _mfAppOAuthBusy = false;

function mfAppOAuthAvailable() {
    return !!(window.MF_IS_APP && window.MFAndroid &&
        typeof window.MFAndroid.openOAuth === 'function' &&
        typeof window.MFAndroid.consumeOAuthResult === 'function');
}

function mfGetAppOAuthClient() {
    if (!_mfAppOAuthClient) {
        _mfAppOAuthClient = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
            auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, storageKey: MF_APP_OAUTH_KEY }
        });
    }
    return _mfAppOAuthClient;
}

function mfClearAppOAuthState() {
    try {
        localStorage.removeItem(MF_APP_OAUTH_KEY);
        localStorage.removeItem(MF_APP_OAUTH_KEY + '-code-verifier');
        localStorage.removeItem(MF_APP_OAUTH_TS);
    } catch (e) {}
    try { sessionStorage.removeItem('mf_oauth_pending'); } catch (e) {}
}

async function mfLoginWithGoogleInApp() {
    try {
        const { data, error } = await mfGetAppOAuthClient().auth.signInWithOAuth({
            provider: 'google',
            options: { redirectTo: MF_APP_OAUTH_REDIRECT, skipBrowserRedirect: true }
        });
        if (error || !data || !data.url) {
            mfClearAppOAuthState();
            showToast('Google Auth Error: ' + ((error && error.message) || 'could not start sign-in'), 'error');
            return;
        }
        try { localStorage.setItem(MF_APP_OAUTH_TS, String(Date.now())); } catch (e) {}
        const opened = window.MFAndroid.openOAuth(data.url);
        if (!opened) {
            mfClearAppOAuthState();
            showToast('Could not open Google sign-in. Please try again.', 'error');
        }
        // Success: the Custom Tab is now open. Cancelling it simply leaves the user on this page.
    } catch (e) {
        console.error('[MediFinder] in-app Google login failed', e);
        mfClearAppOAuthState();
        showToast('Google sign-in could not be started. Please try again.', 'error');
    }
}

// Called by the APK (and once on auth.html load) after the deep link delivered a result.
window.mfOnAppOAuth = async function () {
    if (_mfAppOAuthBusy || !mfAppOAuthAvailable()) return;
    let res = null;
    try {
        const raw = window.MFAndroid.consumeOAuthResult();   // returns the pending result once, then clears it
        res = raw ? JSON.parse(raw) : null;
    } catch (e) { res = null; }
    if (!res) return;

    _mfAppOAuthBusy = true;
    try {
        // Only accept a result for a sign-in this page actually started in the last 10 minutes.
        let started = 0;
        try { started = Number(localStorage.getItem(MF_APP_OAUTH_TS) || 0); } catch (e) {}
        if (!started || Date.now() - started > MF_APP_OAUTH_MAX_AGE) {
            mfClearAppOAuthState();
            hideAuthCover();
            showToast('Google sign-in expired. Please try again.', 'error');
            return;
        }

        if (res.error || !res.code) {
            mfClearAppOAuthState();
            hideAuthCover();
            const txt = (String(res.error || '') + ' ' + String(res.description || '')).toLowerCase();
            if (res.error === 'access_denied') {
                showToast('Google sign-in was cancelled.', 'info');
            } else if (txt.includes('provider_conflict') || txt.includes('error saving') || txt.includes('unable to link') || txt.includes('linking')) {
                showToast('This email is already registered with email & password. Please log in with your email and password, not Google.', 'error');
            } else {
                showToast('Google sign-in failed. Please try again.', 'error');
            }
            return;
        }

        showAuthCover();
        const { data, error } = await withTimeout(mfGetAppOAuthClient().auth.exchangeCodeForSession(res.code), 20000);
        const s = data && data.session;
        if (error || !s) {
            mfClearAppOAuthState();
            hideAuthCover();
            showToast('Google sign-in could not be completed. Please try again.', 'error');
            return;
        }

        // Same flag the website callback uses, so onAuthStateChange stays out of the way while
        // handleGoogleOAuthCallback() resolves role + redirect.
        window._mfGoogleOAuthPending = true;
        const { error: setErr } = await supabaseClient.auth.setSession({ access_token: s.access_token, refresh_token: s.refresh_token });
        mfClearAppOAuthState();   // drop the dedicated client's copy (no server sign-out: the session lives on)
        if (setErr) {
            window._mfGoogleOAuthPending = false;
            hideAuthCover();
            showToast('Could not save your login. Please try again.', 'error');
            return;
        }
        await handleGoogleOAuthCallback();
    } catch (e) {
        console.error('[MediFinder] in-app Google callback failed', e);
        mfClearAppOAuthState();
        window._mfGoogleOAuthPending = false;
        hideAuthCover();
        showToast('Google sign-in failed. Please try again.', 'error');
    } finally {
        _mfAppOAuthBusy = false;
    }
};

async function handleGoogleOAuthCallback() {
    console.log('[MediFinder] Google OAuth callback detected');
    showAuthCover();

    // getSession() can occasionally run a beat before supabase-js finishes
    // parsing the auth params Google appended to the URL, so retry briefly
    // instead of giving up on a single null.
    let session = null;
    for (let attempt = 0; attempt < 10 && !session; attempt++) {
        const { data } = await supabaseClient.auth.getSession();
        session = data && data.session ? data.session : null;
        if (!session) await new Promise(resolve => setTimeout(resolve, 150));
    }

    console.log('[MediFinder] Google session:', session ? '(present)' : '(none)');

    if (!session || !session.user) {
        // No session ever materialized — leave the user on auth.html rather
        // than guessing where to send them.
        try { sessionStorage.removeItem('mf_oauth_pending'); } catch (e) {}
        hideAuthCover();
        // DB lock (mf_block_identity_linking): this email already exists with email+password
        try {
            const _qs = decodeURIComponent((window.location.search || '') + '&' + (window.location.hash || '')).toLowerCase();
            if (_qs.includes('provider_conflict') || _qs.includes('error saving') || _qs.includes('unable to link') || _qs.includes('linking')) {
                showToast('This email is already registered with email & password. Please log in with your email and password, not Google.', 'error');
            }
        } catch (e) {}
        return;
    }

    try { sessionStorage.removeItem('mf_oauth_pending'); } catch (e) {}
    const user = session.user;

    // Admin email always goes straight to the admin panel, same as every
    // other login path in this file.
    if (user.email === "medifinderindia@gmail.com") {
        console.log('[MediFinder] Redirecting to: admin.html');
        window.location.replace("admin.html");
        return;
    }

    // Same new-account provisioning / existing-role protection used by the
    // normal onAuthStateChange flow. It's guarded by _roleUpdateInProgress,
    // so this is safe to call here even if something else triggers it too.
    try {
        await handleOAuthUserRoleUpdate(user);
    } catch (e) {
        // Role mismatch: handleOAuthUserRoleUpdate() already signed the user
        // out and showed the toast — just land back on a clean login panel.
        // (notice is parked in sessionStorage and shown on the fresh auth page)
        window.location.replace((window.location.pathname.includes('merchant-auth') || /^merchant\./i.test(window.location.hostname)) ? "merchant-auth.html?panel=login" : "auth.html?panel=login");
        return;
    }

    // Resolve role with the required priority: profiles.role (DB) →
    // user.user_metadata.role → localStorage.selected_role → 'user'.
    let role = null;
    let serviceType = null;
    try {
        const { data: profile } = await supabaseClient
            .from('profiles')
            .select('role, service_type')
            .eq('id', user.id)
            .maybeSingle();
        role = profile && profile.role ? profile.role : null;
        serviceType = profile && profile.service_type ? profile.service_type : null;
    } catch (e) {
        // fall through to metadata/localStorage below
    }
    role = role || user.user_metadata?.role || localStorage.getItem('selected_role') || 'user';
    localStorage.setItem('selected_role', role);
    if (serviceType) localStorage.setItem('selected_service_type', serviceType);

    console.log('[MediFinder] Resolved role:', role);

    let target = 'user.html';
    if (role === 'merchant') {
        localStorage.setItem('merchantSessionActive', 'true');
        target = 'marchent.html';
    } else if (role === 'delivery') {
        target = 'rider.html';
    } else if (role === 'chamber_provider') {
        target = 'chembar-portal.html';
    } else if (role === 'service') {
        target = getServiceRedirectTarget(serviceType || localStorage.getItem('selected_service_type') || '');
    }

    console.log('[MediFinder] Redirecting to:', target);
    window.location.replace(target);
}

if (window._mfGoogleOAuthPending === true) {
    handleGoogleOAuthCallback();
}

// Inside the APK, pick up a result delivered by the deep link (auth.html only).
if (window.MF_IS_APP && /auth\.html/i.test(window.location.pathname)) {
    setTimeout(function () { if (window.mfOnAppOAuth) window.mfOnAppOAuth(); }, 0);
}

['login-role', 'signup-role'].forEach(function (name) {
    const other = name === 'login-role' ? 'signup-role' : 'login-role';
    document.querySelectorAll('input[name="' + name + '"]').forEach(function (radio) {
        radio.addEventListener('change', function () {
            if (!radio.checked) return;
            const twin = document.querySelector('input[name="' + other + '"][value="' + radio.value + '"]');
            if (twin && !twin.checked) twin.checked = true;
        });
    });
});

const googleBtn = document.getElementById('google-btn');
if (googleBtn) {
    googleBtn.addEventListener('click', (e) => {
        e.preventDefault();
        const roleChecked = document.querySelector('input[name="login-role"]:checked');
        if (!roleChecked) {
            showToast("Login Failed: Please select a role first!", "error");
            return;
        }
        loginWithGoogle(roleChecked.value);
    });
}

const googleSignupBtn = document.getElementById('google-signup-btn');
if (googleSignupBtn) {
    googleSignupBtn.addEventListener('click', (e) => {
        e.preventDefault();
        const roleChecked = document.querySelector('input[name="signup-role"]:checked');
        if (!roleChecked) {
            showToast("Signup Failed: Please select a role first!", "error");
            return;
        }
        if (roleChecked.value === 'service') {
            const serviceType = getPendingServiceType();
            if (!serviceType) {
                showToast("Signup Failed: Please select your service (Nurse, Ambulance Driver, or Phlebotomist).", "error");
                return;
            }
            localStorage.setItem('selected_service_type', serviceType);
        }
        loginWithGoogle(roleChecked.value);
    });
}

// Facebook Login and Sign Up share one Supabase OAuth flow.
function bindFacebookOAuth(buttonId, roleName, actionLabel) {
    const button = document.getElementById(buttonId);
    if (!button) return;
    button.addEventListener('click', function (e) {
        e.preventDefault();
        const selected = document.querySelector('input[name="' + roleName + '"]:checked');
        if (!selected) {
            showToast(actionLabel + ': Please select a role first!', 'error');
            return;
        }
        if (roleName === 'signup-role' && selected.value === 'service') {
            const serviceType = getPendingServiceType();
            if (!serviceType) {
                showToast('Please select your service (Nurse, Ambulance Driver, or Phlebotomist).', 'error');
                return;
            }
            localStorage.setItem('selected_service_type', serviceType);
        }
        loginWithFacebook(selected.value);
    });
}
bindFacebookOAuth('facebook-btn', 'login-role', 'Login Failed');
bindFacebookOAuth('facebook-signup-btn', 'signup-role', 'Signup Failed');

const phoneAuthToggle = document.getElementById('phone-auth-toggle');
if (phoneAuthToggle) {
    phoneAuthToggle.addEventListener('click', () => {
        document.getElementById('phone-section').classList.toggle('hidden-section');
    });
}

// Login Resend OTP
const loginResendOtp = document.getElementById('login-resend-otp');
if (loginResendOtp) {
    loginResendOtp.addEventListener('click', async (e) => {
        e.preventDefault();
        const phone = document.getElementById('phone-number').value;
        if (!phone) {
            showToast("Please enter your phone number first!", "error");
            return;
        }
        if (window.mfValidIndianPhone && !window.mfValidIndianPhone(phone)) {
            showToast("Please enter a valid 10-digit mobile number.", "error");
            return;
        }

        let formattedPhone = formatPhoneToE164(phone);

        if (!loginOtpExpiresAt || Date.now() < loginOtpExpiresAt) {
            showToast("Please wait until the current OTP expires before requesting another.", "info");
            return;
        }
        if (loginResendOtp.dataset.busy === '1') return;
        loginResendOtp.dataset.busy = '1';
        loginResendOtp.style.pointerEvents = 'none';
        const { error } = await supabaseClient.auth.signInWithOtp({ phone: formattedPhone, options: { shouldCreateUser: false } });
        loginResendOtp.dataset.busy = '0';
        loginResendOtp.style.pointerEvents = '';
        if (error) {
            showToast("Resend OTP Failed! Reason: " + error.message, "error");
        } else {
            const input = document.getElementById('otp-code');
            if (input) input.value = '';
            loginResendOtp.style.display = 'none';
            startLoginOTPTimer();
            showToast("A new OTP has been sent.", "success");
        }
    });
}

const verifyReferralBtn = document.getElementById('verify-referral-btn');
const referralInput = document.getElementById('referral-code');
const referralMsg = document.getElementById('referral-msg');

if (verifyReferralBtn && referralInput) {
    verifyReferralBtn.addEventListener('click', async () => {
        const code = referralInput.value.trim();
        if (!code) {
            if (referralMsg) { referralMsg.textContent = 'Please enter a referral code first.'; referralMsg.style.color = '#D6334A'; }
            return;
        }

        verifyReferralBtn.disabled = true;
        const originalLabel = verifyReferralBtn.textContent;
        verifyReferralBtn.textContent = '...';

        try {
            const { data, error } = await withTimeout(
                supabaseClient.rpc('verify_referral_code', { p_code: code }), 15000
            );

            if (error && error.message === '__TIMEOUT__') {
                if (referralMsg) { referralMsg.textContent = 'Verification timed out — tap Verify to retry.'; referralMsg.style.color = '#D6334A'; }
            } else if (error) {
                if (referralMsg) { referralMsg.textContent = 'Could not verify code right now. Please try again.'; referralMsg.style.color = '#D6334A'; }
            } else if (data === true || data === 'valid') {
                localStorage.setItem('applied_referral_code', code);
                if (referralMsg) { referralMsg.textContent = '✔ Referral code applied!'; referralMsg.style.color = '#1E9E6B'; }
                showToast("Referral code verified successfully!", "success");
            } else {
                localStorage.removeItem('applied_referral_code');
                if (referralMsg) { referralMsg.textContent = '✘ Invalid or already-used referral code.'; referralMsg.style.color = '#D6334A'; }
                showToast("Invalid referral code.", "error");
            }
        } catch (e) {
            if (referralMsg) { referralMsg.textContent = 'Could not verify code right now. Please try again.'; referralMsg.style.color = '#D6334A'; }
        } finally {
            verifyReferralBtn.disabled = false;
            verifyReferralBtn.textContent = originalLabel;
        }
    });
}

const phoneSignupToggle = document.getElementById('phone-signup-toggle');
if (phoneSignupToggle) {
    phoneSignupToggle.addEventListener('click', () => {
        document.getElementById('phone-signup-section').classList.toggle('hidden-section');
    });
}

const ADMIN_REDIRECT_MAX_MS = 20000; // finalize-er por max 20 sec-er moddhe admin.html-e jabei
let adminPhoneTicket = null; // server-encrypted ticket (email OTP verified, phone number pending)
// 'owner'   = main admin: secret password -> email OTP -> phone + code (admin-auth edge function)
// 'invited' = invited admin: own email + password -> own phone + own 6-digit code (database checks)
const ADMIN_OWNER_EMAIL = 'medifinderindia@gmail.com';
let adminLoginMode = 'owner';
let adminInvitedSignedIn = false; // true while an invited admin has passed the password step but not the phone/code step

const adminModal = document.getElementById('admin-modal');
const closeAdminModal = document.getElementById('close-admin-modal');

// Admin password / email / phone ar client-e nei. Sob kichu 'admin-auth'
// edge function-e (server secrets) verify hoy.
async function callAdminAuth(action, payload = {}) {
    try {
        const { data, error } = await supabaseClient.functions.invoke('admin-auth', {
            body: { action, ...payload }
        });
        if (error) {
            let message = error.message || 'Request failed';
            try {
                if (error.context && typeof error.context.json === 'function') {
                    const body = await error.context.json();
                    if (body && body.error) message = body.error;
                }
            } catch (e) { /* ignore parse errors */ }
            return { data: null, error: { message } };
        }
        if (data && data.error) return { data: null, error: { message: data.error } };
        return { data, error: null };
    } catch (e) {
        return { data: null, error: { message: e.message || 'Network error' } };
    }
}

// Admin modal ekhon home.html-er footer logo (7 tap / 20 sec) theke khulbe:
// home.html -> auth.html?admin=1 -> niche openAdminVerification() call hoy.

function openAdminVerification() {
    if (adminModal) {
        adminModal.style.display = 'flex';
        adminLoginMode = 'owner';
        document.getElementById('admin-step-1').classList.remove('hidden-section');
        document.getElementById('admin-step-1b').classList.add('hidden-section');
        document.getElementById('admin-step-2').classList.add('hidden-section');
        document.getElementById('admin-step-3').classList.add('hidden-section');

        document.getElementById('admin-password').value = "";
        document.getElementById('admin-invited-email').value = "";
        document.getElementById('admin-invited-password').value = "";
        document.getElementById('admin-email-otp').value = "";
        document.getElementById('admin-phone-otp').value = "";
        const _fo = document.getElementById('admin-fixed-otp'); if (_fo) _fo.value = "";
    }
}

// Drops a half-finished invited-admin login (password passed, phone/code not) so no unverified session is left behind
async function abandonInvitedAdminLogin() {
    if (!adminInvitedSignedIn) return;
    adminInvitedSignedIn = false;
    try { await supabaseClient.auth.signOut(); } catch (e) { /* ignore */ }
}

// Footer logo trigger theke ashle (auth.html?admin=1) modal sathe sathe khule dao
if (window._mfAdminOpen) {
    window._mfAdminOpen = false;
    openAdminVerification();
}

if (closeAdminModal) {
    closeAdminModal.addEventListener('click', () => {
        if (adminModal) adminModal.style.display = 'none';
        localStorage.removeItem('admin_auth_in_progress');
        abandonInvitedAdminLogin();
    });
}

const adminBtnStep1 = document.getElementById('admin-btn-step-1');
if (adminBtnStep1) {
    adminBtnStep1.addEventListener('click', async () => {
        const enteredPassword = document.getElementById('admin-password').value;
        if (!enteredPassword) {
            showToast("Please enter the admin password.", "error");
            return;
        }

        adminBtnStep1.disabled = true;
        showToast("Verifying password...", "info");

        // Edge function password check kore, thik hole admin email-e OTP pathay
        const { error } = await callAdminAuth('verify-password', { password: enteredPassword });
        adminBtnStep1.disabled = false;

        if (error) {
            showToast("Access Denied: " + error.message, "error");
            if (adminModal) adminModal.style.display = 'none';
            document.getElementById('admin-password').value = "";
        } else {
            showToast("Password Verified! OTP sent to Admin Email.", "info");
            localStorage.setItem('admin_auth_in_progress', 'true');
            document.getElementById('admin-password').value = "";
            document.getElementById('admin-step-1').classList.add('hidden-section');
            document.getElementById('admin-step-2').classList.remove('hidden-section');
        }
    });
}

// Switch between the owner password step and the invited-admin email + password step
function showAdminStep1(mode) {
    adminLoginMode = mode;
    document.getElementById('admin-step-1').classList.toggle('hidden-section', mode !== 'owner');
    document.getElementById('admin-step-1b').classList.toggle('hidden-section', mode !== 'invited');
}
const adminSwitchInvited = document.getElementById('admin-switch-invited');
if (adminSwitchInvited) adminSwitchInvited.addEventListener('click', (e) => { e.preventDefault(); showAdminStep1('invited'); });
const adminSwitchOwner = document.getElementById('admin-switch-owner');
if (adminSwitchOwner) adminSwitchOwner.addEventListener('click', (e) => { e.preventDefault(); showAdminStep1('owner'); });

// Invited admin, step 1: own email + own password (set when they opened the invite link)
const adminBtnStep1b = document.getElementById('admin-btn-step-1b');
if (adminBtnStep1b) {
    adminBtnStep1b.addEventListener('click', async () => {
        const email = document.getElementById('admin-invited-email').value.trim().toLowerCase();
        const password = document.getElementById('admin-invited-password').value;
        if (!email || !password) {
            showToast("Please enter your admin email and password.", "error");
            return;
        }
        if (email === ADMIN_OWNER_EMAIL) {
            showToast("Owner login: use the secure admin password option instead.", "error");
            return;
        }

        adminBtnStep1b.disabled = true;
        // Keeps the normal customer/merchant sign-in handlers out of the way (same flag the owner flow uses)
        localStorage.setItem('admin_auth_in_progress', 'true');

        const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
        if (error) {
            localStorage.removeItem('admin_auth_in_progress');
            adminBtnStep1b.disabled = false;
            document.getElementById('admin-invited-password').value = "";
            showToast("Access Denied: incorrect email or password.", "error");
            return;
        }
        adminInvitedSignedIn = true;

        // Is this really an active admin (not suspended / blocked / still waiting for the invite setup)?
        const { data: st, error: stErr } = await supabaseClient.rpc('admin_my_status');
        adminBtnStep1b.disabled = false;
        let problem = '';
        if (stErr) problem = "Could not verify admin access. Please try again.";
        else if (!st || !st.invited) problem = "Access Denied: this is not an admin account.";
        else if (st.status === 'suspended') problem = "This admin account is suspended. Contact the owner.";
        else if (st.status === 'blocked') problem = "This admin account is blocked. Contact the owner.";
        else if (st.status !== 'active' || !st.has_security) problem = "Finish your setup first: open the invite link we emailed you.";
        if (problem) {
            localStorage.removeItem('admin_auth_in_progress');
            await abandonInvitedAdminLogin();
            document.getElementById('admin-invited-password').value = "";
            showToast(problem, "error");
            return;
        }

        document.getElementById('admin-invited-password').value = "";
        // Same phone + 6-digit screen as the owner, but checked against what THIS admin created
        const desc = document.querySelector('#admin-step-3 .step-desc');
        if (desc) desc.textContent = "Step 2: Enter your Phone Number & 6-Digit Code";
        const phoneInput = document.getElementById('admin-phone-otp');
        if (phoneInput) {
            phoneInput.value = "";
            phoneInput.placeholder = "Your phone number";
            phoneInput.type = "tel";
            phoneInput.inputMode = "tel";
        }
        const codeInput = document.getElementById('admin-fixed-otp');
        if (codeInput) { codeInput.value = ""; codeInput.type = "password"; codeInput.placeholder = "Your 6-digit code"; }
        document.getElementById('admin-step-1b').classList.add('hidden-section');
        document.getElementById('admin-step-3').classList.remove('hidden-section');
        showToast("Password verified. Now enter your phone number and 6-digit code.", "info");
    });
}

// Session pawar por: client-e set kore admin.html-e pathai
async function finishAdminLogin(session) {
    localStorage.setItem('admin_auth_in_progress', 'true'); // admin.js load hole clear kore dey
    const fallbackRedirect = setTimeout(() => window.location.replace("admin.html"), ADMIN_REDIRECT_MAX_MS);

    // setSession session-ta localStorage-e age save kore, tarpor listener-der khabor dey.
    // Tai jodi 6s-er moddhe return na kore, tobuo session save hoye gechhe — redirect kora safe.
    const result = await Promise.race([
        supabaseClient.auth.setSession({
            access_token: session.access_token,
            refresh_token: session.refresh_token
        }),
        new Promise((resolve) => setTimeout(() => resolve({ error: null, timedOut: true }), 6000))
    ]);

    if (result && result.error) {
        clearTimeout(fallbackRedirect);
        localStorage.removeItem('admin_auth_in_progress');
        showToast("Session setup failed: " + result.error.message, "error");
        return;
    }

    adminPhoneTicket = null;
    showToast("Verification Complete! Welcome Admin.", "success");
    if (adminModal) adminModal.style.display = 'none';
    window.location.href = "admin.html";
}

const adminBtnStep2 = document.getElementById('admin-btn-step-2');
if (adminBtnStep2) {
    adminBtnStep2.addEventListener('click', async () => {
        const emailToken = document.getElementById('admin-email-otp').value.trim();

        if (!emailToken) {
            showToast("Verification Failed: Please enter the Email OTP!", "error");
            return;
        }

        adminBtnStep2.disabled = true;
        const { data, error } = await callAdminAuth('verify-email-otp', { token: emailToken });
        adminBtnStep2.disabled = false;

        if (error) {
            showToast("Email OTP Verification Failed: " + error.message, "error");
            return;
        }

        // Admin phone configured thakle admin ke nijer phone number type korte hobe (SMS OTP nei)
        if (data.needPhone) {
            adminPhoneTicket = data.ticket;
            const desc = document.querySelector('#admin-step-3 .step-desc');
            if (desc) desc.textContent = "Step 3: Enter Admin Phone Number & OTP";
            const otpInput = document.getElementById('admin-fixed-otp');
            if (otpInput) otpInput.value = "";
            const phoneInput = document.getElementById('admin-phone-otp');
            const _codeBack = document.getElementById('admin-fixed-otp');
            if (_codeBack) { _codeBack.type = "text"; _codeBack.placeholder = "Enter 6-Digit OTP"; }
            if (phoneInput) {
                phoneInput.value = "";
                phoneInput.placeholder = "Admin phone number";
                phoneInput.type = "tel";
                phoneInput.inputMode = "tel";
                phoneInput.removeAttribute('maxlength');
            }
            document.getElementById('admin-email-otp').value = "";
            document.getElementById('admin-step-2').classList.add('hidden-section');
            document.getElementById('admin-step-3').classList.remove('hidden-section');
            showToast("Email verified! Now enter Admin Phone Number and OTP.", "info");
            return;
        }

        await finishAdminLogin(data.session);
    });
}

const adminBtnStep3 = document.getElementById('admin-btn-step-3');
if (adminBtnStep3) {
    adminBtnStep3.addEventListener('click', async () => {
        const phoneNumber = document.getElementById('admin-phone-otp').value.trim();

        if (!phoneNumber) {
            showToast("Verification Failed: Please enter the Phone Number!", "error");
            return;
        }
        const enteredOtp = (document.getElementById('admin-fixed-otp')?.value || '').trim();
        if (!enteredOtp) {
            showToast("Verification Failed: Please enter the OTP!", "error");
            return;
        }
        // Invited admin: the database checks the phone + 6-digit code this admin created (5 wrong tries = 15 min lock)
        if (adminLoginMode === 'invited') {
            adminBtnStep3.disabled = true;
            const { data: vr, error: vErr } = await supabaseClient.rpc('admin_verify_login', { p_phone: phoneNumber, p_pin: enteredOtp });
            adminBtnStep3.disabled = false;
            if (vErr || !vr || vr.ok !== true) {
                const msg = (vErr && vErr.message) || (vr && vr.error) || "Verification failed";
                showToast("Verification Failed: " + msg, "error");
                document.getElementById('admin-fixed-otp').value = "";
                if (/suspended|blocked|not an admin|finish setup|sign in again/i.test(msg)) {
                    if (adminModal) adminModal.style.display = 'none';
                    localStorage.removeItem('admin_auth_in_progress');
                    await abandonInvitedAdminLogin();
                }
                return;
            }
            adminInvitedSignedIn = false;
            localStorage.setItem('admin_auth_in_progress', 'true'); // admin.js clears it on load
            showToast("Verification Complete! Welcome Admin.", "success");
            if (adminModal) adminModal.style.display = 'none';
            window.location.href = "admin.html";
            return;
        }

        if (!adminPhoneTicket) {
            showToast("Session expired. Please start again.", "error");
            openAdminVerification();
            return;
        }

        adminBtnStep3.disabled = true;
        const { data, error } = await callAdminAuth('verify-phone', { phone: phoneNumber, ticket: adminPhoneTicket, code: enteredOtp });
        adminBtnStep3.disabled = false;

        if (error) {
            showToast("Phone Verification Failed: " + error.message, "error");
            return;
        }

        await finishAdminLogin(data.session);
    });
}

window.supabaseClient = supabaseClient;

window.getRedirectPathForUser = async function (user) {
    if (!user) return 'home.html';

    // Admin email always goes to the admin panel (mirrors redirectUserBasedOnRole)
    if (user.email === 'medifinderindia@gmail.com' &&
        localStorage.getItem('admin_auth_in_progress') !== 'true') {
        return 'admin.html';
    }

    // Coming back from Google onto THIS page (e.g. Supabase used the Site URL instead of
    // auth.html?oauth=google)? Then do the exact same first-time/mismatch check first,
    // and never route a wrong-role Google login into the other role's dashboard.
    let _oauthPending = false;
    try { _oauthPending = sessionStorage.getItem('mf_oauth_pending') === '1'; } catch (e) {}
    if (_oauthPending) {
        try {
            await handleOAuthUserRoleUpdate(user);
        } catch (e) {
            try { sessionStorage.removeItem('mf_oauth_pending'); } catch (e2) {}
            return (window.location.pathname.includes('merchant-auth') || /^merchant\./i.test(window.location.hostname)) ? 'merchant-auth.html?panel=login' : 'auth.html?panel=login';
        }
        try { sessionStorage.removeItem('mf_oauth_pending'); } catch (e) {}
    }

    // The profiles table is the source of truth for role, same as everywhere else in this file.
    let role = user.user_metadata?.role;
    let serviceType = '';
    try {
        const { data: profile } = await supabaseClient
            .from('profiles')
            .select('role, service_type')
            .eq('id', user.id)
            .maybeSingle();
        if (profile?.role) role = profile.role;
        if (profile?.service_type) serviceType = profile.service_type;
    } catch (e) {
        // fall back silently to metadata/local role below
    }

    role = role || localStorage.getItem('selected_role') || 'user';
    try {
        localStorage.setItem('selected_role', role);
        if (serviceType) localStorage.setItem('selected_service_type', serviceType);
    } catch (e) {}

    if (role === 'merchant') return 'marchent.html';
    if (role === 'delivery') return 'rider.html';
    if (role === 'service') return getServiceRedirectTarget(serviceType || localStorage.getItem('selected_service_type') || '');
    return 'user.html';
};