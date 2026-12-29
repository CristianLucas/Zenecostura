import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { getPlatformProxy } from 'wrangler';
import worker from '../src/index.js';
import { makeHandler } from '../../alexa/index.mjs';
import { createVoiceAgent } from '../src/voice-agent.js';

test('D1, app e skill compartilham o mesmo fluxo de encomendas', async () => {
  const { env, dispose } = await getPlatformProxy({ persist: false, remoteBindings: false });
  const appToken = 'app-token-apenas-para-teste-local';
  const alexaToken = 'alexa-token-apenas-para-teste-local';
  const bindings = { DB: env.DB, APP_TOKEN: appToken, ALEXA_TOKEN: alexaToken };
  const server = createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const result = await worker.fetch(new Request(`http://localhost${incoming.url}`, {
      method: incoming.method, headers: incoming.headers, body: chunks.length ? Buffer.concat(chunks) : undefined
    }), bindings);
    outgoing.writeHead(result.status, Object.fromEntries(result.headers));
    outgoing.end(await result.text());
  });

  try {
    const migrate = async file => {
      const migration = await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8');
      await env.DB.batch(migration.split(';').map(sql => sql.trim()).filter(Boolean).map(sql => env.DB.prepare(sql)));
    };
    // A segunda migração recria a tabela e não pode perder nem renumerar pedidos.
    await migrate('0001_orders.sql');
    await env.DB.prepare(`INSERT INTO orders (id, request_id, customer, service, due_date, status, created_at, updated_at)
      VALUES (7, 'antigo', 'Antiga', 'Barra', '2029-01-01', 'entregue', 'criado', 'alterado')`).run();
    const before = await env.DB.prepare('SELECT * FROM orders').all();
    await migrate('0002_ready_status_and_phone.sql');
    const after = await env.DB.prepare('SELECT * FROM orders').all();
    assert.deepEqual(after.results.map(({ phone, ...rest }) => rest), before.results);
    assert.equal(after.results[0].phone, null);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const call = (path, method = 'GET', body, token = appToken) => fetch(origin + path, {
      method, headers: { Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body)
    });
    assert.equal((await call('/health')).status, 200);
    assert.equal((await call('/alexa', 'POST', { request: { type: 'LaunchRequest' } })).status, 400);
    assert.equal((await call('/v1/orders', 'GET', undefined, 'errado')).status, 401);
    const order = { requestId: 'pedido-app', customer: 'Maria', service: 'Barra de calça', dueDate: '2030-10-15' };
    assert.equal((await call('/v1/orders', 'POST', { ...order, dueDate: '2030-02-30' })).status, 400);
    const creation = await call('/v1/orders', 'POST', order);
    assert.equal(creation.status, 201);
    const saved = await creation.json();
    const repeat = await call('/v1/orders', 'POST', order);
    assert.equal(repeat.status, 200);
    assert.equal((await repeat.json()).id, saved.id);
    assert.equal(saved.id, 8);

    // O telefone é opcional e fica só com dígitos e código do país.
    assert.equal(saved.phone, null);
    const patch = body => call(`/v1/orders/${saved.id}`, 'PATCH', body);
    for (const [typed, stored] of [
      ['(11) 91234-5678', '5511912345678'], ['+55 11 91234-5678', '5511912345678'], ['011 3123-4567', '551131234567'],
      ['55 99123-4567', '5555991234567'], ['+351 912 345 678', '351912345678'], ['', null], [null, null]
    ]) assert.equal((await (await patch({ phone: typed })).json()).phone, stored, typed);
    for (const invalid of ['91234-5678', 'abc', 11912345678, '+55 123']) assert.equal((await patch({ phone: invalid })).status, 400);
    await patch({ phone: '11 91234-5678' });
    assert.equal((await (await patch({ status: 'pronto' })).json()).phone, '5511912345678');
    assert.equal((await patch({ status: 'recebido', phone: '' })).status, 200);

    let modelAnswer = null;
    let modelCalls = 0;
    const interpret = createVoiceAgent({ async run() {
      modelCalls++;
      return { response: JSON.stringify(modelAnswer) };
    } });
    const handler = makeHandler({ API_URL: origin, ALEXA_TOKEN: alexaToken, ALEXA_SKILL_ID: 'test-skill', ALEXA_USER_ID: 'test-user' }, fetch, interpret);
    let session = {};
    let directives;
    let ended;
    let requestNumber = 0;
    const intent = async (name, fields = {}, userId = 'test-user') => {
      const result = await handler({
        context: { System: { application: { applicationId: 'test-skill' }, user: { userId } } },
        session: { attributes: session },
        request: { type: 'IntentRequest', requestId: `pedido-voz-${++requestNumber}`, timestamp: '2030-10-18T15:00:00Z', intent: {
          name, slots: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, { value }]))
        } }
      });
      session = result.sessionAttributes;
      directives = result.response.directives;
      ended = result.response.shouldEndSession;
      return result.response.outputSpeech.text;
    };

    assert.match(await intent('GetOrderIntent', { orderId: String(saved.id) }, 'outro-perfil'), /autorizado/);
    assert.match(await intent('GetOrderIntent', { orderId: String(saved.id) }), /Barra de calça para Maria/);
    assert.match(await intent('UpdateOrderDateIntent', { orderId: String(saved.id), date: '2030-10-16' }), /Alterar/);
    assert.equal((await (await call(`/v1/orders/${saved.id}`)).json()).dueDate, order.dueDate);
    assert.match(await intent('AMAZON.YesIntent'), /Atualizei/);
    assert.equal((await (await call(`/v1/orders/${saved.id}`)).json()).dueDate, '2030-10-16');
    assert.match(await intent('NewOrderIntent'), /serviço/);
    assert.equal(directives[0].slotToElicit, 'details');
    assert.equal(directives[0].updatedIntent.name, 'NewOrderIntent');
    assert.match(await intent('OrderDetailsIntent', { details: 'Ajuste de vestido para Joana' }), /Para quando/);
    assert.match(await intent('OrderDateIntent', { date: '2030-10-16' }), /Posso salvar/);
    assert.match(await intent('AMAZON.YesIntent'), /Salvei/);
    const next = await (await call('/v1/orders?dueDate=2030-10-16&pending=true')).json();
    assert.deepEqual(next.orders.map(item => item.customer), ['joana', 'Maria']);
    assert.equal((await call(`/v1/orders/${saved.id}`, 'PATCH', { status: 'entregue' })).status, 200);
    const pending = await (await call('/v1/orders?dueDate=2030-10-16&pending=true')).json();
    assert.deepEqual(pending.orders.map(item => item.customer), ['joana']);
    await intent('NewOrderIntent');
    assert.match(await intent('OrderDateIntent', { date: '2030-10-21' }), /serviço e o nome/);
    assert.match(await intent('AdjustmentDetailsIntent', { details: 'camisa para Cliente Teste para segunda feira que vem' }),
      /ajuste em camisa para cliente teste, com entrega em 21 de outubro de 2030. Posso salvar/);
    assert.equal(session.customer, 'cliente teste');
    assert.equal(session.dueDate, '2030-10-21');
    await intent('NewOrderIntent');
    assert.match(await intent('AdjustmentDetailsIntent', { details: 'camisa para a Cliente Teste para 2a feira que vem' }),
      /ajuste em camisa para cliente teste, com entrega em 21 de outubro de 2030. Posso salvar/);
    await intent('NewOrderIntent');
    assert.match(await intent('AdjustmentDetailsIntent', { details: 'camisa para Cliente Teste para 2a que vem' }),
      /ajuste em camisa para cliente teste, com entrega em 21 de outubro de 2030. Posso salvar/);
    await intent('NewOrderIntent');
    assert.match(await intent('NewOrderIntent', { details: 'barra de calça para Cliente Teste para 6a que vem' }),
      /ajuste em barra de calça para cliente teste, com entrega em 25 de outubro de 2030. Posso salvar/);
    await intent('NewOrderIntent');
    assert.match(await intent('HemDetailsIntent', { details: 'calça para Cliente Teste para 6a que vem' }),
      /ajuste em barra de calça para cliente teste, com entrega em 25 de outubro de 2030. Posso salvar/);
    await intent('NewOrderIntent');
    assert.match(await intent('AdjustmentDetailsIntent', { details: 'barra de calça para a Cliente Teste daqui duas semanas' }),
      /ajuste em barra de calça para cliente teste, com entrega em 1 de novembro de 2030. Posso salvar/);
    await intent('NewOrderIntent');
    assert.match(await intent('NewOrderIntent', { details: 'troca de zíper para Cliente Teste para daqui a 3 dias' }),
      /troca de zíper para cliente teste, com entrega em 21 de outubro de 2030. Posso salvar/);
    assert.deepEqual((await (await call('/v1/orders?dueDate=2030-10-21')).json()).orders, []);
    await intent('NewOrderIntent');
    assert.match(await intent('NewOrderIntent', { details: 'meus pedidos de hoje' }), /Não há entregas pendentes para hoje/);
    assert.equal(session.stage, 'more');

    await intent('NewOrderIntent');
    modelAnswer = { action: 'draft', customer: 'Cliente Teste', service: 'barra de calça', dueDate: '2030-11-01' };
    assert.match(await intent('NewOrderIntent', { details: 'A Cliente Teste trouxe uma calça; combinei de fazer a barra em duas semanas' }), /1 de novembro de 2030.*Posso salvar/);
    assert.deepEqual((await (await call('/v1/orders?dueDate=2030-11-01')).json()).orders, []);
    modelAnswer = { action: 'draft', dueDate: '2030-11-02' };
    assert.match(await intent('RefineOrderIntent', { details: 'ficou para o dia seguinte' }), /ajuste em barra de calça para cliente teste.*2 de novembro de 2030.*Posso salvar/);
    const beforeConfirm = modelCalls;
    assert.match(await intent('AMAZON.YesIntent'), /Salvei/);
    assert.equal(modelCalls, beforeConfirm);
    assert.equal((await (await call('/v1/orders?dueDate=2030-11-02')).json()).orders.length, 1);

    const say = details => intent('NewOrderIntent', { details });
    const open = async () => { session = {}; await intent('NewOrderIntent'); };
    const dueDateOf = async id => (await (await call(`/v1/orders/${id}`)).json()).dueDate;
    const add = async (customer, service, requestId) => (await (await call('/v1/orders', 'POST', { requestId, customer, service, dueDate: '2030-12-01' })).json()).id;
    const giovanna = await add('Giovanna Sá', 'Barra de calça', 'giovanna-1');

    // Pedido existente encontrado pelo nome, com confirmação antes de gravar.
    await open();
    modelAnswer = { action: 'change_due', customer: 'Giovana', service: 'barra', dueDate: '2030-10-25' };
    assert.match(await say('a barra da Giovana pode ficar pra sexta'), new RegExp(`Alterar o pedido ${giovanna},.*25 de outubro`));
    assert.equal(await dueDateOf(giovanna), '2030-12-01');
    assert.match(await say('não'), /Para qual dia/);
    assert.match(await say('é pra sábado'), /19 de outubro/);
    assert.match(await say('pode sim'), /Atualizei/);
    assert.equal(await dueDateOf(giovanna), '2030-10-19');

    // Duas encomendas da mesma cliente: pergunta o número e preserva a data.
    const second = await add('Giovanna Sá', 'Troca de zíper', 'giovanna-2');
    await open();
    modelAnswer = { action: 'change_due', customer: 'Giovana', dueDate: '2030-10-25' };
    assert.match(await say('a encomenda da Giovana pode ficar pra sexta'), /Encontrei 2 encomendas.*Qual é o número/);
    assert.match(await say(`o pedido ${second}`), new RegExp(`Alterar o pedido ${second},.*25 de outubro`));
    assert.match(await intent('AMAZON.NoIntent'), /Para qual dia/);
    assert.match(await say('cancelar'), /Tudo bem/);
    assert.equal(await dueDateOf(second), '2030-12-01');

    // Consulta por nome e nome inexistente.
    await open();
    modelAnswer = { action: 'get_order', customer: 'Giovana', service: 'zíper' };
    assert.match(await say('pra quando ficou o zíper da Giovana'), /Troca de zíper para Giovanna Sá/);
    await open();
    modelAnswer = { action: 'get_order', customer: 'Berenice' };
    assert.match(await say('como está a roupa da Berenice'), /Não encontrei/);

    // Correção durante a confirmação mantém o que já foi dito; data passada é recusada.
    await open();
    modelAnswer = { action: 'draft', customer: 'Lia', service: 'ajustar saia', dueDate: '2020-01-01' };
    assert.match(await say('a Lia trouxe uma saia'), /Para quando/);
    assert.match(await say('sexta que vem'), /ajuste em saia para lia.*25 de outubro.*Posso salvar/);
    modelAnswer = { action: 'draft', customer: 'Lívia' };
    assert.match(await say('não, o nome é Lívia'), /ajuste em saia para lívia.*25 de outubro.*Posso salvar/);
    modelAnswer = { action: 'unknown' };
    assert.match(await say('que horas são'), /Não entendi.*lívia.*Posso salvar/);
    assert.match(await intent('AMAZON.FallbackIntent'), /Não entendi.*lívia.*Posso salvar/);
    assert.deepEqual((await (await call(`/v1/orders?${new URLSearchParams({ customer: 'livia' })}`)).json()).orders, []);

    // Sem IA (cota esgotada ou falha), as perguntas ainda completam um pedido.
    modelAnswer = 'inválido';
    await open();
    assert.match(await say('barra de calça para sexta'), /nome da cliente/);
    assert.match(await say('é a Bruna'), /ajuste em barra de calça para bruna.*25 de outubro.*Posso salvar/);
    assert.match(await say('sim'), /Salvei/);

    // Cliente e serviço são separados pelo contexto e gravados no mesmo padrão, com ou sem a IA.
    const latest = async () => (await (await call('/v1/orders')).json()).orders[0];
    const fixed = { customer: 'giovanna', service: 'ajuste em barra de calça', dueDate: '2030-10-19' };
    const phrase = 'estou com 1 serviço para fazer barra de calça da Giovanna para amanhã';
    for (const answer of [
      'inválido',
      { action: 'draft', customer: 'Giovanna', service: 'Barra de calça', dueDate: '2030-10-19' }
    ]) {
      modelAnswer = answer;
      await open();
      assert.match(await say(phrase), /^ajuste em barra de calça para giovanna, com entrega em 19 de outubro/);
      await say('sim');
      const { customer, service, dueDate } = await latest();
      assert.deepEqual({ customer, service, dueDate }, fixed);
    }
    modelAnswer = { action: 'draft', customer: 'fazer barra de calça da giovanna', service: 'estou com 1 serviço', dueDate: '2030-10-19' };
    await open();
    assert.match(await say(phrase), /Diga o serviço e o nome da cliente/);
    modelAnswer = 'inválido';
    for (const [spoken, expected] of [
      ['tenho uma camisa para ajustar para Ana para amanhã', /para ana, com entrega/],
      ['ajuste de vestido para Joana para amanhã', /^ajuste em vestido para joana, com/],
      ['troca de zíper na jaqueta do Pedro para amanhã', /^troca de zíper na jaqueta para pedro, com/],
      ['barra da calça para amanhã', /nome da cliente/]
    ]) {
      await open();
      assert.match(await say(spoken), expected);
    }

    // Depois de salvar, a skill continua aberta e o segundo pedido não reaproveita o identificador do primeiro.
    const amanda = 'agendar entrega de serviço de barra de calça para depois de amanhã para Amanda';
    for (const answer of ['inválido', { action: 'draft', customer: 'Amanda', service: 'barra de calça', dueDate: '2030-10-20' }]) {
      await open();
      modelAnswer = 'inválido';
      await say('ajuste em camisa para Bia para amanhã');
      assert.match(await say('sim'), /Salvei o pedido \d+\. Mais alguma coisa\?/);
      assert.equal(ended, false);
      const first = await latest();
      assert.equal(first.customer, 'bia');
      modelAnswer = answer;
      assert.match(await say(amanda), /^ajuste em barra de calça para amanda, com entrega em 20 de outubro/);
      assert.match(await say('sim'), /Mais alguma coisa/);
      const added = await latest();
      assert.deepEqual([added.id, added.customer], [first.id + 1, 'amanda']);
      assert.match(await say('sim'), /Pode falar/);
      await intent('GetOrderIntent', { orderId: String(added.id) });
      assert.equal(ended, false);
      assert.match(await say(answer === 'inválido' ? 'não, só isso, obrigado' : 'não'), /Tudo bem/);
      assert.equal(ended, true);
    }
    // Uma data errada da IA para "depois de amanhã" é corrigida.
    session = {};
    modelAnswer = { action: 'draft', customer: 'Amanda', service: 'barra de calça', dueDate: '2030-10-21' };
    assert.match(await say(amanda), /com entrega em 20 de outubro/);
    modelAnswer = 'inválido';

    // Com a IA lenta ou sem cota, mudanças e consultas não podem virar pedido novo.
    const berenice = await add('Berenice', 'Barra de calça', 'berenice-1');
    const total = (await latest()).id;
    for (const [spoken, expected] of [
      ['a barra da Berenice pode ficar pra sexta', new RegExp(`Alterar o pedido ${berenice},.*25 de outubro`)],
      ['muda a entrega da Berenice para depois de amanhã', new RegExp(`Alterar o pedido ${berenice},.*20 de outubro`)],
      [`passa o pedido ${berenice} para amanhã`, new RegExp(`Alterar o pedido ${berenice},.*19 de outubro`)],
      ['muda a entrega para sexta', /número do pedido ou o nome da cliente/],
      ['pra quando ficou a barra da Berenice', new RegExp(`Pedido ${berenice}:`)],
      ['como está a calça da Berenice', new RegExp(`Pedido ${berenice}:`)],
      ['a calça da Berenice já está pronta', new RegExp(`pedido ${berenice},.*está como recebido. Posso marcar como pronto`)],
      ['terminei a barra da Berenice', new RegExp(`pedido ${berenice},.*marcar como pronto`)],
      ['a barra de calça da Berenice ficou pronta', new RegExp(`pedido ${berenice},.*marcar como pronto`)],
      [`o pedido ${berenice} está pronto`, new RegExp(`pedido ${berenice},.*marcar como pronto`)],
      [`marca o pedido ${berenice} como em andamento`, new RegExp(`pedido ${berenice},.*marcar como em andamento`)],
      ['comecei a calça da Berenice', new RegExp(`pedido ${berenice},.*marcar como em andamento`)],
      ['a Berenice já veio buscar a calça', new RegExp(`pedido ${berenice},.*marcar como entregue`)],
      ['a Berenice buscou', new RegExp(`pedido ${berenice},.*marcar como entregue`)],
      ['está pronto', /número do pedido ou o nome da cliente/],
      ['o que eu tenho pra entregar depois de amanhã', /Para 20 de outubro de 2030: pedido/],
      ['tenho uma camisa do Carlos pra apertar até sábado', /^ajuste em camisa para carlos, com entrega em 19 de outubro/],
      ['a Maria trouxe uma calça pra fazer a barra', /Para quando/],
      ['qual a previsão do tempo', /Não entendi/]
    ]) {
      session = {};
      assert.match(await say(spoken), expected, spoken);
    }
    assert.equal((await latest()).id, total);

    // Status por voz: só grava depois do sim, com ou sem a IA.
    const statusOf = async id => (await (await call(`/v1/orders/${id}`)).json()).status;
    for (const answer of ['inválido', { action: 'change_status', customer: 'Berenice', service: 'calça', status: 'pronto' }]) {
      await call(`/v1/orders/${berenice}`, 'PATCH', { status: 'recebido' });
      session = {};
      modelAnswer = answer;
      await say('a calça da Berenice está pronta');
      assert.equal(await statusOf(berenice), 'recebido');
      assert.match(await say('não'), /não mudei.*Mais alguma coisa/);
      await say('a calça da Berenice está pronta');
      assert.match(await say('sim'), /como pronto.*WhatsApp.*Mais alguma coisa/);
      assert.equal(await statusOf(berenice), 'pronto');
      assert.match(await say('a calça da Berenice está pronta'), /já está como pronto/);
    }
    modelAnswer = 'inválido';
    assert.match(await intent('UpdateOrderStatusIntent', { orderId: String(berenice), status: 'entregue' }), /marcar como entregue/);
    assert.match(await say('não, em andamento'), /marcar como em andamento/);
    assert.match(await intent('AMAZON.YesIntent'), /como em andamento/);
    assert.equal(await statusOf(berenice), 'em_andamento');
    assert.match(await intent('UpdateOrderStatusIntent', { orderId: String(berenice) }), /Qual é a situação/);
    assert.match(await say('pronta'), /marcar como pronto/);
    // Duas encomendas da mesma cliente: o status dito vale depois da escolha do número.
    session = {};
    assert.match(await say('a encomenda da Giovana está pronta'), /Encontrei/);
    assert.match(await say(`pedido ${second}`), new RegExp(`pedido ${second},.*marcar como pronto`));
    assert.match(await say('cancelar'), /Tudo bem/);
    assert.equal(await statusOf(second), 'recebido');

    const failing = createVoiceAgent({ async run() { throw new Error('cota esgotada'); } });
    assert.equal(await failing({ utterance: 'teste', localDate: '2030-10-18', context: {} }), null);
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await dispose();
  }
});
