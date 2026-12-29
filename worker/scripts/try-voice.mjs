// Conversa com o modelo real do Workers AI usando um banco local descartável.
// Requer `wrangler login` e consome a cota diária de Neurons da conta.
import { readFile } from 'node:fs/promises';
import { getPlatformProxy } from 'wrangler';
import worker from '../src/index.js';
import { makeHandler } from '../../alexa/index.mjs';
import { createVoiceAgent } from '../src/voice-agent.js';

const token = 'token-local-apenas-para-esta-conversa';
const conversations = [
  ['troca de botão no casaco do Rui para amanhã', 'sim', 'agendar entrega de serviço de barra de calça para depois de amanhã para Amanda', 'sim', 'só isso'],
  ['estou com 1 serviço para fazer barra de calça da Giovanna para amanhã', 'cancelar'],
  ['tenho uma camisa do Carlos pra apertar até sábado', 'cancelar'],
  ['a Maria trouxe uma calça pra fazer a barra', 'pode ser sexta que vem', 'não, o nome é Mariana', 'sim'],
  ['quero registrar um vestido da Joana pra apertar, fica pronto amanhã', 'isso'],
  ['a barra da Giovana pode ficar pra sexta', 'sim'],
  ['muda a encomenda da Paula pra depois de amanhã', 'o pedido 3', 'pode'],
  ['pra quando ficou a barra da Giovanna'],
  ['o que eu tenho pra entregar amanhã'],
  ['como está o vestido da Paula'],
  ['o vestido da Paula já está pronto', 'sim', 'a Paula já veio buscar o vestido', 'pode', 'só isso'],
  ['terminei a barra da Giovanna', 'não', 'comecei o zíper da Paula', 'sim', 'só isso'],
  ['o pedido 1 está pronto', 'sim', 'só isso'],
  ['troca de zíper na jaqueta do seu Antônio', 'daqui duas semanas', 'cancelar'],
  ['qual a previsão do tempo']
];

const { env, dispose } = await getPlatformProxy({ persist: false });
let failures = 0;
try {
  for (const file of ['0001_orders.sql', '0002_ready_status_and_phone.sql']) {
    const migration = await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8');
    await env.DB.batch(migration.split(';').map(sql => sql.trim()).filter(Boolean).map(sql => env.DB.prepare(sql)));
  }
  const insert = env.DB.prepare('INSERT INTO orders (request_id, customer, service, due_date) VALUES (?, ?, ?, ?)');
  await env.DB.batch([
    insert.bind('a', 'Giovanna', 'Barra de calça', '2030-12-01'),
    insert.bind('b', 'Paula', 'Ajuste de vestido', '2030-12-02'),
    insert.bind('c', 'Paula', 'Troca de zíper', '2030-12-03')
  ]);
  const interpret = createVoiceAgent({ async run(model, input) {
    const started = Date.now();
    try {
      const result = await env.AI.run(model, input);
      const answer = result?.response ?? result?.choices?.[0]?.message?.content;
      console.log(`   IA ${Date.now() - started} ms, tokens ${result?.usage?.prompt_tokens}+${result?.usage?.completion_tokens}: ${typeof answer === 'string' ? answer.replace(/\s+/g, ' ') : JSON.stringify(answer)}`);
      return result;
    } catch (error) {
      failures++;
      console.log(`   IA falhou em ${Date.now() - started} ms: ${error.message}`);
      throw error;
    }
  } });
  const handler = makeHandler(
    { API_URL: 'http://localhost', ALEXA_TOKEN: token, ALEXA_SKILL_ID: 'local', ALEXA_USER_ID: 'local' },
    (input, options) => worker.fetch(new Request(input, { ...options, redirect: 'manual' }), { DB: env.DB, ALEXA_TOKEN: token }),
    interpret
  );
  let count = 0;
  for (const phrases of conversations) {
    let attributes = {};
    const send = async request => {
      const result = await handler({
        context: { System: { application: { applicationId: 'local' }, user: { userId: 'local' } } },
        session: { attributes },
        request: { requestId: `conversa-${++count}`, timestamp: new Date().toISOString(), ...request }
      });
      attributes = result.sessionAttributes;
      console.log(`Alexa: ${result.response.outputSpeech.text}`);
      return result.response.shouldEndSession;
    };
    console.log('\n---');
    await send({ type: 'LaunchRequest' });
    for (const phrase of phrases) {
      console.log(`Pessoa: ${phrase}`);
      if (await send({ type: 'IntentRequest', intent: { name: 'NewOrderIntent', slots: { details: { value: phrase } } } })) break;
    }
  }
} finally {
  await dispose();
}
if (failures) process.exitCode = 1;
