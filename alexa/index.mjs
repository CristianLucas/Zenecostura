const help = 'Pode falar do seu jeito. Por exemplo: a Maria trouxe uma calça para fazer a barra, para quando está o vestido da Joana, o pedido 4 está pronto, ou entregas de hoje.';

function speak(text, session = {}, end = false) {
  return {
    version: '1.0', sessionAttributes: session,
    response: {
      outputSpeech: { type: 'PlainText', text },
      shouldEndSession: end,
      ...(end ? {} : { reprompt: { outputSpeech: { type: 'PlainText', text } } })
    }
  };
}

function spokenDate(value) {
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long', timeZone: 'UTC' })
    .format(new Date(`${value}T00:00:00Z`));
}

function today(timeZone, reference = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(reference).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

const detailsPrompt = 'Diga o serviço e o nome da cliente. Se souber o prazo, diga também a data. Por exemplo, ajuste em camisa para Maria para segunda-feira que vem.';
const datePrompt = 'Para quando? Diga, por exemplo, entrega amanhã.';
const weekdays = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];
const quantities = new Map([
  ['um', 1], ['uma', 1], ['dois', 2], ['duas', 2], ['tres', 3], ['quatro', 4], ['cinco', 5],
  ['seis', 6], ['sete', 7], ['oito', 8], ['nove', 9], ['dez', 10], ['onze', 11], ['doze', 12],
  ['treze', 13], ['quatorze', 14], ['catorze', 14], ['quinze', 15]
]);

function relativeDelivery(phrase, referenceDay) {
  const words = phrase.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[-\s]+/g, ' ').trim()
    .replace(/\b([2-6])(?:\.? *a(?: feira)?| feira)(?= |$)/, (_, number) => weekdays[Number(number) - 1]);
  const day = new Date(`${referenceDay}T00:00:00Z`);
  const weekday = /^(?:proxim[oa] )?(domingo|segunda|terca|quarta|quinta|sexta|sabado)(?: feira)?(?: que vem)?$/.exec(words);
  const duration = /^daqui (?:a )?(\d+|[a-z]+) (dia[s]?|semana[s]?)$/.exec(words);
  if (duration) {
    const quantity = quantities.get(duration[1]) ?? Number(duration[1]);
    if (!Number.isSafeInteger(quantity) || quantity < 1) return null;
    day.setUTCDate(day.getUTCDate() + quantity * (duration[2].startsWith('semana') ? 7 : 1));
    if (!Number.isFinite(day.getTime()) || day.getUTCFullYear() > 9999) return null;
    return day.toISOString().slice(0, 10);
  }
  const offset = weekday ? (weekdays.indexOf(weekday[1]) - day.getUTCDay() + 7) % 7 || 7
    : { hoje: 0, amanha: 1, 'depois de amanha': 2 }[words];
  if (!Number.isInteger(offset)) return null;
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}

