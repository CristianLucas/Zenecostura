import { X509Certificate, verify } from 'node:crypto';
import forge from 'node-forge';
import { makeHandler } from '../../alexa/index.mjs';
import trustRoots from './alexa-trust-roots.json' with { type: 'json' };
import { createVoiceAgent } from './voice-agent.js';

const maxClockDifference = 150_000;
const certificateCache = new Map();

function invalidRequest() {
  return Response.json({ error: 'Requisição Alexa inválida.' }, { status: 400 });
}

async function verifySignature(certUrl, signature, body) {
  const cached = certificateCache.get(certUrl);
  if (cached && cached.expiresAt > Date.now()) {
    return verify('RSA-SHA256', Buffer.from(body), cached.key, signature);
  }
  certificateCache.delete(certUrl);

  const response = await fetch(certUrl, { redirect: 'error', signal: AbortSignal.timeout(2500) });
  if (!response.ok || Number(response.headers.get('content-length')) > 32768) return false;
  const pem = await response.text();
  if (pem.length > 32768) return false;
  const parts = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  if (!parts.length || parts.length > 8) return false;

  const leaf = new X509Certificate(parts[0]);
  const key = leaf.publicKey;
  if (key.asymmetricKeyType !== 'rsa' || !verify('RSA-SHA256', Buffer.from(body), key, signature)) return false;

  const chain = parts.map(certificate => forge.pki.certificateFromPem(certificate));
  const altNames = chain[0].getExtension('subjectAltName')?.altNames ?? [];
  if (!altNames.some(name => name.type === 2 && name.value === 'echo-api.amazon.com')) return false;

  const top = new X509Certificate(parts.at(-1));
  const roots = [...(trustRoots[top.issuer] ?? []), ...(trustRoots[top.subject] ?? [])];
  if (!roots.length || !forge.pki.verifyCertificateChain(forge.pki.createCaStore(roots), chain)) return false;

  if (certificateCache.size >= 4) certificateCache.delete(certificateCache.keys().next().value);
  const expiresAt = Math.min(Date.now() + 3600000, ...chain.map(certificate => certificate.validity.notAfter.getTime()));
  certificateCache.set(certUrl, { key, expiresAt });
  return true;
}

export async function alexaEndpoint(headers, body, env, origin, fetchApi) {
  const certHeader = headers.get('signaturecertchainurl');
  const signature = headers.get('signature-256');
  if (!certHeader || !signature || signature.length > 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) return invalidRequest();

  let event;
  try {
    const cert = new URL(certHeader);
    if (cert.origin !== 'https://s3.amazonaws.com' || cert.username || cert.password || cert.search || cert.hash
      || !/^\/echo\.api\/[A-Za-z0-9._-]+\.pem$/.test(cert.pathname)) return invalidRequest();
    event = JSON.parse(body);
    const timestamp = Date.parse(event?.request?.timestamp);
    if (!Number.isFinite(timestamp) || Math.abs(Date.now() - timestamp) > maxClockDifference) return invalidRequest();
    if (!await verifySignature(cert.href, Buffer.from(signature, 'base64'), body)) return invalidRequest();
  } catch (error) {
    console.warn('Falha na validação HTTPS da Alexa', error.name);
    return invalidRequest();
  }

  const system = event.context?.System;
  const userId = system?.user?.userId;
  let allowedUser;
  if (system?.application?.applicationId === env.ALEXA_SKILL_ID && typeof userId === 'string' && env.ALEXA_USER_HASH) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(userId));
    const hash = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
    if (hash === env.ALEXA_USER_HASH) allowedUser = userId;
  }
  const handler = makeHandler({
    API_URL: origin,
    ALEXA_TOKEN: env.ALEXA_TOKEN,
    ALEXA_SKILL_ID: env.ALEXA_SKILL_ID,
    ALEXA_USER_ID: allowedUser,
    ATELIER_TIME_ZONE: env.ATELIER_TIME_ZONE
  }, fetchApi, createVoiceAgent(env.AI));
  return Response.json(await handler(event), { headers: { 'Cache-Control': 'no-store' } });
}
