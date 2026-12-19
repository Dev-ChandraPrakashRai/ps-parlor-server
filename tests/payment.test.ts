import {describe,it,expect,beforeAll,afterAll} from 'vitest';
import mongoose,{Types} from 'mongoose';
import {MongoMemoryServer} from 'mongodb-memory-server';
import {
  buildUpiUri,buildUpiQueries,resolvePaymentConfig,mergePaymentConfig,validateMerchantQrAsset,
  getOrCreatePaymentAttempt,claimUpiPayment,verifyPayment,rejectPayment,
  reconcilePayment,normalizeUtr,isValidUtr,
} from '../src/services/payment.service';
import {Booking,Payment,PaymentAttempt} from '../src/models';

describe('buildUpiUri',()=>{
  it('builds pa/pn/am/cu/tn with exactly 2 decimals from integer paise',()=>{
    expect(buildUpiUri({pa:'chandrarai655@naviaxis',pn:'CHANDRA PRAKASH RAI',amountPaise:48000,tn:'PSB123'}))
      .toBe('upi://pay?pa=chandrarai655@naviaxis&pn=CHANDRA%20PRAKASH%20RAI&am=480.00&cu=INR&tn=PSB123');
    expect(buildUpiUri({pa:'a@okhdfc',pn:'A',amountPaise:5050,tn:'X'})).toContain('am=50.50');
    expect(buildUpiUri({pa:'a@okhdfc',pn:'A',amountPaise:1,tn:'X'})).toContain('am=0.01');
    expect(buildUpiUri({pa:'a@okhdfc',pn:'A',amountPaise:99999,tn:'X'})).toContain('am=999.99');
  });
  it('encodeURIComponent-escapes every value (no & or = injection)',()=>{
    const uri=buildUpiUri({pa:'a@b',pn:'A&B=C D',amountPaise:100,tn:'PSB&mc=1234'});
    expect(uri).toContain('pn=A%26B%3DC%20D');
    expect(uri).toContain('tn=PSBmc1234'); // tn alphanumeric only
    expect(uri.split('&')).toHaveLength(5);
  });
  it('never emits merchant parameters mc/mid/tr/orgid/sign',()=>{
    const uri=buildUpiUri({pa:'chandrarai655@naviaxis',pn:'CHANDRA PRAKASH RAI',amountPaise:5000,tn:'PSB1'});
    for(const k of ['mc=','mid=','tr=','orgid=','sign=']) expect(uri).not.toContain(k);
    expect(uri.match(/pa=/g)).toHaveLength(1);
    expect(uri.match(/am=/g)).toHaveLength(1);
  });
  it('Paytm merchant standee payload (pa+pn only) -> ₹1 intent example, no invented params',()=>{
    // Owner standee QR decoded payload: upi://pay?pa=paytmqr6igwx2@ptys&pn=Paytm
    // (no mc/tr/mid in the authorized payload — none may be added).
    const uri=buildUpiUri({pa:'paytmqr6igwx2@ptys',pn:'Paytm',amountPaise:100,tn:'PSBTEST1'});
    expect(uri).toBe('upi://pay?pa=paytmqr6igwx2@ptys&pn=Paytm&am=1.00&cu=INR&tn=PSBTEST1');
  });
  it('tr/url/orgid/sign kabhi nahi, mc sirf genuine 4-digit par',()=>{
    const uri=buildUpiUri({pa:'paytm.s4vfz7k@pty',pn:'Chandra Prakash Rai',amountPaise:7003,tn:'PSB123456'});
    for(const k of ['tr=','url=','orgid=','sign=','mc=']) expect(uri).not.toContain(k);
    const withMc=buildUpiUri({pa:'shop@okaxis',pn:'Shop',amountPaise:7003,tn:'PSB1',mc:'5411'});
    expect(withMc).toContain('&mc=5411&am=70.03');
    expect(buildUpiUri({pa:'a@b',pn:'A',amountPaise:100,tn:'X',mc:'fake'})).not.toContain('mc=');
  });
  it('withAmount + withoutAmount dono query/URI',()=>{
    const q=buildUpiQueries({pa:'chandrarai655@naviaxis',pn:'CHANDRA PRAKASH RAI',amountPaise:107,tn:'PSB-42'});
    expect(q.withAmountQuery).toBe('pa=chandrarai655@naviaxis&pn=CHANDRA%20PRAKASH%20RAI&am=1.07&cu=INR&tn=PSB42');
    expect(q.withoutAmountQuery).toBe('pa=chandrarai655@naviaxis&pn=CHANDRA%20PRAKASH%20RAI&cu=INR&tn=PSB42');
    expect(q.upiUri).toBe('upi://pay?'+q.withAmountQuery);
    expect(q.upiUriNoAmount).toBe('upi://pay?'+q.withoutAmountQuery);
    for(const k of ['tr=','mc=','orgid=','sign=']) { expect(q.upiUri).not.toContain(k); expect(q.upiUriNoAmount).not.toContain(k); }
  });
  it('rejects missing VPA and non-positive amount',()=>{
    expect(()=>buildUpiUri({pa:'',pn:'A',amountPaise:100,tn:'X'})).toThrowError(/UPI ID is not set/);
    expect(()=>buildUpiUri({pa:'a@b',pn:'A',amountPaise:0,tn:'X'})).toThrowError(/positive/);
  });
});