function normalize(text) {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// O slot aberto deixa a pessoa responder com qualquer frase, inclusive nas confirmações.
function ask(state, text, question = text) {
  const result = speak(text, { ...state, question });
  result.response.directives = [{
    type: 'Dialog.ElicitSlot',
    slotToElicit: 'details',
    updatedIntent: {
      name: 'NewOrderIntent', confirmationStatus: 'NONE',
      slots: { details: { name: 'details', confirmationStatus: 'NONE' } }
    }
  }];
  return result;
}

// Mantém a skill aberta. O próximo pedido recebe outro requestId, porque este já foi usado.
function finish(text) {
  return ask({ stage: 'more' }, `${text} Mais alguma coisa?`, 'Mais alguma coisa?');
}

function continueDraft({ requestId, service, customer, dueDate }) {
  const draft = { stage: 'details', requestId, service, customer, dueDate };
  if (!service && !customer) return ask(draft, detailsPrompt);
  if (!service) return ask(draft, 'Qual é a peça ou o serviço?');
  if (!customer) return ask(draft, 'Qual é o nome da cliente?');
  if (!dueDate) return ask({ ...draft, stage: 'date' }, datePrompt);
  return ask({ ...draft, stage: 'confirmCreate' },
    `${service} para ${customer}, com entrega em ${spokenDate(dueDate)}. Posso salvar?`);
}

const statusNames = { recebido: 'recebido', em_andamento: 'em andamento', pronto: 'pronto', entregue: 'entregue' };
const statusPrompt = 'Qual é a situação: em andamento, pronto ou entregue?';
const statusPhrases = [
  ['entregue', /\b(?:(?:esta|ta|foi|fo[ir]am) )?(?:entregues?|entreguei|retirad[oa]|retirou|buscou|(?:veio|passou aqui e|passou para|passou pra) (?:buscar|retirar|pegar)|pegou|levou)\b/],
  ['pronto', /\b(?:(?:esta|estao|ta|ficou|ficaram|foi) )?(?:pront[oa]s?|terminad[oa]|finalizad[oa]|conclu[ií]d[oa])\b|\b(?:terminei|acabei|finalizei|conclui|aprontei)\b/],
  ['em_andamento', /\b(?:(?:esta|ta) )?em andamento\b|\b(?:comecei|iniciei)\b|\b(?:estou|to) fazendo\b/],
  ['recebido', /\b(?:(?:esta|ta) )?(?:como )?recebid[oa]\b/]
];

// Reconhece respostas que só trazem a situação, como "pronto" ou "não, já foi entregue".
function spokenStatus(details) {
  const phrase = normalize(details).replace(/^(?:(?:nao|e|ja|como|para|pra|marca|marque|marcar|coloca|muda) )+/, '');
  return statusPhrases.find(([, pattern]) => pattern.exec(phrase)?.[0] === phrase)?.[0] ?? '';
}

const yesWords = new Set(['sim', 'isso', 'mesmo', 'pode', 'salvar', 'salva', 'confirmo', 'confirmar', 'confirma', 'ok', 'certo', 'correto', 'claro', 'esta', 'ta']);
const noWords = new Set(['nao', 'ainda', 'negativo', 'obrigado', 'obrigada']);
const closingPhrase = /^(?:nao )?(?:(?:e |era )?so(?: isso)?|(?:mais )?nada(?: mais)?|por enquanto(?: nao| (?:e )?so(?: isso)?)?|obrigad[oa]|tchau|pode fechar|terminei)(?: mesmo)?(?: obrigad[oa])?$/;

function directAnswer(details, stage) {
  const confirming = Boolean(stage?.startsWith('confirm'));
  const more = stage === 'more';
  const phrase = normalize(details);
  const words = phrase.split(' ');
  if (/^(?:cancela|cancelar|para|parar|pare|sair|esquece|deixa (?:para|pra) la)$/.test(phrase)) return 'AMAZON.CancelIntent';
  if (words.includes('nao') && words.every(word => noWords.has(word))) return 'AMAZON.NoIntent';
  if (!confirming && closingPhrase.test(phrase)) return 'AMAZON.NoIntent';
  if ((confirming || more) && words.every(word => yesWords.has(word))) return 'AMAZON.YesIntent';
  return null;
}

function spokenDay(details, referenceDay) {
  return relativeDelivery(normalize(details).replace(/^nao (?=e |para |pra )/, '')
    .replace(/^(?:(?:e|entrega|entregar|muda|mudar|passa|passar|pode ser|fica|para|pra|no|na|ate|a|o) )*/, ''), referenceDay);
}

function spokenNumber(details) {
  const value = /^(?:e )?(?:[oa] )?(?:(?:pedido|encomenda|numero) )*(\d+|[a-z]+)$/.exec(normalize(details))?.[1];
  const number = quantities.get(value) ?? Number(value);
  return Number.isSafeInteger(number) && number > 0 ? String(number) : '';
}

function shortName(details) {
  const name = details.replace(/^(?:(?:é|e|o nome é|para|pra|da|do|de|a|o)\s+)+/iu, '').trim();
  return name && name.length <= 100 && name.split(/\s+/).length <= 4 ? name : '';
}

function validDay(value) {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value ?? '')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const workWords = new Set(('servico pedido encomenda trabalho peca roupa barra bainha ajuste ajustar aperto apertar alargar encurtar troca trocar '
  + 'conserto consertar costura costurar remendo remendar reforma reformar fazer pregar ziper botao elastico manga cos '
  + 'calca camisa camiseta blusa vestido saia short bermuda jaqueta casaco terno paleto cortina uniforme lencol').split(' '));

function hasWorkWord(text) {
  return normalize(text).split(' ').some(word => workWords.has(word) || workWords.has(word.replace(/s$/, '')));
}

const phraseWords = new Set(('pode ficar ficou fica quer trouxe deixou mandou esta estou ta tem tenho quando como que qual quais pronto pronta '
  + 'entregue retirou buscou buscar pegou levou terminei acabei finalizei comecei iniciei marca marcar '
  + 'muda mudar passa passar adia adiar altera alterar entrega entregar entregas prazo data').split(' '));

function hasPhraseWord(text) {
  return normalize(text).split(' ').some(word => phraseWords.has(word));
}

// Um nome de cliente tem poucas palavras, sem números nem termos de costura.
function customerName(text) {
  const name = (text ?? '').trim().replace(/^(?:(?:para|pra|da|do|de|a|o|seu|dona)\s+)+/iu, '').toLowerCase();
  return /^[\p{L}'’.-]+(?: [\p{L}'’.-]+){0,4}$/u.test(name) && !hasWorkWord(name) && !hasPhraseWord(name) ? name : '';
}

