import {
  CreatePaymentInput,CreatePaymentResult,PaymentProvider,
  PaymentProviderError,paiseToAmountString,
} from './payment-provider.interface';

// Manual UPI provider = current NOVYX behaviour, unchanged: the route builds
// the QR URI from the attempt's recipient snapshot (buildUpiUri in
// payment.service), the customer scans + pays, submits the UTR, and an admin
// verifies. This adapter makes no network call and invents no gateway ids;
// it exists so the creation hook has one uniform provider seam and so the
// manual path is the explicit fallback whenever YouPI is disabled or fails.
export class ManualUpiAdapter implements PaymentProvider{
  readonly name='manual_upi' as const;
  isEnabled():boolean{ return true; }
  async createPayment(input:CreatePaymentInput):Promise<CreatePaymentResult>{
    if(!input.attemptId||!input.bookingId)
      throw new PaymentProviderError('INVALID_INPUT','attemptId and bookingId are required');
    paiseToAmountString(input.amountPaise); // validates positive integer paise
    if(input.currency!=='INR'||input.method!=='MANUAL_UPI')
      throw new PaymentProviderError('INVALID_INPUT','only INR / MANUAL_UPI is supported');
    return{
      provider:'manual_upi',
      gatewayStatus:'MANUAL',
      amountPaise:input.amountPaise,
      currency:'INR',
      paymentMethod:'MANUAL_UPI',
    };
  }
}
export const manualUpiAdapter=new ManualUpiAdapter();
