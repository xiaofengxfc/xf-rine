import { isLocalOrigin, isLoopbackAddress } from '../src/httpSecurity.js';

const checks: [string, boolean][] = [
  ['reject non-loopback origins even when their host matches the request',
    isLocalOrigin('http://evil.example:8787') === false],
  ['reject LAN IP origins',
    isLocalOrigin('http://192.168.1.7:8787') === false],
  ['reject the opaque origin',
    isLocalOrigin('null') === false],
  ['allow loopback browser origins',
    isLocalOrigin('http://localhost:5173') === true],
  ['allow desktop window origins',
    isLocalOrigin('http://127.0.0.1:8787') === true],
  ['recognize IPv4 loopback', isLoopbackAddress('127.0.0.1')],
  ['recognize IPv4-mapped loopback', isLoopbackAddress('::ffff:127.0.0.1')],
  ['recognize IPv6 loopback', isLoopbackAddress('::1')],
  ['reject non-loopback IPv6 ending in ::1', !isLoopbackAddress('2001:db8::1')],
];

let failures = 0;
for (const [name, passed] of checks) {
  if (passed) console.log('  ✓ ' + name);
  else { failures += 1; console.error('  ✗ ' + name); }
}

if (failures) process.exit(1);
console.log('✓ HTTP origin and local-address checks passed');