describe('resolvePaymentConfig / intentSupported',()=>{
  const legacy={name:'NOVYX',upiId:'chandrarai655@naviaxis',upiName:'CHANDRA PRAKASH RAI'};
  it('legacy fallback: manual_qr, intent unsupported, no static QR',()=>{
    const c=resolvePaymentConfig(legacy);
    expect(c).toMatchObject({paymentMode:'manual_qr',recipientVpa:'chandrarai655@naviaxis',
      registeredName:'CHANDRA PRAKASH RAI',intentSupported:false,staticQr:false,merchantQrAsset:null});
  });
  it('registeredName falls back to parlor name; paymentConfig wins over legacy',()=>{
    expect(resolvePaymentConfig({name:'NOVYX',upiId:'a@b'}).registeredName).toBe('NOVYX');
    const c=resolvePaymentConfig({...legacy,paymentConfig:{recipientVpa:'shop@okaxis',registeredName:'NOVYX Store'}});
    expect(c.recipientVpa).toBe('shop@okaxis'); expect(c.registeredName).toBe('NOVYX Store');
  });
  it('intentSupported only when merchant_intent + enabled + verified (all three)',()=>{
    const base={...legacy,paymentConfig:{paymentMode:'merchant_intent',merchantIntentEnabled:true,
      verifiedMerchantConfiguration:true,providerName:'Razorpay'}};
    expect(resolvePaymentConfig(base).intentSupported).toBe(true);
    expect(resolvePaymentConfig({...legacy,paymentConfig:{...base.paymentConfig,paymentMode:'manual_qr'}}).intentSupported).toBe(false);
    expect(resolvePaymentConfig({...legacy,paymentConfig:{...base.paymentConfig,merchantIntentEnabled:false}}).intentSupported).toBe(false);
    expect(resolvePaymentConfig({...legacy,paymentConfig:{...base.paymentConfig,verifiedMerchantConfiguration:false}}).intentSupported).toBe(false);
    // Personal VPA default state can never support intent:
    expect(resolvePaymentConfig({...legacy,paymentConfig:{merchantIntentEnabled:true}}).intentSupported).toBe(false);
  });
  it('staticQr reflects uploaded merchant QR asset',()=>{
    const c=resolvePaymentConfig({...legacy,paymentConfig:{merchantQrAsset:'data:image/png;base64,iVBORw0KGgo='}});
    expect(c.staticQr).toBe(true); expect(c.merchantQrAsset).toContain('data:image/png');
  });
});

