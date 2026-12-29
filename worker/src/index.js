import { alexaEndpoint } from './alexa-endpoint.js';

const columns = 'id, customer, service, due_date AS dueDate, status, phone, created_at AS createdAt, updated_at AS updatedAt';
const statuses = new Set(['recebido', 'em_andamento', 'pronto', 'entregue']);

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function authorized(request, env) {
  const authorization = request.headers.get('Authorization') ?? '';
  if (!authorization.startsWith('Bearer ') || authorization.length > 300) return false;
  const encoder = new TextEncoder();
  const digest = async value => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
  const received = await digest(authorization.slice(7));
  for (const secret of [env.APP_TOKEN, env.ALEXA_TOKEN]) {
    if (typeof secret !== 'string' || secret.length < 24) continue;
    const expected = await digest(secret);
    let difference = 0;
    for (let index = 0; index < expected.length; index++) difference |= expected[index] ^ received[index];
    if (difference === 0) return true;
  }
  return false;
}

function requiredText(value, maxLength, label) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    throw new RequestError(400, `${label} deve ter entre 1 e ${maxLength} caracteres.`);
  }
  return value.trim();
}

function dueDate(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) {
    throw new RequestError(400, 'Informe uma data no formato AAAA-MM-DD.');
  }
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new RequestError(400, 'Informe uma data válida.');
  }
  return value;
}

// Guarda só os dígitos com o código do país, no formato que o link do WhatsApp exige.
function phoneNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const text = typeof value === 'string' && value.length <= 40 ? value.trim() : '-';
  if (!text) return null;
  if (/^\+?[\d\s().-]+$/.test(text)) {
    let digits = text.replace(/\D/g, '');
    const foreign = text.startsWith('+') && !digits.startsWith('55');
    if (foreign && /^[1-9]\d{7,14}$/.test(digits)) return digits;
    if (!foreign) {
      digits = digits.replace(/^0+/, '');
      if (/^55\d{10,11}$/.test(digits)) digits = digits.slice(2);
      if (/^[1-9][1-9](?:9\d{8}|[2-9]\d{7})$/.test(digits)) return `55${digits}`;
    }
  }
  throw new RequestError(400, 'Informe o telefone com DDD, como (11) 91234-5678.');
}

async function readText(request, maxBytes) {
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError(400, 'Envie um objeto JSON.');
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new RequestError(413, 'O pedido excede o tamanho permitido.');
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

async function readBody(request) {
  const text = await readText(request, 8192);
  try {
    const body = JSON.parse(text);
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    // Invalid JSON and non-object values have the same client response.
  }
  throw new RequestError(400, 'Envie um objeto JSON válido.');
}

async function createOrder(db, request) {
  const body = await readBody(request);
  const requestId = requiredText(body.requestId, 128, 'Identificador do envio');
  const customer = requiredText(body.customer, 100, 'Cliente');
  const service = requiredText(body.service, 240, 'Serviço');
  const date = dueDate(body.dueDate);
  const phone = phoneNumber(body.phone);
  const inserted = await db.prepare(`INSERT INTO orders (request_id, customer, service, due_date, phone)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(request_id) DO NOTHING RETURNING ${columns}`)
    .bind(requestId, customer, service, date, phone).first();
  if (inserted) return json(inserted, 201);

  const existing = await db.prepare(`SELECT ${columns} FROM orders WHERE request_id = ?`).bind(requestId).first();
  return json(existing);
}

// Ignora acentos, maiúsculas e letras dobradas, porque a Alexa pode transcrever Giovanna como Giovana.
function nameWords(value) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/(.)\1+/gu, '$1').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

async function findByCustomer(db, value) {
  const wanted = nameWords(requiredText(value, 100, 'Cliente'));
  const { results } = await db.prepare(`SELECT ${columns} FROM orders ORDER BY status = 'entregue', id DESC LIMIT 1000`).all();
  const orders = results.filter(order => {
    const words = nameWords(order.customer);
    return wanted.length && wanted.every(word => words.includes(word));
  });
  return json({ orders: orders.slice(0, 50), nextBefore: null });
}

