import { describe, expect, it } from 'vitest';
import { asksForMoney } from '../SaidBack';

describe('a bill from a supplier is not said as asking for money', () => {
    it.each(['vendor_name', 'supplier', 'seller', 'merchant', 'payee', 'beneficiary', 'biller', 'store_name', 'creditor'])('leaves the direction unsaid with a %s', (key) => {
        const args = { [key]: 'Noor Flowers', customer_name: 'Ali', amount: 45, currency: 'KWD' };
        expect(asksForMoney('CREATE_INVOICE', args)).toBe(false);
    });

    it('still asks where only the customer is named', () => {
        expect(asksForMoney('CREATE_INVOICE', { customer_name: 'Ali', amount: 45, currency: 'KWD' })).toBe(true);
    });
});