// Padrão gravado: só o trabalho e a peça, em minúsculas, como "ajuste em camisa" ou "ajuste em barra de calça".
function serviceName(text) {
  const service = (text ?? '').trim().toLowerCase()
    .replace(/^(?:eu )?(?:estou com|tô com|tenho|chegou|recebi|peguei|quero|queria|preciso(?: de)?|anota|registra|cadastra|coloca|marca|agendar?|agende)\s+/u, '')
    .replace(/^(?:(?:\d+|um|uma|o|a|mais um|mais uma|novo|nova)\s+)*(?:(?:serviço|pedido|encomenda|trabalho|entrega)s?(?:\s+(?:de|do|da|para|pra|é)(?=\s|$))?\s*)+/u, '')
    .replace(/^(?:(?:de|para|pra|fazer|um|uma|o|a)\s+)+/u, '')
    .replace(/^(.+?)\s+(?:para|pra)\s+(?:ajustar|apertar)$/u, 'ajuste em $1')
    .replace(/^(.+?)\s+(?:para|pra)\s+fazer\s+(?:(?:a|uma)\s+)?barra$/u, 'ajuste em barra de $1')
    .replace(/^ajust(?:e|ar)\s+(?:(?:de|do|da|no|na|em|o|a)\s+)?/u, 'ajuste em ')
    .replace(/^(?=(?:barra|bainha)\b)/u, 'ajuste em ').trim();
  return service.length > 2 && service.length <= 240 && service !== 'ajuste em' ? service : '';
}

function parseOrder(description, referenceDay) {
  const duration = /\s+(?:para\s+)?(daqui\s+.+)$/iu.exec(description);
  const parts = (duration ? description.slice(0, duration.index) : description).trim().split(/\s+(?:para|pra|até)\s+/iu);
  let dueDate = duration ? relativeDelivery(duration[1], referenceDay) : null;
  if (!duration && parts.length > 1) {
    const dayIndex = parts.findLastIndex((part, index) => index && relativeDelivery(part, referenceDay));
    if (dayIndex > 0) dueDate = relativeDelivery(parts.splice(dayIndex, 1)[0], referenceDay);
    else if (/^(?:o dia\b|dia\b|\d|a semana\b|semana\b)/iu.test(parts.at(-1))) parts.pop();
  }
  let customer = parts.length > 1 ? customerName(parts.at(-1)) : '';
  if (customer) parts.pop();
  for (let index = parts.length - 1; index >= 0 && !customer; index--) {
    // "barra de calça da Giovanna" e "a Maria trouxe uma calça": o nome está dentro da frase.
    const owner = /^(.+)\s+(?:da|do)\s+(.+)$/iu.exec(parts[index]);
    const visitor = /^(.+?)\s+(?:trouxe|deixou|mandou)\s+(.+)$/iu.exec(parts[index]);
    customer = customerName(owner?.[2]);
    if (customer) parts[index] = owner[1];
    else if (visitor && customerName(visitor[1])) {
      customer = customerName(visitor[1]);
      parts[index] = visitor[2];
    }
  }
  // Partes vazias, como "estou com 1 serviço", saem antes de montar o serviço.
  const service = serviceName(parts.map(part => serviceName(part) && part.trim()).filter(Boolean).join(' para '));
  if (hasPhraseWord(service)) return null;
  return service && hasWorkWord(service) || customer ? { service, customer, dueDate } : null;
}

