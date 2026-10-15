<div align="center">

<img src="docs/imagens/capa.png" alt="Crash Game: uma rodada em 3,49x no navegador, com o cashout de um jogador em 3,22x, e a mesma tela no celular" width="100%">

# Crash Game

**Um cassino multiplayer em tempo real: a curva sobe, todos veem o mesmo multiplicador ao mesmo tempo<br>e cada jogador decide quando sacar antes do crash.**

![Bun 1.x](https://img.shields.io/badge/Bun-1.x-000000?logo=bun&logoColor=white)
![NestJS 11](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white)
![TypeScript estrito](https://img.shields.io/badge/TypeScript-estrito-3178C6?logo=typescript&logoColor=white)
![PostgreSQL 18](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)
![RabbitMQ 4](https://img.shields.io/badge/RabbitMQ-4-FF6600?logo=rabbitmq&logoColor=white)
![Redis 7](https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white)
![Keycloak 26](https://img.shields.io/badge/Keycloak-26-4D4D4D?logo=keycloak&logoColor=white)
![Kong 3](https://img.shields.io/badge/Kong-3-003459?logo=kong&logoColor=white)
![socket.io](https://img.shields.io/badge/socket.io-tempo%20real-010101?logo=socketdotio&logoColor=white)
![503 testes](https://img.shields.io/badge/testes-503%20passando-10B981)

[Em 1 minuto](#em-1-minuto) ·
[O jogo em imagens](#o-jogo-em-imagens) ·
[Como funciona](#como-funciona) ·
[Decisões de engenharia](#decisões-de-engenharia) ·
[Como rodar](#como-rodar) ·
[Primeiros passos no código](#primeiros-passos-no-código) ·
[Testes](#testes)

</div>

<br>

Desafio técnico da **Jungle Gaming**. A cada rodada, os jogadores apostam durante uma janela de 10 segundos; depois o multiplicador começa em **1.00x** e sobe sem parar até um ponto de crash sorteado pelo servidor. Quem saca antes leva **aposta × multiplicador**; quem fica até o crash perde a aposta. O ponto de crash é **provably fair**: o hash da seed é publicado antes da rodada, e depois do crash qualquer pessoa confere no navegador que o resultado não foi manipulado.

Por baixo, são três microserviços NestJS conversando por **RabbitMQ**, um gateway **Kong**, login pelo **Keycloak** e um frontend React que recebe o jogo por **WebSocket**. Tudo sobe com um comando.

| 100 ms | 3 | 0 | 503 | 1 | 2 |
| :---: | :---: | :---: | :---: | :---: | :---: |
| entre cada atualização do multiplicador, para todos os jogadores | microserviços NestJS, um gateway e um provedor de identidade | números de ponto flutuante tocando em dinheiro | testes automatizados passando | comando para subir tudo, sem passo manual | modos de carteira: local ou uma API de wallets externa |

<details>
<summary><b>English summary</b></summary>

<br>

**Crash Game** is a real-time multiplayer casino game built for the Jungle Gaming technical challenge. Players bet during a 10-second window, then a shared multiplier climbs from 1.00x until a server-drawn crash point; cash out before the crash to win stake × multiplier. Crash points are provably fair (HMAC-SHA256 over a seed whose hash is published before the round) and can be verified in the browser.

It is a Bun monorepo with three NestJS 11 services (`games`, `wallets`, `websockets`) talking over RabbitMQ, PostgreSQL 18 via Prisma, Redis for live round state, Kong as the single API gateway, Keycloak (OIDC + PKCE) for identity and a React 19 frontend fed by socket.io. Highlights: money as `BIGINT` cents and multipliers as scaled integers (no floats), the server as the only source of truth for multipliers, idempotent message consumers, strict DDD layering, and a wallet ledger that can run locally or delegate every money movement to an external Wallet API with idempotency keys. One command (`bun run dev`) brings the whole stack up. The rest of this README is in Portuguese.

</details>

## Em 1 minuto

Requer [Docker](https://docs.docker.com/get-docker/) com Docker Compose e [Bun](https://bun.sh).

```bash
bun install
bun run dev        # sobe infraestrutura, os três serviços e o frontend (espera tudo ficar saudável)
```

Abra **http://localhost:4002**, clique em **Entrar** e use `player` / `player123`. A carteira já começa com **R$ 500,00**.

```bash
bun run destroy    # remove containers, volumes e imagens: o próximo dev começa do zero
```

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/imagens/inicio.jpg" alt="Página inicial do Crash Game: Aposte. Multiplique. Retire antes do crash.">
</td>
<td width="50%" valign="top">
<img src="docs/imagens/login.png" alt="Tela de login do Keycloak no realm crash-game">
</td>
</tr>
<tr>
<td valign="top">

**A página inicial** explica o jogo e leva para o cadastro ou o login.

</td>
<td valign="top">

**O login é do Keycloak**, não do frontend: Authorization Code + PKCE. Dá para criar uma conta nova pelo link *Register*.

</td>
</tr>
</table>

## O jogo em imagens

### Uma rodada, do começo ao fim

O multiplicador sobe na tela de todos ao mesmo tempo. À direita, a aposta do jogador, as apostas da rodada (com o multiplicador de quem já sacou) e o card **provably fair** com o hash comprometido antes da rodada.

<img src="docs/imagens/jogo-cashout.png" alt="Rodada em 3,49x: o jogador sacou em 3,22x e ganhou R$ 55,61; outros cinco jogadores aparecem com seus multiplicadores de saque" width="100%">

<sub>Rodada em 3,49x. O jogador apostou R$ 25,00, sacou em **3,22x** e recebeu R$ 55,61 líquidos. Na lista, cada saque aparece em verde com o multiplicador.</sub>

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/imagens/jogo-apostas.png" alt="Janela de apostas aberta com contagem regressiva de 6,7 segundos e a aposta aceita">
</td>
<td width="50%" valign="top">
<img src="docs/imagens/jogo-crash.png" alt="Curva vermelha: a rodada crashou em 6,02x">
</td>
</tr>
<tr>
<td valign="top">

**1. Hora de apostar.** Uma janela de 10 segundos com contagem regressiva. A aposta vai por HTTP; a confirmação e a lista de apostas chegam para todos por WebSocket.

</td>
<td valign="top">

**2. Crash.** A curva fica vermelha no ponto sorteado (aqui, **6,02x**). Quem não sacou perde a aposta. O histórico abaixo guarda cada rodada: verde a partir de 2x, vermelho abaixo.

</td>
</tr>
</table>

### Carteira e ranking

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/imagens/carteira.png" alt="Carteira com saldo total, disponível e reservado, depósito, saque e histórico de operações">
</td>
<td width="50%" valign="top">
<img src="docs/imagens/ranking.png" alt="Best Players: ranking por lucro líquido com apostas, vitórias, derrotas e win rate">
</td>
</tr>
<tr>
<td valign="top">

**Carteira.** Saldo total, **disponível** e **reservado** (o valor de uma aposta em andamento fica reservado e não pode ser sacado). Depósito, saque e o histórico de cada movimento: reserva, ganho, perda.

</td>
<td valign="top">

**Best Players.** Ranking por lucro líquido, com apostas, vitórias, derrotas e win rate. Atualiza a cada rodada e tem busca por nome.

</td>
</tr>
</table>

### Provably fair: confira você mesmo

Antes da rodada, o servidor publica o **SHA-256 da seed**. Depois do crash, revela a seed. O verificador refaz as contas **no seu navegador** (WebCrypto) e mostra se os três passos batem: o hash, o crash point recalculado e a validação do backend.

<img src="docs/imagens/verificador.png" alt="Verificação provably fair de uma rodada: três indicadores OK, seed revelada, crash point 4,78x e o passo a passo para verificar manualmente" width="100%">

### No celular

<img src="docs/imagens/celular.png" alt="Três telas no celular: carteira, rodada em 2,12x e Best Players" width="100%">

## Como funciona

```mermaid
flowchart TB
  navegador(["Navegador · React 19"])

  subgraph borda [" "]
    direction LR
    keycloak["Keycloak<br/>login OIDC + PKCE"]
    kong["Kong :8000<br/>gateway único"]
  end

  subgraph servicos ["Microserviços NestJS"]
    direction LR
    games["games<br/>rodadas · apostas · cashout"]
    wallets["wallets<br/>saldo · reservas"]
    ws["websockets<br/>loop do jogo · socket.io"]
  end

  rabbit[["RabbitMQ · eventos de domínio"]]

  subgraph dados ["Dados"]
    direction LR
    pg[("PostgreSQL<br/>games · wallets")]
    redis[("Redis<br/>estado ao vivo")]
  end

  navegador -- "login" --> keycloak
  navegador -- "HTTP + JWT" --> kong
  navegador <-. "WebSocket" .-> ws
  kong --> games & wallets
  games & wallets & ws <--> rabbit
  servicos --> dados
```

| Serviço | O que faz | Onde |
|---|---|---|
| **games** | Cria a rodada (seed, hash, crash point), aceita apostas e cashouts, liquida perdas, histórico, ranking e verificação | [`services/games`](services/games) |
| **wallets** | Uma carteira por usuário: saldo, reservas, depósito, saque e liquidação de ganhos e perdas | [`services/wallets`](services/wallets) |
| **websockets** | O relógio do jogo: conduz as fases, calcula o multiplicador a cada 100 ms e transmite tudo por socket.io | [`services/websockets`](services/websockets) |
| **frontend** | Vite + React 19, TanStack Query (dados do servidor) e Zustand (estado ao vivo do jogo) | [`frontend`](frontend) |

O navegador só fala com o backend **pelo Kong** (`http://localhost:8000/games/*`, `/wallets/*`) e recebe o jogo pelo WebSocket. Cada serviço valida o JWT do Keycloak pela chave pública (JWKS), sem segredo compartilhado.

### O ciclo de uma rodada

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Preparando
  Preparando --> ApostasAbertas: games cria a rodada<br/>e publica o hash da seed
  ApostasAbertas --> ApostasFechadas: 10 s
  ApostasFechadas --> EmJogo: 0,5 s
  EmJogo --> EmJogo: tick a cada 100 ms
  EmJogo --> Crash: multiplicador atinge o crash point
  Crash --> Preparando: perdas liquidadas,<br/>seed revelada
```

O multiplicador é **`e^(0,00006 · t)`**, com `t` em milissegundos desde o início: 2x em 11,6 s, 5x em 26,8 s, 10x em 38,4 s. Ele é calculado no servidor; o frontend só desenha o que recebe.

<details>
<summary><b>Os eventos que o navegador recebe pelo WebSocket</b></summary>

<br>

Todos vão do servidor para o navegador. Apostar e sacar são chamadas HTTP.

| Evento | Payload | Quando |
|---|---|---|
| `round:preparing` | `{}` | Começo da preparação; nenhuma aposta aceita ainda |
| `round:start` | `{ roundId, seedHash }` | Rodada criada; o hash da seed é publicado |
| `round:betting_open` | `{ closesAtMs }` | Janela de apostas aberta até `closesAtMs` |
| `round:bet` | `{ roundId, playerId, username?, stakedAmount }` | Alguém apostou |
| `round:betting_closed` | `{}` | Janela de apostas encerrada |
| `round:game_start` | `{}` | O multiplicador começa a subir |
| `round:game_tick` | `{ multiplier }` | Multiplicador atual, a cada 100 ms |
| `round:cash_out` | `{ roundId, playerId, username?, multiplier }` | Alguém sacou |
| `round:crashed` | `{ crashPoint }` | Fim da rodada |

</details>

### O que acontece numa aposta e num cashout

1. **Aposta.** O `games` valida o valor (R$ 1,00 a R$ 1.000,00), confere no Redis se o jogador tem saldo disponível, se a janela está aberta e se ele ainda não apostou nesta rodada. Grava a aposta e publica `bet.placed`.
2. **Reserva.** O `wallets` consome `bet.placed` e **reserva** o valor na carteira: o saldo total não muda, mas o disponível cai. O `websockets` consome o mesmo evento e avisa todos os jogadores.
3. **Cashout.** O `games` calcula o multiplicador **pelo relógio do servidor** (o instante de início guardado no Redis), limitado ao crash point, e calcula o pagamento em inteiros, truncando a favor da casa. Publica `bet.cashed_out`; o `wallets` libera a reserva e credita o lucro.
4. **Crash.** O `websockets` publica `round.crashed`. O `games` encerra a rodada (as apostas não sacadas ficam como perdidas) e o `wallets` converte as reservas em perda.

Cada fila tem um consumidor por serviço, como mostra o painel do RabbitMQ:

<img src="docs/imagens/rabbitmq.png" alt="Painel do RabbitMQ com as nove filas: bet-placed, bet-cashed-out, round-crashed, round-prepare, round-game-start e round-started, cada uma por serviço" width="100%">

## Decisões de engenharia

**1. Dinheiro nunca é ponto flutuante.** Valores são `BIGINT` em centavos no banco e `bigint` no código, encapsulados no [`MoneyValueObject`](packages/domain/src/value-objects/money/money.value-object.ts), compartilhado entre os serviços. O multiplicador também é inteiro (× 10.000), e o pagamento é `floor(aposta × multiplicador / 10.000)`: nunca se credita um centavo a mais. Na API, valores trafegam como string (`"2500"`).

**2. O servidor é a única fonte da verdade.** O frontend nunca envia multiplicador. No cashout, o [`CashoutService`](services/games/src/application/services/cashout/cashout.service.ts) recalcula o multiplicador a partir do instante de início da rodada e o limita ao crash point. Um único processo conduz o relógio do jogo: o [orquestrador](services/websockets/src/application/orchestrator/game-orchestrator.service.ts) no `websockets`.

**3. Provably fair de verdade.** [`computeCrashPointScaled`](packages/provably-fair/src/index.ts): `HMAC-SHA256(serverSeed, roundId)`, os 13 primeiros caracteres hexadecimais viram um inteiro `i`; se `i % 20 == 0` o crash é instantâneo em 1.00x (a margem da casa, 5%); senão, `floor((100 · 2⁵² − i) / (2⁵² − i)) / 100`. A mesma fórmula roda no [verificador do navegador](frontend/src/lib/provably-fair-verifier.ts), com WebCrypto, independente do backend.

**4. Mensageria que tolera duplicatas.** O RabbitMQ entrega pelo menos uma vez, então a mesma mensagem pode chegar duas vezes. Cada consumidor deduplica pelo `messageId` antes de agir (ver [`BetPlacedDomainHandler`](services/wallets/src/infrastructure/handlers/bet-placed.domain-handler.ts)), e as operações são idempotentes por id da aposta: uma reserva repetida para o mesmo `betId` devolve a reserva existente.

**5. DDD em camadas, com padrões escritos.** Cada serviço segue `domain → application → infrastructure → presentation`, com base no [`ddd-tool-kit`](https://www.npmjs.com/package/ddd-tool-kit): aggregates (`Round`, `Wallet`), entidades (`Bet`, `Reserve`, `Operation`), value objects e services que retornam `Output` em vez de lançar exceção. O domínio não importa NestJS, Prisma nem rede. Cada tipo de arquivo tem um guia em [`docs/files-patterns/`](docs/files-patterns).

**6. Identidade sem segredo compartilhado.** O login é Authorization Code + PKCE no Keycloak. Cada serviço valida o JWT (RS256) pela chave pública do realm, em [`@crash/auth`](packages/auth/src), e usa o `sub` do token como identidade do jogador.

**7. Uma carteira, duas fontes da verdade possíveis.** Em `bun run dev`, o dinheiro fica no Postgres do `wallets`. Em `bun run start`, a fonte da verdade é uma **API de wallets externa**: o `wallets` guarda só qual carteira externa é de cada usuário, troca os serviços de aplicação pelos [equivalentes externos](services/wallets/src/application/services/create-wallet/external-create-wallet.service.ts) (mesmos controllers e handlers) e escuta a fila de eventos da API para manter os saldos em dia. Detalhes em [Como rodar](#modo-start-a-carteira-numa-api-externa).

**8. Nada compartilhado por cópia.** Regras usadas por mais de um serviço moram em [`packages/`](packages): dinheiro (`@crash/domain`), fórmula do jogo (`@crash/game`), provably fair (`@crash/provably-fair`), contratos de eventos (`@crash/events`), autenticação (`@crash/auth`) e acesso ao Redis (`@crash/real-time-db`).

## Como rodar

### Os três comandos

| Comando | O que faz |
|---|---|
| `bun run dev` | Sobe tudo usando só o código deste repositório: o `wallets` guarda o dinheiro no próprio Postgres |
| `bun run start` | Sobe tudo com a API de wallets externa como fonte da verdade do dinheiro (`WALLET_API_URL` e as filas SQS dela) |
| `bun run destroy` | Remove containers, volumes e imagens dos dois modos |

Os dois modos fazem o build, aplicam as migrations, importam o realm do Keycloak e só devolvem o terminal quando todos os serviços estão saudáveis. Cada modo é um projeto Compose separado (`crash-game` e `crash-game-remote`), com volumes próprios; como usam as mesmas portas, subir um derruba o outro. `bun run docker:up` também funciona: é o modo `dev` em primeiro plano, com os logs no terminal.

### Endereços e credenciais

| O quê | Onde | Acesso |
|---|---|---|
| **Frontend** | http://localhost:4002 | `player` / `player123` |
| API (Kong) | http://localhost:8000 · `/games/*` · `/wallets/*` | JWT do Keycloak |
| games · wallets · websockets | `:3001` · `:3002` · `:3003` (Swagger do wallets em `:3002/docs`) | — |
| Keycloak | http://localhost:8080 (realm `crash-game`) | `admin` / `admin` |
| RabbitMQ | http://localhost:15672 | `admin` / `admin` |
| PostgreSQL | `localhost:5432` (bancos `games` e `wallets`) | `admin` / `admin` |
| Redis | `localhost:6379` | — |

Convenção de portas: backends em `30xx`, frontends em `40xx`.

### Modo start: a carteira numa API externa

A **API externa** ([backend-challenge](https://github.com/ArturHamannRonconi/backend-challenge)) é a fonte da verdade do dinheiro: saldo, extrato e a decisão de "tem saldo ou não". O `wallets` continua atendendo o frontend (JWT) e o jogo (eventos do RabbitMQ), mas guarda só duas coisas: **qual carteira externa é de cada usuário** e **quais apostas esperam resultado** (o evento de crash não traz as apostas, e é assim que as perdedoras recebem o `LOSS`).

```mermaid
flowchart LR
  wallets["wallets<br/>JWT · eventos do jogo"]
  api["API de wallets externa<br/>WALLET_API_URL"]
  entrada[["wager-transactions.fifo"]]
  eventos[["wagering-events.fifo<br/>(outbox da API)"]]
  redis[("Redis<br/>saldo que o games lê")]

  wallets -- "HTTP: carteira, saldo, extrato,<br/>depósito, saque, BET" --> api
  wallets -- "SQS: WIN e LOSS" --> entrada --> api
  api --> eventos -- "long polling" --> wallets
  wallets -- "WalletBalanceChanged" --> redis
```

| Aqui | Na API externa | Por quê |
|---|---|---|
| Criar carteira, ver saldo e extrato | `POST /wallets` · `GET /wallets/:id` · `/ledger` | Leitura e escrita com resposta imediata |
| Depósito / saque | `POST /wallets/:id/deposits` · `/withdrawals` | A tela espera a resposta (inclusive o `422` de saldo insuficiente) |
| Aposta | `BET` por HTTP | A API decide na hora se o saldo cobre; o `BET` já debita, então não existe "reservado" neste modo |
| Cashout | `WIN` de aposta + lucro pela fila de entrada | Precisa de entrega garantida, não de resposta: a fila guarda a mensagem se a API estiver fora |
| Crash | `LOSS` de `0.00` pela fila de entrada | Fecha a aposta no extrato da API, sem mover dinheiro |
| Saldo que o `games` usa para aceitar apostas | Eventos `WalletBalanceChanged` da fila de saída | Qualquer mudança na API (até feita por outro canal) chega aqui |

Garantias: cada `BET`, `WIN` e `LOSS` tem `Idempotency-Key` e `messageId` derivados do id da aposta (`crash-game:win:<betId>`, …), então reentregas do RabbitMQ ou do SQS não movem dinheiro duas vezes. O consumidor deduplica pelo `eventId`, apaga a mensagem só depois de tratá-la e usa a versão da carteira para que um saldo antigo nunca sobrescreva um mais novo. O `wallets` é o único consumidor da fila de eventos (o Flow Explorer do outro projeto só deve ser ligado em testes).

A configuração fica no `.env` da raiz, criado a partir do [`.env.example`](.env.example): `WALLET_API_URL` (padrão `http://localhost:3000`) e as variáveis `WALLET_API_AWS_*` / `WALLET_API_*_QUEUE` do SQS (padrão: o LocalStack do outro projeto em `http://localhost:4566`). Em produção, basta trocar a URL e deixar o endpoint do SQS vazio para usar a AWS. `localhost` é traduzido para `host.docker.internal` dentro dos containers. O `start` confere a API e o SQS antes de subir qualquer coisa e para com uma mensagem clara se algum não responder: suba antes o outro projeto (`bun run start` no `backend-challenge`).

### Desenvolvimento com hot reload

Com a infraestrutura no ar (`bun run dev`), qualquer parte pode rodar fora do Docker em modo watch:

```bash
cd services/games   && bun run dev     # o mesmo para wallets e websockets
cd frontend         && bun run dev     # Vite em http://localhost:4003
```

## Primeiros passos no código

### Por onde começar a ler

1. [`ORIGINAL_README.md`](ORIGINAL_README.md): o enunciado do desafio.
2. [`CLAUDE.md`](CLAUDE.md): convenções do monorepo e as regras invioláveis (dinheiro, idempotência, camadas).
3. O `CLAUDE.md` de cada parte: [`games`](services/games/CLAUDE.md), [`wallets`](services/wallets/CLAUDE.md), [`frontend`](frontend/CLAUDE.md) e [`packages`](packages/CLAUDE.md).
4. [`docs/files-patterns/`](docs/files-patterns): como escrever cada tipo de arquivo (aggregate, entity, value object, repository, mapper, service, controller).

### Glossário

| Termo | Significado |
|---|---|
| **Rodada** (`Round`) | Um ciclo completo: preparação, apostas, voo e crash. É o aggregate do `games` |
| **Aposta** (`Bet`) | O valor que um jogador colocou numa rodada; termina sacada ou perdida |
| **Multiplicador** | Quanto a aposta vale agora. Começa em 1.00x; internamente é inteiro × 10.000 |
| **Crash point** | Onde a rodada termina, sorteado antes de ela começar. Internamente é inteiro × 100 (`602` = 6,02x) |
| **Cashout** | Sacar antes do crash: recebe aposta × multiplicador daquele instante |
| **Seed / seed hash** | O segredo que define o crash point e o SHA-256 dele, publicado antes da rodada |
| **Reserva** | Valor separado na carteira enquanto a aposta está em jogo: conta no saldo, mas não no disponível |
| **Disponível** | Saldo menos as reservas. Só ele pode ser apostado ou sacado |

### O mapa do repositório

```
services/
  games/         rodadas, apostas, cashout, histórico, ranking, verificação
  wallets/       carteira, reservas, depósito, saque, ledger local ou externo
  websockets/    relógio do jogo e gateway socket.io
    └─ cada serviço: src/domain · application · infrastructure · presentation
                     tests/unit · tests/integration · tests/e2e
packages/
  domain/        MoneyValueObject (bigint em centavos)
  game/          fórmula do multiplicador, tempos das fases e limites de aposta
  provably-fair/ seed, hash e crash point
  events/        nomes, payloads e o broker RabbitMQ
  auth/          validação de JWT pelo JWKS do Keycloak
  real-time-db/  acesso ao Redis
  utils/         Output de erro → exceção HTTP
frontend/        Vite + React 19: rotas em src/routes, funcionalidades em src/features
docker/          kong.yml, realm do Keycloak, script dos bancos
scripts/         stack.ts (dev · start · destroy) e setup-env.sh
docs/            padrões de arquivo, requisitos e as imagens deste README
```

### Para adicionar uma funcionalidade

1. **Domínio**: a regra nasce como método de um aggregate ou value object, sem NestJS nem Prisma. Teste unitário junto.
2. **Aplicação**: um service por caso de uso (`Service<Input, Output>`), que orquestra domínio e repositórios e devolve `Output`, nunca lança.
3. **Infraestrutura**: repositório Prisma, mapper e, se precisar, um handler de evento que deduplica pelo `messageId`.
4. **Apresentação**: um controller por rota, que traduz `Output` em resposta HTTP com `toNestException`.
5. **Compartilhou com outro serviço?** Vai para `packages/`, nunca copiado.

## Testes

```bash
bun run test:unit           # 374 unitários: domínio, services, mappers, pacotes compartilhados
bun run test:integration    # 104 de integração: controllers, handlers e repositórios (requer bun run dev)
cd services/wallets && bun run test:e2e   # 25 e2e: API real via Kong, token real do Keycloak, banco real
bun run test:browser        # Playwright no frontend
```

| Onde | Unit | Integração | E2E |
|---|:---:|:---:|:---:|
| `services/wallets` | 204 | 43 | 25 |
| `services/games` | 96 | 55 | — |
| `services/websockets` | 5 | 6 | — |
| `packages/*` | 69 | — | — |

O que está coberto: ciclo de vida da rodada, cálculo de cashout com truncamento, carteira (crédito, débito, saldo insuficiente, reservas), provably fair com vetores fixos, deduplicação de eventos e o modo de carteira externa (BET por HTTP, WIN e LOSS pela fila, consumo da fila de eventos, idempotency keys, falhas da API). O CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) roda os unitários de todos os pacotes e serviços a cada push.
