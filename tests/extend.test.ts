import {describe,it,expect} from 'vitest';
import {paymentDueOf,extraChargeFor,findExtendConflict} from '../src/services/admin-booking.service';
import {amountPaiseOf} from '../src/services/payment.service';
describe('extend calculation ₹11 + 2hr',()=>{
  const b={total:33,extraDue:22,paymentStatus:'pay_at_parlor',pricePerHourPerPersonPaise:1100,playerCount:1,durationHours:3};
  it('paid 11 unpaid 22 total 33',()=>{
    expect(paymentDueOf(b)).toBe(22);
    expect(b.total-paymentDueOf(b)).toBe(11);
    expect(amountPaiseOf(b)).toBe(2200);
  });
  it('extra charge 2hr = 22',()=>expect(extraChargeFor({...b,total:11,durationHours:1},2)).toBe(22));
  it('conflict next slot, touching allowed',()=>{
    const others=[{_id:'x',startMin:720,endMin:780,start:'12:00',code:'PSB2'}];
    expect(findExtendConflict(others,'me',660,780)?.code).toBe('PSB2');
    expect(findExtendConflict(others,'me',660,720)).toBeNull();
  });
});