function workOnly(text) {
  return normalize(text).split(' ').filter(word => workWords.has(word) && !['servico', 'pedido', 'encomenda', 'roupa', 'peca'].includes(word)).join(' ');
}

// Sem a IA, reconhece mudanças de prazo, de situação e consultas para que nunca virem um pedido novo.
function guessAction(details, referenceDay) {
  const phrase = normalize(details);
  const words = phrase.split(' ');
  let rest = phrase;
  let dueDate = '';
  for (let index = 1; index < words.length && !dueDate; index++) {
    dueDate = relativeDelivery(words.slice(index).join(' '), referenceDay) ?? '';
    if (dueDate) rest = words.slice(0, index).join(' ').replace(/ (?:para|pra|ate|no|na|em)$/, '');
  }
  const change = /\b(?:pode ficar|fica|mud(?:a|e|ar)|alter(?:a|e|ar)|pass(?:a|e|ar)|adi(?:a|e|ar)|remarc(?:a|ar))\b/;
  const question = /^(?:pra|para) quando\b|^quando\b|^como (?:esta|ta|ficou|vai)\b|\bja (?:esta|ta|ficou) pront[oa]\b/;
  // "Já está pronto" pode ser pergunta ou aviso, porque a Alexa não transcreve a interrogação. A confirmação responde aos dois.
  const situation = dueDate || /\b(?:trouxe|deixou|mandou)\b/.test(phrase) ? null : statusPhrases.find(([, pattern]) => pattern.test(phrase));
  if (situation && !/^(?:pra |para )?(?:quando|quais|qual|que|o que|como)\b|\b(?:nao|registr(?:a|e|ar)|cadastr(?:a|e|ar)|anot(?:a|e|ar))\b/.test(phrase)) {
    const [status, pattern] = situation;
    const filler = /\b(?:ja|como|marc(?:a|ar|ou|que)|coloc(?:a|ar|ou)|coloque|pode|mud(?:a|e|ar)|alter(?:a|e|ar)|o status|a situacao)\b/g;
    const tidy = text => text.replace(filler, ' ').replace(/ +/g, ' ').trim();
    const match = pattern.exec(phrase);
    const before = tidy(phrase.slice(0, match.index));
    const after = tidy(phrase.slice(match.index + match[0].length));
    const named = /^(.*?)\b(?:da|do|de) ((?:(?!(?:da|do|de)\b)[a-z]+ ?){1,4})$/.exec(before || after);
    // "a Giovanna buscou a calça": quem retira vem antes do verbo.
    const customer = customerName(named?.[2]) || (status === 'entregue' ? customerName(before.replace(/^(?:a|o) /, '')) : '');
    const item = named ? named[1] : after;
    return {
      action: 'change_status', status, customer, dueDate: '',
      orderId: /\b(?:pedido|numero|encomenda) (\d+)\b/.exec(phrase)?.[1] ?? '',
      service: customer ? workOnly(item) : ''
    };
  }
  const action = question.test(phrase) ? 'get_order' : change.test(phrase) ? 'change_due'
    : /^(?:o que|que|quais|qual|tem)\b.*\b(?:entregar|entregas?|pedidos?|encomendas?)\b/.test(phrase) ? 'list_due' : null;
  if (!action || /\b(?:registr|cadastr|anot)(?:a|e|ar)\b/.test(phrase)) return null;
  const owner = /^(.*?)\b(?:da|do|de) ((?:(?!(?:da|do|de)\b)[a-z]+ ?){1,4})$/.exec(rest.replace(question, '').replace(change, '').trim());
  const orderId = /\b(?:pedido|numero|encomenda) (\d+)\b/.exec(rest)?.[1] ?? '';
  const customer = customerName(owner?.[2]);
  const service = customer ? workOnly(owner[1]) : '';
  return { action, orderId, customer, service, dueDate };
}