describe('mergePaymentConfig (admin PUT validation)',()=>{
  it('rejects merchant_intent without enabled+verified+provider',()=>{
    expect(()=>mergePaymentConfig({},{paymentMode:'merchant_intent'}))
      .toThrowError(/merchant_intent requires/);
    expect(()=>mergePaymentConfig({},{paymentMode:'merchant_intent',merchantIntentEnabled:true,verifiedMerchantConfiguration:true}))
      .toThrowError(/merchant_intent requires/);
    const okCfg=mergePaymentConfig({},{paymentMode:'merchant_intent',merchantIntentEnabled:true,
      verifiedMerchantConfiguration:true,providerName:'Cashfree'});
    expect(okCfg.paymentMode).toBe('merchant_intent'); expect(okCfg.updatedAt).toBeInstanceOf(Date);
  });
  it('rejects bad mode; manual_qr always allowed',()=>{
    expect(()=>mergePaymentConfig({},{paymentMode:'intent'})).toThrowError(/paymentMode/);
    expect(mergePaymentConfig({},{paymentMode:'manual_qr',recipientVpa:' a@b '}).recipientVpa).toBe('a@b');
  });
  it('validates QR asset type/size and sanitizes SVG',()=>{
    expect(()=>validateMerchantQrAsset('https://example.com/qr.png')).toThrowError(/data URL/);
    expect(()=>validateMerchantQrAsset('data:image/gif;base64,R0lGODlh')).toThrowError(/data URL/);
    const big='data:image/png;base64,'+Buffer.alloc(701*1024,1).toString('base64');
    expect(()=>validateMerchantQrAsset(big)).toThrowError(/700KB/);
    const svg='<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script>'+
      '<a href="javascript:alert(3)"><rect width="10" height="10"/></a></svg>';
    const v=validateMerchantQrAsset('data:image/svg+xml;base64,'+Buffer.from(svg).toString('base64'));
    const decoded=Buffer.from(v.asset.split(',')[1],'base64').toString('utf8');
    expect(v.mime).toBe('image/svg+xml');
    expect(decoded).not.toContain('<script'); expect(decoded).not.toContain('onload');
    expect(decoded).not.toContain('javascript:'); expect(decoded).toContain('<rect');
    const png=validateMerchantQrAsset('data:image/png;base64,iVBORw0KGgo=');
    expect(png.mime).toBe('image/png');
  });
  it('clearing merchantQrAsset removes asset + mime',()=>{
    const c=mergePaymentConfig({merchantQrAsset:'data:image/png;base64,AA==',merchantQrMime:'image/png'},
      {merchantQrAsset:null});
    expect(c.merchantQrAsset).toBeUndefined(); expect(c.merchantQrMime).toBeUndefined();
  });
});

