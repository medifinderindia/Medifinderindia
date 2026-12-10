import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization,content-type,apikey,x-client-info",
  "Access-Control-Allow-Methods": "POST,GET,OPTIONS"
};
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), {status,headers:{...cors,"Content-Type":"application/json"}});
const env = (k:string) => { const v=Deno.env.get(k); if(!v) throw new Error(k+" is not configured"); return v; };
const supabaseUrl = env("SUPABASE_URL");
const admin = createClient(supabaseUrl,env("SUPABASE_SERVICE_ROLE_KEY"),{auth:{persistSession:false}});
const baseUrl = supabaseUrl + "/functions/v1/service-famgateway";
const callback = (id:string) => "https://www.medifinderindia.com/payment-return.html?service_draft_id="+encodeURIComponent(id);

const nurseRates:Record<string,{label:string,scope:string,rate:number,unit:string}> = {
  ayah:{label:"Ayah / Basic Attendant",scope:"Companionship for elderly people, bathing, feeding and help with walking.",rate:600,unit:"day"},
  gda:{label:"GDA (General Duty Assistant)",scope:"Medication management, checking sugar and blood pressure, giving nebulizer, feeding through Ryle's tube.",rate:800,unit:"day"},
  anm_gnm:{label:"ANM / GNM Skilled Nurse",scope:"Saline and IV cannulation, catheter change, dressing and giving injections.",rate:1000,unit:"day"},
  icu_critical:{label:"ICU / Critical Care Nurse",scope:"Care for ventilator or tracheostomy patients, palliative care and 24-hour close monitoring.",rate:2000,unit:"day"},
  per_visit:{label:"Per Visit (injection, dressing, catheter change)",scope:"Only for giving an injection, doing a dressing or changing a catheter.",rate:300,unit:"visit"}
};

