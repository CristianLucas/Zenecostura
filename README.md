# Zenecostura

App Android para cadastrar e acompanhar encomendas, com uma API em Cloudflare Workers e um banco Cloudflare D1. A skill da Alexa consulta e altera os mesmos pedidos.

Cada pedido tem número, cliente, serviço, previsão de entrega, status (recebido, em andamento, pronto ou entregue) e um telefone opcional. O app permite registrar encomendas, mudar a previsão e editar o status. A skill em português do Brasil permite registrar, consultar, mudar a previsão e listar as entregas pendentes de um dia, com frases livres.

## Avisar o cliente

Ao salvar um pedido como **Pronto** no app, o WhatsApp abre na conversa do cliente com a mensagem escrita, e a pessoa só toca em enviar. O botão **Avisar pelo WhatsApp** fica no pedido enquanto ele estiver pronto, inclusive quando o status foi mudado pela Alexa. Sem telefone cadastrado, o WhatsApp pede para escolher o contato. O telefone é salvo com DDD e código do país, e números sem código são tratados como brasileiros.

Pela Alexa, diga “o pedido 4 está pronto”, “terminei a barra da Giovana” ou “a Maria já veio buscar o vestido”. O status só muda depois de um “sim”. A Alexa não envia a mensagem.

## Testar no Windows

No PowerShell, inicie a API a partir da pasta do projeto. O Wrangler usa o banco local. Se `.dev.vars` não existir, copie `.dev.vars.example` e substitua os dois valores por códigos aleatórios diferentes com pelo menos 24 caracteres.

```powershell
Set-Location worker
npm.cmd ci
npm.cmd run db:local
npm.cmd run dev -- --port 8787
```

Em outro PowerShell, na raiz do projeto, abra o emulador configurado e instale o APK de teste.

```powershell
.\android\start-emulator.ps1
.\android\build.ps1 -Emulator
$adb = '.\.sdk\android\platform-tools\adb.exe'
& $adb -e wait-for-device
& $adb -e install -r .\build\emulador\Zenecostura-emulador.apk
& $adb -e shell am start -n br.com.zenecostura.app/.MainActivity
```

Em **Conexão**, informe `http://10.0.2.2:8787` e o valor de `APP_TOKEN` de `worker/.dev.vars`. O APK gerado sem `-Emulator` usa HTTPS e instala em Android 8 ou superior. Os dois APKs deste projeto usam a assinatura de desenvolvimento local.

`npm.cmd test`, na pasta `worker`, executa um teste integrado do Worker, do D1 e do adaptador de voz em um banco isolado, com respostas simuladas da IA. `npm.cmd run voice` faz conversas de exemplo com o modelo real, também em um banco descartável. Ele exige `wrangler login` e consome a cota diária da conta.

## Publicar na Cloudflare

Na pasta `worker`, execute `npx.cmd --no-install wrangler login` e conclua a autorização na conta que receberá o Worker. Em seguida, execute `./deploy.ps1` com PowerShell 7. O script procura o D1 `zenecostura`, cria o banco se necessário, aplica as migrações remotas e publica o Worker. Se o projeto já tiver um Worker com esse nome, o deploy vai atualizá-lo.

O Wrangler mostra o endereço do Worker ao terminar. Em **Conexão**, informe esse endereço, no formato `https://zenecostura.SUBDOMINIO.workers.dev`, e o `APP_TOKEN` salvo em `worker/.secrets.production.json`. Guarde esse arquivo em local privado. A rota pública `/health` verifica a conexão com o banco. As rotas de pedidos exigem um token.

## Configurar a skill da Alexa

Crie uma skill personalizada em português do Brasil e importe `alexa/pt-BR.json` no editor JSON do modelo de interação. Na seção **Endpoint**, selecione HTTPS, informe `https://zenecostura.SUBDOMINIO.workers.dev/alexa` como endpoint padrão e selecione a opção de certificado wildcard. Habilite a versão **Development** na aba **Test**. Quando `alexa/pt-BR.json` mudar, importe o arquivo e compile o modelo novamente.

| Configuração do Worker | Valor |
| --- | --- |
| `ALEXA_TOKEN` | Valor de `ALEXA_TOKEN` em `.secrets.production.json` |
| `ALEXA_SKILL_ID` | ID da skill no Alexa Developer Console |
| `ALEXA_USER_HASH` | SHA-256 de `context.System.user.userId` do perfil autorizado, em hexadecimal minúsculo |
| `ATELIER_TIME_ZONE` | Fuso IANA do ateliê, com padrão `America/Sao_Paulo` |

O Worker verifica o certificado, a assinatura, o horário e o ID da skill antes de permitir acesso aos pedidos do perfil autorizado. O comando `node worker/scripts/update-alexa-roots.mjs`, a partir da raiz, atualiza a lista de autoridades certificadoras públicas a partir de um Node.js atualizado.

No simulador, diga “abrir meu ateliê” e fale livremente depois da pergunta da Alexa. Alguns exemplos são “a Maria trouxe uma calça pra fazer a barra”, “a barra da Giovana pode ficar pra sexta” e “pra quando ficou o vestido da Joana”. Os comandos “novo pedido”, “consultar pedido 12”, “alterar entrega do pedido 12 para amanhã” e “entregas de hoje” continuam funcionando.

## Agente de voz

`worker/src/voice-agent.js` usa o Cloudflare Workers AI para transformar a fala em uma ação com cliente, serviço, data e número. O modelo só interpreta a frase. O código em `alexa/index.mjs` valida os dados, procura a encomenda e pergunta o que falta. Cadastros e mudanças de data ou de status só são gravados depois de um “sim”, que é reconhecido sem a IA. Depois de cada operação, a skill pergunta “Mais alguma coisa?” e continua aberta até um “não”.

Se a IA falhar, demorar mais de 5,5 segundos ou esgotar a cota gratuita diária, a skill continua com os comandos fixos e com perguntas diretas. As falas enviadas ao modelo podem conter nomes de clientes.
