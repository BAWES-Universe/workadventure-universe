import { describe, expect, it } from 'vitest';
import { isPublicAddress } from '../../services/PublicAddress';

describe('isPublicAddress', () => {
    it.each(['8.8.8.8', '93.184.216.34', '2606:4700:4700::1111', '2a00:1450:4001:81b::200e'])('takes the public address %s', (address) => {
        expect(isPublicAddress(address)).toBe(true);
    });

    it.each([
        '0.0.0.0',
        '10.1.2.3',
        '100.64.0.1',
        '127.0.0.1',
        '169.254.169.254',
        '172.16.0.1',
        '172.31.255.255',
        '192.168.1.1',
        '198.18.0.1',
        '224.0.0.1',
        '255.255.255.255',
        '::',
        '::1',
        'fe80::1',
        'fc00::1',
        'fd12:3456::1',
        'ff02::1',
        '2001:db8::1',
        // documentation space (3fff::/20) and SRv6 SIDs (5f00::/16): not on the internet
        '3fff::1',
        '3fff:fff:ffff::1',
        '5f00::1',
        '5f00:ffff::1',
    ])('refuses the private or reserved address %s', (address) => {
        expect(isPublicAddress(address)).toBe(false);
    });

    it.each([
        '::ffff:127.0.0.1',
        '::ffff:10.0.0.1',
        '::ffff:7f00:1',
        '::ffff:a9fe:a9fe',
        '64:ff9b::7f00:1',
        '64:ff9b::a00:1',
        '64:ff9b:1::a00:1',
        '64:ff9b:1::808:808',
        '2002:7f00:1::1',
        '2002:a9fe:a9fe::1',
        '::ffff:0:10.0.0.1',
        '::ffff:0:a00:1',
        '::ffff:0:7f00:1',
    ])('refuses a private IPv4 address hidden in the IPv6 address %s', (address) => {
        expect(isPublicAddress(address)).toBe(false);
    });

    it('takes a public IPv4 address carried in an IPv6 one', () => {
        expect(isPublicAddress('::ffff:8.8.8.8')).toBe(true);
        expect(isPublicAddress('::ffff:0:8.8.8.8')).toBe(true);
    });

    it.each(['', 'localhost', 'example.com', '1.2.3', '999.1.1.1', '1.2.3.4.5', 'http://127.0.0.1'])('refuses what is not an address: %j', (value) => {
        expect(isPublicAddress(value)).toBe(false);
    });
});