describe('payment attempt flow (in-memory Mongo)',()=>{
  const parlor:any={name:'NOVYX',upiId:'chandrarai655@naviaxis',upiName:'CHANDRA PRAKASH RAI',paymentConfig:{}};
  let seq=0;
  async function mkBooking(over:any={}){
    seq++;
    return Booking.create({code:`PSBPAY${seq}`,userId:new Types.ObjectId(),
      parlorId:new Types.ObjectId(),stationId:new Types.ObjectId(),
      date:'2026-12-20',start:'16:00',end:'17:00',startMin:960,endMin:1020,
      total:50,totalPaise:5000,paymentStatus:'upi_pending',status:'pending',
      paymentMethod:'upi',qrToken:`paytok-${seq}-${Date.now()}`,...over});
  }

  let mongod:any;
  beforeAll(async()=>{ mongod=await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); },60000);
  afterAll(async()=>{ await mongoose.disconnect(); await mongod.stop(); });

  it('attempt idempotent -> UTR claim -> verify once; dup UTR 409; reject reopens',async()=>{
    {
      const b:any=await mkBooking();
      const r1=await getOrCreatePaymentAttempt(b,parlor);
      expect(r1.expired).toBe(false);
      expect(r1.attempt.status).toBe('awaiting_payment');
      expect(r1.attempt.baseAmountPaise).toBe(5000); expect(r1.attempt.amountPaise).toBe(5000+r1.attempt.uniqueOffsetPaise);
      expect(r1.attempt.recipientVpaSnapshot).toBe('chandrarai655@naviaxis');
      expect(new Date(r1.attempt.expiresAt).getTime()-Date.now()).toBeGreaterThan(9*60*1000);
      const r2=await getOrCreatePaymentAttempt(b,parlor);
      expect(String(r2.attempt._id)).toBe(String(r1.attempt._id)); // idempotent
      expect(await PaymentAttempt.countDocuments({bookingId:b._id})).toBe(1);

      // UTR validation: optional, but 12-digit numeric when given
      await expect(claimUpiPayment(b,parlor,'ab-12')).rejects.toMatchObject({status:400,code:'INVALID_UTR'});
      await expect(claimUpiPayment(b,parlor,'12345678901')).rejects.toMatchObject({status:400,code:'INVALID_UTR'});
      await expect(claimUpiPayment(b,parlor,'UTR123456789')).rejects.toMatchObject({status:400,code:'INVALID_UTR'});
      expect(isValidUtr('402912345678')).toBe(true);
      expect(isValidUtr('40291234567')).toBe(false);
      expect(normalizeUtr('  4029 1234 5678 ')).toBe('402912345678');

      const claim=await claimUpiPayment(b,parlor,' 4029 1234 5678 ');
      expect(claim.attempt.status).toBe('verification_pending');
      expect(claim.attempt.transactionReference).toBe('402912345678');
      expect(claim.attempt.claimedAt).toBeTruthy();
      expect(b.paymentStatus).toBe('upi_pending'); // Pending Verification, never auto-paid
      expect(b.paymentReference).toBe('402912345678');
      const again=await claimUpiPayment(b,parlor,'402912345678');
      expect(again.idempotent).toBe(true);

      // same UTR on another booking -> 409
      const b2:any=await mkBooking();
      await expect(claimUpiPayment(b2,parlor,'402912345678'))
        .rejects.toMatchObject({status:409,code:'DUPLICATE_REFERENCE'});

      // verify: paid + confirmed + exactly one ledger record, idempotent
      const v1=await verifyPayment(b,claim.attempt);
      expect(b.paymentStatus).toBe('paid'); expect(b.status).toBe('confirmed');
      expect(v1.attempt.status).toBe('verified'); expect(v1.attempt.verifiedBy).toBe('admin');
      await verifyPayment(b,claim.attempt);
      expect(await Payment.countDocuments({bookingId:b._id,kind:'collection',status:'paid'})).toBe(1);

      // reject path: booking back to pending, attempt rejected with reason
      const b3:any=await mkBooking();
      const a3=(await getOrCreatePaymentAttempt(b3,parlor)).attempt;
      const c3=await claimUpiPayment(b3,parlor,'402987654321');
      await rejectPayment(b3,c3.attempt,'UTR not found in bank');
      expect(b3.paymentStatus).toBe('pending');
      expect(c3.attempt.status).toBe('rejected');
      expect(c3.attempt.rejectionReason).toBe('UTR not found in bank');
      expect(String(a3._id)).toBe(String(c3.attempt._id));
    }
  },60000);

  it('no-UTR claim Pending Verification + duplicate tap idempotent; legacy ref re-claim ok',async()=>{
    const b:any=await mkBooking();
    await getOrCreatePaymentAttempt(b,parlor);
    const c=await claimUpiPayment(b,parlor,'');
    expect(c.attempt.status).toBe('verification_pending');
    expect(b.paymentStatus).toBe('upi_pending');
    const again=await claimUpiPayment(b,parlor,'');
    expect(again.idempotent).toBe(true);
    expect(await PaymentAttempt.countDocuments({bookingId:b._id})).toBe(1);
    // legacy alphanumeric ref already stored: same ref re-claim idempotent, new legacy rejected
    const b2:any=await mkBooking();
    const a2=(await getOrCreatePaymentAttempt(b2,parlor)).attempt;
    a2.transactionReference='OLDREF123'; a2.status='verification_pending'; await a2.save();
    b2.paymentReference='OLDREF123'; b2.paymentClaimedAt=new Date(); await b2.save();
    const legacy=await claimUpiPayment(b2,parlor,'OLDREF123');
    expect(legacy.idempotent).toBe(true);
  },60000);

  it('expiry releases slot; late claim -> reconciliation; conflict 422; refund once',async()=>{
    {
      const stationId=new Types.ObjectId();
      const b:any=await mkBooking({stationId});
      const t0=new Date();
      const r=await getOrCreatePaymentAttempt(b,parlor,t0);
      const later=new Date(t0.getTime()+11*60*1000);
      const r2=await getOrCreatePaymentAttempt(b,parlor,later);
      expect(r2.expired).toBe(true);
      expect(r2.attempt.status).toBe('expired');
      expect(b.status).toBe('expired'); expect(b.paymentStatus).toBe('failed');

      // late UTR claim -> reconciliation_required, booking stays expired
      const claim=await claimUpiPayment(b,parlor,'402900001111',later);
      expect(claim.attempt.status).toBe('reconciliation_required');
      expect(String(claim.attempt._id)).toBe(String(r.attempt._id));
      expect(b.status).toBe('expired');

      // slot taken by another confirmed booking -> reconcile verified conflicts
      await mkBooking({stationId,status:'confirmed',paymentStatus:'paid'});
      await expect(reconcilePayment(b,claim.attempt,'verified'))
        .rejects.toMatchObject({status:422,code:'RECONCILE_CONFLICT'});
      expect(claim.attempt.status).toBe('reconciliation_required');

      // refund: attempt refunded, booking stays expired, one refund record
      await reconcilePayment(b,claim.attempt,'refunded','slot gaya, paisa wapas');
      expect(claim.attempt.status).toBe('refunded');
      expect(b.status).toBe('expired'); expect(b.paymentStatus).toBe('refunded');
      await reconcilePayment(b,claim.attempt,'refunded');
      expect(await Payment.countDocuments({bookingId:b._id,kind:'refund',status:'paid'})).toBe(1);

      // reconciliation verified succeeds when slot is free
      const b2:any=await mkBooking();
      await getOrCreatePaymentAttempt(b2,parlor,t0);
      const c2=await claimUpiPayment(b2,parlor,'402900002222',later);
      expect(c2.attempt.status).toBe('reconciliation_required');
      await reconcilePayment(b2,c2.attempt,'verified');
      expect(b2.status).toBe('confirmed'); expect(b2.paymentStatus).toBe('paid');
      expect(c2.attempt.status).toBe('verified');
    }
  },60000);
});