async function callApi(env, fetchApi, method, path, body) {
  const response = await fetchApi(new URL(path, env.API_URL), {
    method,
    headers: { Authorization: `Bearer ${env.ALEXA_TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(4000)
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`API status ${response.status}`);
  return response.json();
}

const speechPrefixes = {
  NewOrderIntent: '', OrderDetailsIntent: '', AdjustmentDetailsIntent: 'ajuste em ',
  HemDetailsIntent: 'barra de ', RefineOrderIntent: 'na verdade, '
};
// Frases com verbo de comando ficam para a IA, porque o verbo entraria no nome do serviço.
const commandPhrase = /^(?:quero|queria|preciso|anota|anote|registra|registre|registrar|cadastra|cadastre|cadastrar|coloca|coloque|marca|marque|marcar|muda|mude|mudar|altera|altere|alterar|passa|passe|passar|adia|adie|adiar|como|qual|quais|quando)\b/;

export function makeHandler(env, fetchApi = fetch, interpret) {
  return async event => {
    const system = event.context?.System;
    if (!env.ALEXA_SKILL_ID || system?.application?.applicationId !== env.ALEXA_SKILL_ID) {
      return speak('Não foi possível verificar esta skill.', {}, true);
    }
    if (event.request?.type === 'SessionEndedRequest') return { version: '1.0', response: {} };
    if (!env.ALEXA_USER_ID || system?.user?.userId !== env.ALEXA_USER_ID) {
      return speak('Este perfil ainda não está autorizado a acessar o ateliê.', {}, true);
    }
    const request = event.request ?? {};
    const state = event.session?.attributes ?? {};
    const slot = key => request.intent?.slots?.[key]?.value ?? '';
    const timeZone = env.ATELIER_TIME_ZONE || 'America/Sao_Paulo';
    const referenceDay = today(timeZone, new Date(request.timestamp ?? Date.now()));
    const requestId = state.requestId ?? request.requestId;
    const start = { stage: 'details', requestId };
    const current = state.stage && state.stage !== 'more' ? state : start;
    const upcoming = value => validDay(value) && value >= referenceDay ? value : '';
    const notUnderstood = () => ask(current, `Não entendi. ${state.question ?? help}`, state.question ?? help);

    async function findOrder(action, query) {
      const pending = { stage: 'lookup', action, requestId, ...query };
      if (query.orderId) {
        const order = await callApi(env, fetchApi, 'GET', `/v1/orders/${query.orderId}`);
        return order ? { order } : { reply: ask({ ...pending, orderId: '' }, `Não encontrei o pedido ${query.orderId}. Qual é o número ou o nome da cliente?`) };
      }
      if (!query.customer) return { reply: ask(pending, 'Qual é o número do pedido ou o nome da cliente?') };
      const { orders } = await callApi(env, fetchApi, 'GET', `/v1/orders?${new URLSearchParams({ customer: query.customer })}`);
      const open = orders.filter(order => order.status !== 'entregue');
      let matches = open.length || action.startsWith('change') ? open : orders.slice(0, 1);
      if (query.status) {
        const unchanged = matches.filter(order => order.status !== query.status);
        if (unchanged.length) matches = unchanged;
      }
      if (matches.length > 1 && query.service) {
        const words = normalize(query.service).split(' ').filter(word => word.length > 2);
        const narrowed = matches.filter(order => words.every(word => normalize(order.service).split(' ').includes(word)));
        if (narrowed.length) matches = narrowed;
      }
      if (matches.length === 1) return { order: matches[0] };
      if (!matches.length) return { reply: ask({ ...pending, customer: '' }, `Não encontrei encomenda pendente de ${query.customer}. Diga o número do pedido ou outro nome.`) };
      const list = matches.slice(0, 4).map(order => `pedido ${order.id}, ${order.service}`).join('; ');
      return { reply: ask(pending, `Encontrei ${matches.length} encomendas de ${query.customer}: ${list}. Qual é o número do pedido?`) };
    }

    async function changeDue(query) {
      const { order, reply } = await findOrder('change_due', query);
      if (reply) return reply;
      const target = { action: 'change_due', requestId, orderId: String(order.id) };
      if (!query.dueDate) return ask({ ...target, stage: 'lookup' }, `Para qual dia fica a entrega do pedido ${order.id}, de ${order.customer}?`);
      return ask({ ...target, stage: 'confirmUpdate', dueDate: query.dueDate },
        `Alterar o pedido ${order.id}, ${order.service} de ${order.customer}, para ${spokenDate(query.dueDate)}?`);
    }

    async function changeStatus(query) {
      const { order, reply } = await findOrder('change_status', query);
      if (reply) return reply;
      const target = { action: 'change_status', requestId, orderId: String(order.id) };
      const label = `pedido ${order.id}, ${order.service} de ${order.customer},`;
      if (!query.status) return ask({ ...target, stage: 'lookup' }, `O ${label} está como ${statusNames[order.status]}. ${statusPrompt}`, statusPrompt);
      if (order.status === query.status) return finish(`O ${label} já está como ${statusNames[order.status]}.`);
      return ask({ ...target, stage: 'confirmUpdate', status: query.status },
        `O ${label} está como ${statusNames[order.status]}. Posso marcar como ${statusNames[query.status]}?`);
    }

    async function saveStatus() {
      const order = await callApi(env, fetchApi, 'PATCH', `/v1/orders/${state.orderId}`, { status: state.status });
      if (!order) return finish('O pedido não foi encontrado.');
      const notice = order.status === 'pronto' ? ` Para avisar ${order.customer}, toque em Avisar pelo WhatsApp no aplicativo.` : '';
      return finish(`Marquei o pedido ${order.id} como ${statusNames[order.status]}.${notice}`);
    }

    async function showOrder(query) {
      const { order, reply } = await findOrder('get_order', query);
      if (reply) return reply;
      return finish(`Pedido ${order.id}: ${order.service} para ${order.customer}. Entrega em ${spokenDate(order.dueDate)}. Status: ${statusNames[order.status]}.`);
    }

    async function listDue(dueDay) {
      const deliveryDay = dueDay === referenceDay ? 'hoje' : spokenDate(dueDay);
      const orders = [];
      let cursor = null;
      do {
        const query = new URLSearchParams({ dueDate: dueDay, pending: 'true' });
        if (cursor) query.set('before', cursor);
        const page = await callApi(env, fetchApi, 'GET', `/v1/orders?${query}`);
        orders.push(...page.orders.slice(0, 6 - orders.length));
        cursor = page.nextBefore;
      } while (cursor && orders.length < 6);
      if (!orders.length) return finish(`Não há entregas pendentes para ${deliveryDay}.`);
      const summary = orders.slice(0, 5).map(order => `pedido ${order.id}, ${order.service} para ${order.customer}`).join('; ');
      return finish(`Para ${deliveryDay}: ${summary}.${orders.length > 5 ? ' Você pode ver as demais no aplicativo.' : ''}`);
    }

    const byAction = { change_due: changeDue, change_status: changeStatus, get_order: showOrder };

    function answerDay(day) {
      if (state.stage === 'lookup' && state.action === 'list_due') return listDue(day);
      if (state.stage === 'lookup' || state.stage === 'confirmUpdate') {
        const { orderId, customer, service } = state;
        return changeDue({ orderId, customer, service, dueDate: day });
      }
      return continueDraft({ ...current, dueDate: day });
    }

    async function answerSpeech(name, details) {
      const description = speechPrefixes[name] + details.replace(/^(?:o pedido|a encomenda) (?:é|e)\s+/iu, '');
      if (/^(?:quais sao (?:os |as )?)?(?:meus )?(?:pedidos|encomendas|entregas) de hoje$/.test(normalize(details))) return listDue(referenceDay);
      const { action, service, customer, dueDate, orderId, question } = state;
      const day = spokenDay(details, referenceDay);
      const nothingYet = ['details', 'more', undefined].includes(state.stage) && !state.service && !state.customer;
      if (day && nothingYet && /^(?:muda|mudar|passa|passar)\b/.test(normalize(details))) return changeDue({ dueDate: day });
      if (day) return answerDay(day);
      const looking = state.stage === 'lookup';
      if (state.action === 'change_status' && (looking || state.stage === 'confirmUpdate')) {
        const status = spokenStatus(details);
        if (status && status === state.status && state.stage === 'confirmUpdate') return saveStatus();
        if (status) return changeStatus({ orderId: state.orderId, customer, service, status });
      }
      const number = looking && byAction[state.action] ? spokenNumber(details) : '';
      if (number) return byAction[state.action]({ orderId: number, dueDate, status: state.status });

      const drafting = ['details', 'date', 'confirmCreate'].includes(state.stage);
      const draft = drafting ? state : { requestId };
      // Só a frase do repertório fixo dispensa a IA; as demais dependem do contexto.
      const fixedPhrase = /^(?:ajuste em|barra de|troca de|conserto de|conserto em) /.test(normalize(description));
      const parsed = !looking && state.stage !== 'confirmUpdate' && name !== 'RefineOrderIntent' && !commandPhrase.test(normalize(details))
        ? parseOrder(description, referenceDay) : null;
      if (fixedPhrase && parsed?.service && parsed.customer && parsed.dueDate) return continueDraft({ ...draft, ...parsed });

      const understood = await interpret?.({
        utterance: description, localDate: referenceDay,
        context: { question, pendingAction: action, service, customer, dueDate, orderId, status: state.status }
      });
      // O modelo às vezes soma um dia a mais em "depois de amanhã", então a conta é feita aqui.
      if (understood?.dueDate && /\bdepois de amanha\b/.test(normalize(details))) understood.dueDate = relativeDelivery('depois de amanha', referenceDay);
      if (understood) {
        const newOrder = understood.action === 'draft' && understood.service && understood.customer;
        const pendingAction = looking || state.stage === 'confirmUpdate' ? state.action : null;
        const target = understood.action === 'draft' && pendingAction && !newOrder ? pendingAction : understood.action;
        if (target === 'list_due') {
          return validDay(understood.dueDate) ? listDue(understood.dueDate)
            : ask({ stage: 'lookup', action: 'list_due', requestId }, 'Para qual dia você quer consultar as entregas?');
        }
        if (byAction[target]) {
          const sameOrder = pendingAction && !understood.orderId && !understood.customer;
          return byAction[target]({
            orderId: understood.orderId || (sameOrder ? orderId : ''),
            customer: understood.customer || (sameOrder ? customer : ''),
            service: understood.service || (pendingAction ? service : ''),
            dueDate: upcoming(understood.dueDate) || (pendingAction ? dueDate : ''),
            status: understood.status || (pendingAction === target ? state.status : '')
          });
        }
        // Quando a pergunta foi o nome, a resposta curta vale mesmo se parecer termo de costura.
        const askedName = state.stage === 'details' && service && !customer;
        return continueDraft({
          requestId,
          service: serviceName(understood.service) || draft.service,
          customer: customerName(understood.customer) || (askedName && shortName(understood.customer).toLowerCase()) || draft.customer,
          dueDate: upcoming(understood.dueDate) || draft.dueDate
        });
      }
      const guess = guessAction(details, referenceDay);
      if (guess?.action === 'list_due') return guess.dueDate ? listDue(guess.dueDate) : notUnderstood();
      if (guess) {
        const identified = guess.orderId || guess.customer;
        if (!identified && guess.dueDate && state.stage && state.stage !== 'more') return answerDay(guess.dueDate);
        return byAction[guess.action](guess);
      }
      if (parsed) return continueDraft({ ...draft, service: parsed.service || draft.service, customer: parsed.customer || draft.customer, dueDate: parsed.dueDate || draft.dueDate });
      const literal = commandPhrase.test(normalize(details)) ? '' : shortName(details);
      if (literal && state.stage === 'details' && service && !customer) return continueDraft({ ...state, customer: literal.toLowerCase() });
      if (literal && looking && byAction[action] && !orderId && !customer) return byAction[action]({ customer: literal, dueDate, status: state.status });
      return notUnderstood();
    }

    try {
      let name = request.intent?.name;
      const details = slot('details').trim().replace(/[.!?]+$/u, '');
      if (request.type === 'LaunchRequest') return ask(start, 'Ateliê aberto. O que você precisa?');
      if (name === 'AMAZON.HelpIntent') return ask(current, help);
      if (name === 'NewOrderIntent' && !details) {
        return ask({ stage: 'details', requestId: request.requestId },
          'O que você precisa? Pode dizer o serviço e a cliente, consultar um pedido ou perguntar pelas entregas.');
      }
      if (name in speechPrefixes && details) {
        const direct = name === 'NewOrderIntent' ? directAnswer(details, state.stage) : null;
        if (!direct) return await answerSpeech(name, details);
        name = direct;
      }
      const orderId = /^[1-9]\d*$/.test(slot('orderId')) ? slot('orderId') : '';
      const date = slot('date');
      switch (name) {
        case 'OrderDateIntent':
          if (!validDay(date)) return ask(current, 'Informe um dia específico. Por exemplo, entrega amanhã.');
          return await answerDay(date);
        case 'UpdateOrderDateIntent':
          return await changeDue({ orderId, dueDate: validDay(date) ? date : '' });
        case 'UpdateOrderStatusIntent':
          return await changeStatus({ orderId, status: spokenStatus(slot('status')) });
        case 'GetOrderIntent':
          return await showOrder({ orderId });
        case 'TodayOrdersIntent':
          return await listDue(referenceDay);
        case 'AMAZON.YesIntent': {
          if (state.stage === 'confirmCreate') {
            const order = await callApi(env, fetchApi, 'POST', '/v1/orders', {
              requestId: state.requestId, customer: state.customer, service: state.service, dueDate: state.dueDate
            });
            return finish(`Salvei o pedido ${order.id}.`);
          }
          if (state.stage === 'confirmUpdate' && state.action === 'change_status') return await saveStatus();
          if (state.stage === 'confirmUpdate') {
            const order = await callApi(env, fetchApi, 'PATCH', `/v1/orders/${state.orderId}`, { dueDate: state.dueDate });
            return finish(order ? `Atualizei a entrega do pedido ${order.id}.` : 'O pedido não foi encontrado.');
          }
          if (state.stage === 'more') return ask(start, 'Pode falar.');
          return ask(current, state.question ?? help);
        }
        case 'AMAZON.NoIntent':
          if (state.stage === 'confirmCreate') return ask(state, 'O que você quer corrigir? Se preferir desistir, diga cancelar.');
          if (state.stage === 'confirmUpdate' && state.action === 'change_status') return finish('Certo, não mudei o pedido.');
          if (state.stage === 'confirmUpdate') {
            return ask({ stage: 'lookup', action: 'change_due', requestId, orderId: state.orderId },
              'Para qual dia fica a entrega? Se preferir desistir, diga cancelar.');
          }
          return speak('Tudo bem.', {}, true);
        case 'AMAZON.CancelIntent':
        case 'AMAZON.StopIntent':
          return speak('Tudo bem.', {}, true);
        default:
          return notUnderstood();
      }
    } catch (error) {
      console.error('Falha na operação de voz', error.name);
      return speak('Não consegui completar a operação agora. Tente novamente.', state);
    }
  };
}

export const handler = makeHandler(process.env);
