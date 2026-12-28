import { X509Certificate } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { rootCertificates } from 'node:tls';

// Workers does not expose Node's bundled Mozilla trust store at runtime.
// Index the public roots by subject to load only the CAs that can anchor an Alexa certificate chain.
const bySubject = {};
for (const pem of rootCertificates) {
  const { subject } = new X509Certificate(pem);
  (bySubject[subject] ??= []).push(pem);
}
writeFileSync(new URL('../src/alexa-trust-roots.json', import.meta.url), `${JSON.stringify(bySubject, null, 2)}\n`);
