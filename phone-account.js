/* Medifinder India — secure phone number change for signed-in users.
   Users who lost their old SIM can sign in with their registered email/password,
   then verify a new number by SMS. Never change another user's Auth phone from the browser. */
(function () {
  'use strict';
  const $ = (s, r=document) => r.querySelector(s);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const client = () => window.supabaseClient || null;
  let pendingPhone = '';

  function toast(message, type='info') {
    if (typeof window.showToast === 'function') window.showToast(message, type);
    else alert(message);
  }

  function modal() {
    let el = $('#mf-phone-change-modal');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'mf-phone-change-modal';
    el.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(12,20,38,.58);display:none;align-items:center;justify-content:center;padding:18px;box-sizing:border-box';
    el.innerHTML = `
      <div style="width:min(100%,440px);background:#fff;border-radius:22px;padding:24px;box-shadow:0 24px 70px rgba(0,0,0,.25);font-family:inherit;color:#172033;max-height:90vh;overflow:auto">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
          <h2 style="font-size:20px;margin:0">Change phone number</h2>
          <button type="button" data-phone-close aria-label="Close" style="border:0;background:#f1f3f7;border-radius:50%;width:36px;height:36px;font-size:20px">×</button>
        </div>
        <p style="font-size:13px;line-height:1.6;color:#667085;margin:12px 0 18px">Lost access to your old SIM? You can still update your number after signing in with your registered email and password. We will verify the new number by SMS OTP.</p>
        <div id="mf-phone-enter-step">
          <label for="mf-new-phone" style="display:block;font-size:13px;font-weight:700;margin-bottom:7px">New 10-digit mobile number</label>
          <div style="display:flex;border:1px solid #d8dee9;border-radius:12px;overflow:hidden">
            <span style="padding:13px;background:#f5f7fa;font-weight:700">+91</span>
            <input id="mf-new-phone" type="tel" inputmode="numeric" maxlength="10" autocomplete="tel-national" placeholder="Enter new mobile number" style="min-width:0;flex:1;border:0;padding:13px;font:inherit;outline:none">
          </div>
          <button type="button" id="mf-send-phone-otp" style="width:100%;margin-top:16px;border:0;border-radius:12px;padding:14px;background:#d92332;color:#fff;font-weight:800">Send verification OTP</button>
        </div>
        <div id="mf-phone-otp-step" style="display:none">
          <label for="mf-phone-otp" style="display:block;font-size:13px;font-weight:700;margin:4px 0 7px">Enter 6-digit OTP</label>
          <input id="mf-phone-otp" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="••••••" style="width:100%;box-sizing:border-box;border:1px solid #d8dee9;border-radius:12px;padding:14px;font:inherit;letter-spacing:5px;text-align:center">
          <p id="mf-phone-otp-hint" style="font-size:12px;color:#667085"></p>
          <button type="button" id="mf-verify-phone-otp" style="width:100%;border:0;border-radius:12px;padding:14px;background:#12804a;color:#fff;font-weight:800">Verify &amp; update number</button>
          <button type="button" id="mf-resend-phone-otp" style="width:100%;margin-top:8px;border:1px solid #d8dee9;border-radius:12px;padding:12px;background:#fff;font-weight:700">Resend OTP</button>
        </div>
        <p style="font-size:11px;line-height:1.5;color:#8a94a6;margin:16px 0 0">If you cannot sign in because you have also lost access to your registered email/password, contact Customer Care for manual identity verification. Support will never ask for your password or OTP.</p>
      </div>`;
    document.body.appendChild(el);
    el.addEventListener('click', e => { if (e.target === el || e.target.closest('[data-phone-close]')) el.style.display='none'; });
    $('#mf-send-phone-otp',el).addEventListener('click', sendOtp);
    $('#mf-resend-phone-otp',el).addEventListener('click', sendOtp);
    $('#mf-verify-phone-otp',el).addEventListener('click', verifyOtp);
    return el;
  }

  async function sendOtp() {
    const c=client(); if(!c){toast('Account service is not available. Please try again.','error');return;}
    const {data:{user},error:sessionError}=await c.auth.getUser();
    if(sessionError||!user){toast('Please sign in with your registered email and password first.','warning');return;}
    const digits=($('#mf-new-phone')?.value||'').replace(/\D/g,'');
    if(!/^[6-9]\d{9}$/.test(digits)){toast('Enter a valid 10-digit Indian mobile number.','error');return;}
    const phone='+91'+digits;
    const btn=$('#mf-send-phone-otp'); if(btn){btn.disabled=true;btn.textContent='Sending OTP…';}
    try {
      const {data,error}=await c.auth.updateUser({phone});
      if(error) throw error;
      pendingPhone=phone;
      // If SMS confirmation is enabled, Auth keeps the old phone until phone_change OTP is verified.
      const livePhone=data?.user?.phone;
      if(livePhone===phone){
        await saveProfilePhone(c,user.id,user.email,digits);
        toast('Phone number updated successfully.','success');
        modal().style.display='none';
        return;
      }
      $('#mf-phone-enter-step').style.display='none';
      $('#mf-phone-otp-step').style.display='block';
      $('#mf-phone-otp-hint').textContent='A verification code was sent to +91 '+digits+'.';
      toast('OTP sent to your new mobile number.','success');
    } catch(e) {
      const msg=String(e?.message||'');
      toast(/already|exists|registered/i.test(msg)?'This phone number is already linked to another account.':'Could not send OTP: '+msg,'error');
    } finally { if(btn){btn.disabled=false;btn.textContent='Send verification OTP';} }
  }

  async function saveProfilePhone(c,userId,email,digits) {
    let query=c.from('profiles').select('id').eq('id',userId);
    let {data:profile,error:readError}=await query.maybeSingle();
    if(readError) throw readError;
    if(!profile && email){
      const result=await c.from('profiles').select('id').eq('email',email).maybeSingle();
      if(result.error) throw result.error;
      profile=result.data;
    }
    if(!profile) throw new Error('Your profile record was not found. Please contact Customer Care before trying again.');
    const {error}=await c.from('profiles').update({phone:digits,updated_at:new Date().toISOString()}).eq('id',profile.id);
    if(error) throw error;
    try{localStorage.setItem('medi_last_phone',digits);}catch(e){}
  }

  async function verifyOtp() {
    const c=client(), token=($('#mf-phone-otp')?.value||'').replace(/\D/g,'');
    if(!pendingPhone){toast('Please request a new OTP first.','warning');return;}
    if(!/^\d{6}$/.test(token)){toast('Enter the 6-digit OTP.','error');return;}
    const btn=$('#mf-verify-phone-otp');if(btn){btn.disabled=true;btn.textContent='Verifying…';}
    try{
      const {data,error}=await c.auth.verifyOtp({phone:pendingPhone,token,type:'phone_change'});
      if(error)throw error;
      const userId=data?.user?.id;
      if(!userId)throw new Error('Phone verified, but the account session could not be confirmed. Sign in again and check your profile.');
      await saveProfilePhone(c,userId,data.user.email,pendingPhone.replace('+91',''));
      pendingPhone='';
      toast('Your new phone number is verified and saved.','success');
      modal().style.display='none';
      $('#mf-phone-enter-step').style.display='block';$('#mf-phone-otp-step').style.display='none';
      if($('#mf-new-phone'))$('#mf-new-phone').value='';
      if($('#mf-phone-otp'))$('#mf-phone-otp').value='';
    }catch(e){toast('OTP verification failed: '+(e?.message||'Please try again.'),'error');}
    finally{if(btn){btn.disabled=false;btn.textContent='Verify & update number';}}
  }

  function open() {
    const el=modal();
    const input=$('#mf-new-phone',el);
    if(input){input.value='';}
    $('#mf-phone-otp',el).value='';
    $('#mf-phone-enter-step',el).style.display='block';
    $('#mf-phone-otp-step',el).style.display='none';
    pendingPhone='';
    el.style.display='flex';
  }
  function init(){
    const trigger=$('#change-phone-number-btn');
    if(trigger){
      trigger.addEventListener('click',open);
      trigger.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();open();}});
    }
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();