async function listOrders(db, params) {
  if (params.has('customer')) return findByCustomer(db, params.get('customer'));
  const date = params.has('dueDate') ? dueDate(params.get('dueDate')) : null;
  const cursor = params.get('before') ?? '';
  if (cursor && (!/^[1-9]\d*$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))) {
    throw new RequestError(400, 'Página inválida.');
  }
  const limit = 50;
  const conditions = [];
  const values = [];
  if (cursor) { conditions.push('id < ?'); values.push(Number(cursor)); }
  if (date) { conditions.push('due_date = ?'); values.push(date); }
  if (params.get('pending') === 'true') conditions.push("status != 'entregue'");
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const { results } = await db.prepare(`SELECT ${columns} FROM orders ${where} ORDER BY id DESC LIMIT ?`)
    .bind(...values, limit + 1).all();
  const orders = results.slice(0, limit);
  return json({ orders, nextBefore: results.length > limit ? orders.at(-1).id : null });
}

async function updateOrder(db, request, id) {
  const body = await readBody(request);
  const changes = [];
  const values = [];
  for (const [field, column, validate] of [
    ['customer', 'customer', value => requiredText(value, 100, 'Cliente')],
    ['service', 'service', value => requiredText(value, 240, 'Serviço')],
    ['dueDate', 'due_date', dueDate],
    ['phone', 'phone', phoneNumber],
    ['status', 'status', value => {
      if (!statuses.has(value)) throw new RequestError(400, 'Status inválido.');
      return value;
    }]
  ]) {
    if (Object.hasOwn(body, field)) {
      changes.push(`${column} = ?`);
      values.push(validate(body[field]));
    }
  }
  if (!changes.length) throw new RequestError(400, 'Informe ao menos um campo para atualizar.');
  return db.prepare(`UPDATE orders SET ${changes.join(', ')},
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? RETURNING ${columns}`)
    .bind(...values, id).first();
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const { pathname } = url;
      const { method } = request;
      if (pathname === '/alexa') {
        if (method !== 'POST') return json({ error: 'Método não permitido.' }, 405);
        return await alexaEndpoint(request.headers, await readText(request, 65536), env, url.origin,
          (input, options) => this.fetch(new Request(input, options), env));
      }
      if (pathname === '/health' && method === 'GET') {
        await env.DB.prepare('SELECT id FROM orders LIMIT 1').first();
        return json({ status: 'ok' });
      }
      const orderId = /^\/v1\/orders\/([1-9]\d*)$/.exec(pathname)?.[1];
      if (pathname !== '/v1/orders' && !orderId) return json({ error: 'Endereço não encontrado.' }, 404);
      if (!(await authorized(request, env))) return json({ error: 'Acesso não autorizado.' }, 401);
      if (pathname === '/v1/orders') {
        if (method === 'GET') return await listOrders(env.DB, url.searchParams);
        if (method === 'POST') return await createOrder(env.DB, request);
        return json({ error: 'Método não permitido.' }, 405);
      }
      const id = Number(orderId);
      if (!Number.isSafeInteger(id)) return json({ error: 'Pedido não encontrado.' }, 404);
      if (method !== 'GET' && method !== 'PATCH') return json({ error: 'Método não permitido.' }, 405);
      const order = method === 'PATCH'
        ? await updateOrder(env.DB, request, id)
        : await env.DB.prepare(`SELECT ${columns} FROM orders WHERE id = ?`).bind(id).first();
      return order ? json(order) : json({ error: 'Pedido não encontrado.' }, 404);
    } catch (error) {
      if (error instanceof RequestError) return json({ error: error.message }, error.status);
      console.error('Falha interna no Worker', error.name);
      return json({ error: 'Não foi possível completar a operação. Tente novamente.' }, 500);
    }
  }
};