// @ts-ignore - plain JS module shared with user-app
import {UPI_APPS,androidIntentUrl,appSchemeUrl} from '../../user-app/src/upiApps.js';
describe('UPI app selector URIs (merchant Paytm, ₹1 test)',()=>{
  const uri=buildUpiUri({pa:'paytmqr6igwx2@ptys',pn:'Paytm',amountPaise:100,tn:'PSB123456'});
  it('generic chooser payload exact',()=>{
    expect(uri).toBe('upi://pay?pa=paytmqr6igwx2@ptys&pn=Paytm&am=1.00&cu=INR&tn=PSB123456');
  });
  it('har app package intent me same payload + browser fallback',()=>{
    expect(UPI_APPS.map((a:any)=>a.name)).toEqual(['GPay','PhonePe','Paytm','BHIM','Navi']);
    for(const app of UPI_APPS){
      const href=androidIntentUrl(uri,app.pkg);
      expect(href.startsWith('intent://pay?pa=paytmqr6igwx2@ptys&pn=Paytm&am=1.00&cu=INR&tn=PSB123456#Intent;scheme=upi;package='+app.pkg)).toBe(true);
      expect(href).toContain('S.browser_fallback_url='+encodeURIComponent(uri));
      expect(href.endsWith(';end')).toBe(true);
    }
  });
  it('app scheme variants payload nahi badalte',()=>{
    const byName=Object.fromEntries(UPI_APPS.map((a:any)=>[a.name,a]));
    expect(appSchemeUrl(uri,byName.GPay)).toBe('tez://upi/pay?pa=paytmqr6igwx2@ptys&pn=Paytm&am=1.00&cu=INR&tn=PSB123456');
    expect(appSchemeUrl(uri,byName.PhonePe)).toContain('phonepe://pay?pa=');
    expect(appSchemeUrl(uri,byName.Paytm)).toContain('paytmmp://pay?pa=');
    expect(appSchemeUrl(uri,byName.BHIM)).toContain('bhim://pay?pa=');
    expect(appSchemeUrl(uri,byName.Navi)).toBe(uri); // Navi scheme documented nahi, package intent use hota hai
  });
  it('non-upi URI as-is rehta hai',()=>{
    expect(androidIntentUrl('https://example.com/pay','com.phonepe.app')).toBe('https://example.com/pay');
    expect(androidIntentUrl('','com.phonepe.app')).toBe('');
  });
});