function userClientFor(req:Request) {
  const auth=req.headers.get("Authorization")||"";
  if(!auth.startsWith("Bearer ")) return null;
  return createClient(supabaseUrl,env("SUPABASE_ANON_KEY"),{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
}
async function userFrom(req:Request) {
  const client=userClientFor(req);
  if(!client) return null;
  const {data,error}=await client.auth.getUser();
  return error?null:data.user;
}
function cleanText(v:any,max=500){return String(v??"").trim().slice(0,max);}
function validPhone(v:any){return /^[6-9][0-9]{9}$/.test(String(v??"").replace(/\D/g,""));}
function paymentMode(v:any){return String(v||"").toLowerCase()==="cod"?"cod":"online";}

async function quote(service:string,p:any,userId:string,userClient:any) {
  if(service==="lab") {
    const {data:t,error}=await admin.from("lab_tests").select("*").eq("id",p.test_id).eq("active",true).eq("approval_status","approved").maybeSingle();
    if(error||!t||!t.collector_id) throw new Error("This lab test is not currently bookable.");
    const pin=cleanText(p.addr_pincode||p.pincode,6);
    if(!/^\d{6}$/.test(pin)||!(t.pincodes||[]).includes(pin)) throw new Error("This test is not available at the selected pincode.");
    const {data:c}=await admin.from("sample_collectors").select("id").eq("id",t.collector_id).eq("kyc_status","verified").eq("active",true).maybeSingle();
    if(!c) throw new Error("No verified collection partner is available for this test.");
    const price=Number(t.price);
    if(!Number.isFinite(price)||price<=0) throw new Error("Invalid lab test price.");
    if(!cleanText(p.patient_name,120)||!validPhone(p.patient_phone)) throw new Error("Enter patient name and a valid 10-digit phone number.");
    const payload={test_id:t.id,collector_id:t.collector_id,test_name:t.test_name||t.name,test_price:price,fasting:t.fasting||null,user_id:userId,patient_name:cleanText(p.patient_name,120),patient_phone:String(p.patient_phone).replace(/\D/g,""),addr_house:cleanText(p.addr_house,150),addr_street:cleanText(p.addr_street,200),addr_landmark:cleanText(p.addr_landmark,150),addr_city:cleanText(p.addr_city,100),addr_pincode:pin,addr_state:cleanText(p.addr_state,80),lat:Number.isFinite(Number(p.lat))?Number(p.lat):null,lng:Number.isFinite(Number(p.lng))?Number(p.lng):null,book_date:p.book_date||null,book_time:p.book_time||null,prescription_url:p.prescription_url||null};
    return {amount:Number(price.toFixed(2)),payload};
  }
  if(service==="nurse") {
    const s=nurseRates[cleanText(p.service_type,40)];
    const duration=Number(p.duration);
    if(!s||!Number.isInteger(duration)||duration<1||duration>90) throw new Error("Invalid nurse service or duration.");
    if(!cleanText(p.patient_name,120)||!validPhone(p.contact_no)||!/^\d{6}$/.test(cleanText(p.addr_pincode,6))) throw new Error("Complete patient, contact and address details first.");
    const subtotal=s.rate*duration, charge=Math.round(subtotal*0.10), total=subtotal+charge;
    const payload={user_id:userId,patient_name:cleanText(p.patient_name,120),patient_age:Number.isFinite(Number(p.patient_age))?Number(p.patient_age):null,patient_religion:cleanText(p.patient_religion,80)||null,gender:cleanText(p.gender,30)||null,service_type:cleanText(p.service_type,40),service_label:s.label,scope_of_work:s.scope,rate:s.rate,rate_unit:s.unit,duration,subtotal,service_charge:charge,total_amount:total,doctor_name:cleanText(p.doctor_name,120)||null,prescription_url:p.prescription_url||null,book_date:p.book_date||null,book_time:p.book_time||null,addr_house:cleanText(p.addr_house,150),addr_street:cleanText(p.addr_street,200),addr_landmark:cleanText(p.addr_landmark,150)||null,addr_city:cleanText(p.addr_city,100),addr_pincode:cleanText(p.addr_pincode,6),addr_state:cleanText(p.addr_state,80),addr_lat:Number.isFinite(Number(p.addr_lat))?Number(p.addr_lat):null,addr_lng:Number.isFinite(Number(p.addr_lng))?Number(p.addr_lng):null,addr_accuracy_m:Number.isFinite(Number(p.addr_accuracy_m))?Number(p.addr_accuracy_m):null,contact_no:String(p.contact_no).replace(/\D/g,""),whatsapp_no:validPhone(p.whatsapp_no)?String(p.whatsapp_no).replace(/\D/g,""):String(p.contact_no).replace(/\D/g,"")};
    return {amount:Number(total.toFixed(2)),payload};
  }
  if(service==="ambulance") {
    const pickupLat=Number(p.pickup_lat??p.pickupLat), pickupLon=Number(p.pickup_lon??p.pickup_lng??p.pickupLon);
    const dropLat=Number(p.drop_lat??p.dropLat), dropLon=Number(p.drop_lon??p.drop_lng??p.dropLon);
    const vehicle=cleanText(p.vehicle_type||p.vehicleType,20);
    if(![pickupLat,pickupLon,dropLat,dropLon].every(Number.isFinite)
      ||pickupLat < -90||pickupLat > 90||dropLat < -90||dropLat > 90
      ||pickupLon < -180||pickupLon > 180||dropLon < -180||dropLon > 180) {
      throw new Error("Choose valid pickup and destination map locations before booking an ambulance.");
    }
    if(!vehicle) throw new Error("Select an ambulance type.");
    if(!cleanText(p.patient_name,120)||!validPhone(p.contact_phone||p.phone)) throw new Error("Enter patient name and a valid 10-digit contact number.");
    if(!userClient) throw new Error("Authentication required for ambulance fare verification.");
    const {data:q,error}=await userClient.rpc("quote_customer_ambulance",{
      p_pickup_lat:pickupLat,pickup_lon:pickupLon,p_drop_lat:dropLat,p_drop_lon:dropLon,p_vehicle_type:vehicle
    });
    if(error||!q||q.available!==true) throw new Error(q?.reason||error?.message||"No verified ambulance fare or nearby driver is available.");
    const payload={
      user_id:userId,patient_name:cleanText(p.patient_name,120),
      contact_phone:String(p.contact_phone||p.phone).replace(/\D/g,""),
      pickup_address:cleanText(p.pickup_address||p.pickupAddress,300),
      pickup_lat:pickupLat,pickup_lon:pickupLon,
      drop_address:cleanText(p.drop_address||p.dropAddress,300),
      drop_lat:dropLat,drop_lon:dropLon,vehicle_type:vehicle,
      distance_km:Number(q.distance_km),fare_estimate:Number(q.fare_estimate)
    };
    if(payload.pickup_address.length<5||payload.drop_address.length<5) throw new Error("Enter complete pickup and destination addresses.");
    if(!Number.isFinite(payload.fare_estimate)||payload.fare_estimate<=0) throw new Error("The verified ambulance quote is invalid.");
    return {amount:Number(payload.fare_estimate.toFixed(2)),payload};
  }
  throw new Error("Unsupported service.");
}

async function insertBooking(draft:any, paymentStatus:string, utr:string|null) {
  const p=draft.booking_payload;
  if(draft.service_type==="lab") {
    const bookingId="LAB-"+crypto.randomUUID().replaceAll("-","").slice(0,16).toUpperCase();
    const row={booking_id:bookingId,test_id:p.test_id,collector_id:p.collector_id,test_name:p.test_name,test_price:p.test_price,fasting:p.fasting,user_id:draft.user_id,patient_name:p.patient_name,patient_phone:p.patient_phone,addr_house:p.addr_house,addr_street:p.addr_street,addr_landmark:p.addr_landmark,addr_city:p.addr_city,addr_pincode:p.addr_pincode,addr_state:p.addr_state,lat:p.lat,lng:p.lng,book_date:p.book_date,book_time:p.book_time,prescription_url:p.prescription_url,payment_method:draft.payment_method,payment_mode:draft.payment_method,payment_status:paymentStatus==="Paid"?"paid":"pending",payment_utr:utr,payment_verification_status:utr?"verified":null,status:"Pending"};
    const {data,error}=await admin.from("lab_bookings").insert(row).select("id,booking_id").single();
    if(error) throw new Error("Lab booking could not be created: "+error.message);
    return data;
  }
  if(draft.service_type==="nurse") {
    const paid=paymentStatus==="Paid";
    const row={...p,payment_method:paid?"online":"cod",payment_status:paid?"paid":"pending",payment_utr:utr,utr_number:utr,payment_verification_status:utr?"verified":null,payment_verified_at:utr?new Date().toISOString():null,status:"pending"};
    const {data,error}=await admin.from("nurse_bookings").insert(row).select("id").single();
    if(error) throw new Error("Nurse booking could not be created: "+error.message);
    return data;
  }
  if(draft.service_type==="ambulance") {
    const paid=paymentStatus==="Paid";
    const random=new Uint32Array(1);crypto.getRandomValues(random);
    const otp=String((random[0]%900000)+100000);
    const row={...p,otp,status:"searching",payment_method:paid?"online":"cod",payment_status:paid?"paid":"unpaid",payment_utr:utr,payment_verification_status:utr?"verified":null,payment_verified_at:utr?new Date().toISOString():null};
    const {data,error}=await admin.from("ambulance_bookings").insert(row).select("id").single();
    if(error) throw new Error("Ambulance booking could not be created: "+error.message);
    return data;
  }
  throw new Error("Unsupported service booking.");
}

async function checkGateway(orderId:string) {
  const publicRes=await fetch("https://famgateway.in/api/checkout-status.php?order_id="+encodeURIComponent(orderId),{headers:{Accept:"application/json"},signal:AbortSignal.timeout(10000)});
  const publicBody=await publicRes.json().catch(()=>({}));
  if(!publicRes.ok) throw new Error("FamGateway status check failed.");
  const publicStatus=String(publicBody?.payment_status??publicBody?.status??"").toLowerCase();
  if(publicStatus!=="success") return {status:publicStatus||"pending",body:publicBody,data:publicBody};
  const verifyRes=await fetch("https://famgateway.in/api/verify-order.php?order_id="+encodeURIComponent(orderId),{headers:{"X-Api-Key":env("FAMGATEWAY_API_KEY"),Accept:"application/json"},signal:AbortSignal.timeout(15000)});
  const body=await verifyRes.json().catch(()=>({}));
  if(!verifyRes.ok) throw new Error("FamGateway authoritative verification failed.");
  const data=body?.data&&typeof body.data==="object"?body.data:body;
  return {status:String(data?.payment_status??data?.status??body?.status??"").toLowerCase(),body,data};
}
async function settle(draft:any) {
  if(draft.status==="booked") return {status:"booked",booking_id:draft.booking_id};
  let verified=draft;
  if(draft.status!=="verified") {
    const check=await checkGateway(String(draft.gateway_order_id));
    const data=check.data;
    const orderId=String(data?.order_id??check.body?.order_id??"");
    const amount=Number(data?.amount??data?.payable_amount??check.body?.amount);
    const utr=String(data?.utr??data?.bank_utr??data?.bank_utr_id??check.body?.utr??"").trim();
    if(orderId&&orderId!==String(draft.gateway_order_id)) return {status:"pending"};
    if(["failed","expired","cancelled","canceled"].includes(check.status)) {
      const {data:failed,error:failedError}=await admin.from("service_payment_drafts").update({status:"failed"}).eq("id",draft.id).eq("status","gateway_opened").select("id").maybeSingle();
      if(failedError) throw new Error("Could not record failed FamGateway service payment.");
      return {status:failed?"failed":"pending"};
    }
    if(check.status!=="success"||!Number.isFinite(amount)||Math.abs(amount-Number(draft.gateway_amount))>=0.01||!/^[0-9]{10,16}$/.test(utr)) return {status:"pending"};
    const {data:claimed,error}=await admin.from("service_payment_drafts").update({status:"verified",utr,verified_at:new Date().toISOString()}).eq("id",draft.id).eq("status","gateway_opened").select("*").maybeSingle();
    if(error) throw new Error("Could not record verified service payment.");
    if(!claimed) {
      const {data:latest}=await admin.from("service_payment_drafts").select("*").eq("id",draft.id).maybeSingle();
      if(!latest) return {status:"pending"};
      if(latest.status==="booked") return {status:"booked",booking_id:latest.booking_id};
      if(latest.status!=="verified") return {status:latest.status||"pending"};
      verified=latest;
    } else verified=claimed;
  }
  if(verified.booking_id) return {status:"booked",booking_id:verified.booking_id};
  const {data:claim,error:claimError}=await admin.from("service_payment_drafts")
    .update({booking_claimed_at:new Date().toISOString()})
    .eq("id",verified.id).eq("status","verified").is("booking_id",null)
    .or("booking_claimed_at.is.null,booking_claimed_at.lt."+new Date(Date.now()-120000).toISOString())
    .select("*").maybeSingle();
  if(claimError) throw new Error("Could not claim service booking finalization.");
  if(!claim) return {status:"verified",notice:"Payment is verified; booking confirmation is retrying."};
  try {
    const booking=await insertBooking(claim,"Paid",claim.utr);
    const {data:saved,error:saveError}=await admin.from("service_payment_drafts").update({status:"booked",booking_id:booking.id}).eq("id",claim.id).eq("status","verified").select("id").maybeSingle();
    if(saveError||!saved) throw new Error("Booking created but draft confirmation needs reconciliation.");
    return {status:"booked",booking_id:booking.id,amount:claim.gateway_amount};
  } catch(e) {
    await admin.from("service_payment_drafts").update({booking_claimed_at:null}).eq("id",claim.id).eq("status","verified").is("booking_id",null);
    throw e;
  }
}

Deno.serve(async(req:Request)=>{
  if(req.method==="OPTIONS") return new Response(null,{headers:cors});
  const url=new URL(req.url), action=url.searchParams.get("action")||"";
  try {
    if(req.method==="POST"&&action==="webhook") {
      const raw=await req.text(), sig=req.headers.get("x-famgateway-signature")||req.headers.get("x-webhook-signature")||"";
      const key=env("FAMGATEWAY_API_KEY");
      const cryptoKey=await crypto.subtle.importKey("raw",new TextEncoder().encode(key),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
      const digest=new Uint8Array(await crypto.subtle.sign("HMAC",cryptoKey,new TextEncoder().encode(raw)));
      const expected=Array.from(digest).map(b=>b.toString(16).padStart(2,"0")).join("");
      if(sig.length!==expected.length||![...sig.toLowerCase()].every((c,i)=>c.charCodeAt(0)===expected.charCodeAt(i))) return json({error:"Invalid webhook signature"},401);
      const event=JSON.parse(raw), gatewayId=String(event?.order_id||"");
      if(!gatewayId) return json({error:"order_id required"},400);
      const {data:draft}=await admin.from("service_payment_drafts").select("*").eq("gateway_order_id",gatewayId).maybeSingle();
      if(!draft) return json({status:"ignored"});
      const result=await settle(draft);
      return json(result);
    }
    if(req.method!=="POST") return json({error:"POST only"},405);
    const user=await userFrom(req);
    if(!user) return json({error:"Authentication required"},401);
    const body=await req.json().catch(()=>({}));
    if(action==="draft") {
      const service=cleanText(body.service_type,20), method=paymentMode(body.payment_method);
      if(!["lab","nurse","ambulance"].includes(service)) return json({error:"Unsupported service."},400);
      if(method!=="online") return json({error:"Use the COD action for cash-on-delivery bookings."},400);
      const q=await quote(service,body.booking_payload||{},user.id,userClientFor(req));
      const id="MFS-"+crypto.randomUUID();
      const {data,error}=await admin.from("service_payment_drafts").insert({id,user_id:user.id,service_type:service,payment_method:method,amount:q.amount,status:"created",booking_payload:q.payload}).select("id,amount,expires_at").single();
      if(error||!data) return json({error:"Could not create service payment draft."},500);
      return json({draft_id:data.id,amount:data.amount,expires_at:data.expires_at,status:"created"});
    }
    if(action==="create") {
      const id=cleanText(body.draft_id,80);
      const {data:draft,error}=await admin.from("service_payment_drafts").select("*").eq("id",id).eq("user_id",user.id).single();
      if(error||!draft) return json({error:"Payment draft not found."},404);
      if(draft.status==="gateway_opened"&&draft.payment_url) return json({payment_url:draft.payment_url,gateway_order_id:draft.gateway_order_id,amount:draft.gateway_amount,reused:true});
      if(draft.status!=="created"||new Date(draft.expires_at).getTime()<Date.now()) return json({error:"Draft expired or already used."},409);
      const {data:claimed,error:claimError}=await admin.from("service_payment_drafts").update({status:"gateway_opened"}).eq("id",id).eq("status","created").select("*").single();
      if(claimError||!claimed) return json({error:"Checkout already started; check status."},409);
      const response=await fetch("https://famgateway.in/api/create-order",{method:"POST",headers:{"Content-Type":"application/json","X-Api-Key":env("FAMGATEWAY_API_KEY"),Accept:"application/json"},body:JSON.stringify({amount:Number(Number(claimed.amount).toFixed(2)),customer_name:"MediFinder India Customer",customer_phone:cleanText(body.mobile,10),customer_email:String(user.email||""),redirect_url:callback(id),webhook_url:baseUrl+"?action=webhook"}),signal:AbortSignal.timeout(15000)}).catch(()=>null);
      if(!response) return json({status:"processing",notice:"Checkout request timed out. Check status before retrying."},202);
      const result=await response.json().catch(()=>({})), data=result?.data||result;
      const gatewayId=String(data?.order_id||data?.id||"");
      const amount=Number(data?.payable_amount??data?.amount);
      let payUrl="";try{const u=new URL(String(data?.payment_url||data?.checkout_url||data?.url||""));if(u.protocol==="https:"&&u.hostname==="famgateway.in"&&u.pathname==="/pay.php")payUrl=u.toString();}catch{}
      if(!response.ok||String(result?.status||"").toLowerCase()!=="success"||!gatewayId||!Number.isFinite(amount)||Math.abs(amount-Number(claimed.amount))>=0.01||!payUrl) return json({error:"FamGateway did not return a valid service checkout link. Do not pay."},502);
      const {error:saveError}=await admin.from("service_payment_drafts").update({gateway_order_id:gatewayId,gateway_amount:amount,payment_url:payUrl}).eq("id",id).eq("status","gateway_opened");
      if(saveError) return json({error:"Gateway session could not be saved. Do not pay again."},202);
      return json({payment_url:payUrl,gateway_order_id:gatewayId,amount,status:"gateway_opened"});
    }
    if(action==="status") {
      const id=cleanText(body.draft_id,80);
      const {data:draft,error}=await admin.from("service_payment_drafts").select("*").eq("id",id).eq("user_id",user.id).single();
      if(error||!draft) return json({error:"Payment draft not found."},404);
      if(draft.status==="booked") return json({status:"booked",booking_id:draft.booking_id});
      if(draft.status==="verified") return json(await settle(draft));
      if(draft.status!=="gateway_opened"||!draft.gateway_order_id) return json({status:draft.status});
      return json(await settle(draft));
    }
    if(action==="cod") {
      const service=cleanText(body.service_type,20);
      const requestId=cleanText(body.request_id,80);
      if(!["lab","nurse","ambulance"].includes(service)) return json({error:"Unsupported COD service."},400);
      if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) return json({error:"A valid booking request ID is required."},400);
      const q=await quote(service,body.booking_payload||{},user.id,userClientFor(req));
      let {data:existing,error:existingError}=await admin.from("service_payment_drafts")
        .select("id,status,booking_id,booking_claimed_at,amount")
        .eq("user_id",user.id).eq("service_type",service).eq("payment_method","cod")
        .eq("client_request_id",requestId).maybeSingle();
      if(existingError) throw new Error("Could not check COD booking request.");
      if(existing?.status==="booked"&&existing.booking_id) return json({status:"booked",booking_id:existing.booking_id,payment_status:"Unpaid",amount:Number(existing.amount||q.amount)});
      if(existing?.booking_claimed_at) return json({status:"processing",draft_id:existing.id,amount:Number(existing.amount||q.amount)});
      if(!existing){
        const {data:created,error}=await admin.from("service_payment_drafts").insert({
          id:crypto.randomUUID(),user_id:user.id,service_type:service,payment_method:"cod",
          amount:q.amount,currency:"INR",status:"created",booking_payload:q.payload,
          client_request_id:requestId,expires_at:new Date(Date.now()+30*60*1000).toISOString()
        }).select("id,status,booking_id,booking_claimed_at,amount").single();
        if(error){
          if(error.code==="23505"){
            const {data:retry}=await admin.from("service_payment_drafts").select("id,status,booking_id,booking_claimed_at,amount")
              .eq("user_id",user.id).eq("service_type",service).eq("payment_method","cod").eq("client_request_id",requestId).maybeSingle();
            existing=retry;
          }else throw new Error("Could not save COD booking request: "+error.message);
        }else existing=created;
      }
      if(existing?.status==="booked"&&existing.booking_id) return json({status:"booked",booking_id:existing.booking_id,payment_status:"Unpaid",amount:Number(existing.amount||q.amount)});
      if(!existing?.id) throw new Error("COD booking request could not be saved.");
      const claimAt=new Date().toISOString();
      const {data:claim,error:claimError}=await admin.from("service_payment_drafts")
        .update({booking_claimed_at:claimAt,updated_at:claimAt})
        .eq("id",existing.id).is("booking_claimed_at",null).eq("status","created")
        .select("id").maybeSingle();
      if(claimError) throw new Error("Could not lock COD booking request.");
      if(!claim) return json({status:"processing",draft_id:existing.id,amount:Number(existing.amount||q.amount)});
      const draft={user_id:user.id,service_type:service,payment_method:"cod",booking_payload:q.payload};
      const booking=await insertBooking(draft,"Unpaid",null);
      const {error:finishError}=await admin.from("service_payment_drafts")
        .update({status:"booked",booking_id:booking.id,updated_at:new Date().toISOString()})
        .eq("id",existing.id).eq("booking_claimed_at",claimAt);
      if(finishError) throw new Error("Booking was created but COD request finalization needs Admin review.");
      return json({status:"booked",booking_id:booking.id,payment_status:"Unpaid",amount:q.amount});
    }
    return json({error:"Unknown action"},400);
  } catch(e) { return json({error:e instanceof Error?e.message:"Service payment failed"},400); }
});