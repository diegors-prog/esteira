# Contrato entre o núcleo e o repositório

O que o seu repositório (o alvo) e o núcleo `diegors-prog/esteira` combinam. Os arquivos de [modelos/](modelos/)
seguem este contrato. A cada execução, o núcleo confere o que consegue enxergar e, quando algo não bate, para e
escreve o motivo no resumo da execução (aba **Summary**).

Contrato do chamador: **1**.

## Versões

- Tags `vX.Y.Z`. Uma tag nunca é movida nem apagada.
- **Patch** (`v0.1.0` → `v0.1.1`): correção que não muda chamador, config nem segredos. O Dependabot propõe a troca, e
  a "Ação necessária" é "nenhuma".
- **Minor** (`v0.1.x` → `v0.2.0`), enquanto a versão for 0.x: pode mudar o contrato do chamador, o config ou os
  segredos. As notas da versão dizem o que fazer. Depois da 1.0, a mesma regra vale para a major.
- O número do contrato do chamador só muda numa minor.

## Chamadores

Cinco arquivos em `.github/workflows/`, com estes nomes exatos: `esteira-triagem.yml`, `esteira-implementar.yml`,
`esteira-ajustar.yml`, `esteira-corrigir-ci.yml` e `esteira-guarda.yml`. O núcleo só roda pelo chamador de nome fixo,
a partir da branch principal, e o desbloquear dispara o `esteira-implementar.yml` pelo nome.

Todo chamador:

- tem `permissions: {}` no topo e um job só, `esteira`;
- começa o `if:` por `vars.ESTEIRA_DESLIGADA != 'true'` (o freio);
- usa o workflow do núcleo de mesmo nome, fixado no commit de uma tag, com o mesmo commit e a mesma versão nos cinco:
  `uses: diegors-prog/esteira/.github/workflows/esteira-<fluxo>.yml@<commit de 40 caracteres> # vX.Y.Z`;
- passa `with: { chamador: '1' }`;
- passa os segredos por nome, nunca `secrets: inherit`.

O texto exato de cada um está em [modelos/chamadores/](modelos/chamadores/). Por repositório mudam só `{{SHA}}`,
`{{VERSAO}}`, `{{CI}}` (no corrigir-ci) e `{{BASE}}` (na guarda).

| Chamador | Disparo | Filtro do `if:`, depois do freio | Fila | Permissões (teto) |
|---|---|---|---|---|
| triagem | `issues: labeled`, `issue_comment: created`, `workflow_dispatch` (`issue`) | o dispatch; o label `esteira:ideia`, posto por quem não é bot, numa issue de autor confiável ou pelo dono do repositório; ou um comentário confiável numa issue (não PR) com `esteira:perguntas`, `esteira:proposta` ou `esteira:pausada` | `esteira-conversa` | contents R, issues W |
| implementar | `issue_comment: created`, `issues: closed`, `workflow_dispatch` (`issue`) | o fechamento de issue e o dispatch passam; um comentário, só se confiável, numa issue (não PR) com `esteira:proposta` ou `esteira:pausada` | `esteira-obra` | contents R, issues W, pull-requests W, actions W |
| ajustar | `issue_comment: created` | um comentário confiável com `@claude`, num PR ou numa issue com `esteira:pr-aberto` | `esteira-obra` | contents R, issues W, pull-requests W |
| corrigir-ci | `workflow_run` da CI (`{{CI}}`), `completed` | a CI falhou num push do próprio repositório, numa branch `esteira/` | `esteira-obra` | contents R, issues W, pull-requests W, actions R |
| guarda | `push` na branch principal (`{{BASE}}`) | nenhum | nenhuma | contents R, issues W, pull-requests R |

- **Confiável:** autor que não é bot, com associação `OWNER`, `MEMBER` ou `COLLABORATOR`, num comentário sem o marcador
  da esteira (`<!-- esteira:bot`). O filtro só descarta o que o núcleo com certeza ignoraria. Quem decide é o portão do
  núcleo, que exige a pessoa do config.
- **Fila:** `concurrency: { group: <fila>, cancel-in-progress: false, queue: max }`. Cada fila roda uma execução por
  vez, e a que está rodando nunca é cancelada. Até 100 esperam; passando disso, as novas são canceladas. Elas saem na
  ordem em que entraram na fila, mas o GitHub não garante essa ordem.
- **Segredos passados:** os quatro com Claude passam `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`,
  `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `ESTEIRA_WEBHOOK_URL` e `ESTEIRA_APP_PRIVATE_KEY`. A guarda passa só os três
  do aviso.

### esteira-pin

O `.github/workflows/esteira-pin.yml` é o [modelos/esteira-pin.yml](modelos/esteira-pin.yml), sem mudança sua. O
Dependabot pode trocar a versão das actions dentro dele (o grupo `actions` do `dependabot.yml`). Ele roda no push, sem
segredo, e falha quando:

- falta um dos cinco chamadores, ou um deles usa o núcleo em mais de uma linha;
- a linha `uses:` não está no formato exato acima;
- os cinco não apontam para o mesmo commit e a mesma versão;
- outro workflow do repositório usa o núcleo;
- a versão não existe no núcleo, ou o commit não é o da tag.

O `esteira-pin` entra em `ci.checks` e nos checks obrigatórios do ruleset. Ele existe porque um commit que só existe
num fork também é aceito pelo nome do repositório original no `uses:`. Conferir que o commit é o de uma tag oficial
barra esse commit antes do merge.

## Segredos e variável

| Nome | Tipo | Para quê |
|---|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | segredo, obrigatório nos fluxos com Claude | a sua assinatura do Claude, gerada com `claude setup-token`. Sem quebra de linha nem espaço |
| `ESTEIRA_APP_PRIVATE_KEY` | segredo, obrigatório nas obras | a chave privada (`.pem`) da sua App de envio, inteira |
| `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID` | segredos, com `aviso.canal` igual a `telegram` | o aviso no Telegram |
| `ESTEIRA_WEBHOOK_URL` | segredo, com `aviso.canal` igual a `webhook` | o endereço https do webhook, secreto e difícil de adivinhar |
| `ANTHROPIC_API_KEY` | segredo, reservado | a credencial `api`, que chega na v0.2. Hoje não é usado |
| `ESTEIRA_DESLIGADA` | variável | com `true`, a esteira inteira para (o freio) |

## Config

O `.esteira/config.json` é lido da branch principal. Exemplo: [modelos/config.json](modelos/config.json). Uma chave
desconhecida é erro em qualquer nível, e todos os erros saem juntos no resumo da execução.

| Campo | Regra | Padrão |
|---|---|---|
| `versao` | `2` | obrigatório |
| `pessoas` | `{ "<login>": { "pode": [...] } }`, com `pedir`, `responder` e/ou `aprovar`. Com a credencial `assinatura`, só o titular | obrigatório |
| `auth.credencial` | `"assinatura"`. `"api"` chega na v0.2; `"oidc"` fica para a versão de time | obrigatório |
| `auth.titular` | a pessoa de `pessoas` | obrigatório |
| `app.id` | o App ID da sua App de envio: um número, sem aspas | obrigatório |
| `app.slug` | o nome da App no endereço público dela: minúsculas, números e hífen, até 34 caracteres. Nunca `github-actions`, `dependabot` ou `claude` | obrigatório |
| `branches.base` | a branch padrão do repositório. Nunca uma branch `esteira/` | obrigatório |
| `stack.node` | a versão maior do Node, de `"22"` a `"30"`, entre aspas | `"22"` |
| `verificacao.comandos` | de 1 a 10 comandos que o Claude pode rodar nas obras (regras abaixo) | obrigatório |
| `verificacao.teste` | o comando, dentre os `comandos`, que roda os testes | obrigatório |
| `caminhos.editaveis` | de 1 a 30 padrões do que o Claude pode mudar. Nenhum pode cair num protegido nem liberar o repositório inteiro | obrigatório |
| `caminhos.protegidos` | até 30 padrões, somados aos protegidos fixos | `[]` |
| `ci.workflow` | o `name:` da CI que roda no push das branches da esteira (sem `name:`, o caminho do arquivo, como `.github/workflows/ci.yml`) | obrigatório |
| `ci.checks` | de 1 a 10 nomes de check, com `esteira-pin`. Todos precisam estar nos checks obrigatórios do ruleset | obrigatório |
| `modelos.triagem` e `modelos.obra` | `haiku`, `sonnet`, `opus` ou um nome que começa com `claude-` | `sonnet` e `opus` |
| `rodadas_perguntas` | de 1 a 5: quantas rodadas de perguntas antes da proposta | `2` |
| `implementar_tamanhos` | `["P"]`, `["M"]` ou `["P", "M"]`: o que a esteira implementa sozinha. `G` nunca | obrigatório |
| `especialistas` | lista, que pode ser vazia, com `ux`, `front-web`, `back-end`, `seguranca` e `arquiteto` | os cinco |
| `comandos.aprovar` | de 1 a 10 frases de até 40 caracteres, sem `@claude`. O comentário precisa começar por uma delas ("Aprovado!" serve; "ok, aprovado" não) | `aprovado`, `aprovada`, `aprovo` e `pode implementar` |
| `comandos.tentar_de_novo` | de 1 a 10 frases de até 40 caracteres, sem `@claude`. O comentário precisa começar por uma delas | `tentar de novo` e `tenta de novo` |
| `aviso.canal` | `telegram`, `webhook` ou `nenhum` | `nenhum` |
| `aviso.origens` | até 10 chaves (`a-z`, `0-9` e hífen, até 30 caracteres), cada uma com um rótulo de até 40 caracteres numa linha só | `{}` |

**Padrões de caminho** (editáveis e protegidos): relativos à raiz, sem `..` nem `./`, com `**` só como pasta inteira
(`lib/**`). Terminado em `/`, vale a pasta inteira. Os protegidos valem sem diferenciar maiúsculas; os editáveis,
diferenciando. Um protegido sempre vence um editável.

**Comandos de verificação:**

- até 100 caracteres, começando com letra ou número, só com letras, números, espaço e `. _ / * : = @ + -`;
- não começam por `git`, `gh`, `curl`, `wget`, `sudo`, `sh`, `bash`, `env`, `npx`, `bunx`, `pnpx`, `corepack`,
  `command`, `exec`, `eval`, `builtin`, `xargs`, `timeout`, `time`, `nice`, `nohup`, `stdbuf`, `setsid`, `doas`, `su`
  nem `busybox`, nem depois de uma pasta (`ferramentas/git`);
- com `npm`, `pnpm`, `yarn` ou `bun`, nenhuma palavra pode ser um subcomando que baixa ou roda outro programa: `exec`,
  `x`, `explore`, `init` e `create` no npm (e as abreviações que o npm aceita, como `exe`); `dlx`, `exec` e `create`
  no pnpm e no yarn; `x`, `exec` e `create` no bun. Para rodar outra coisa, ponha num script do `package.json` e use
  `npm run <script>`;
- com esses gerenciadores, o `*` só vale depois de um `--` que vem logo depois do script: `npm test -- *`;
- uma variável na frente (`CI=1 npm test`) não pode ter `*` no valor.

**Mensagens que mudaram de lugar:** `versao` igual a 1 não é aceita (veja o exemplo da v2). `max_rodadas_perguntas`
virou `rodadas_perguntas`, `branch_base` virou `branches.base`, e `branches.prefixos` saiu. `limites`, `stack.python` e
`stack.go` estão reservados para a v0.2.

## Fixos do núcleo

| O quê | Valor |
|---|---|
| Gatilho do ajuste | `@claude` em qualquer caixa, como palavra, numa linha que não é citação (`>`) |
| Branch de uma obra | `esteira/<número da issue>-<assunto>`, com `-t2`, `-t3`... numa nova tentativa |
| Turnos do Claude | triagem 40, implementar 80, ajustar 60, corrigir-ci 50 |
| Minutos do passo do Claude | triagem 20, implementar 45, ajustar 35, corrigir-ci 30 |
| Correções de CI por PR | 3 (os commits com o trailer `Esteira-Correcao: ci`) |
| Modo de permissão do Claude | `dontAsk`: o que não está na lista é negado |

**Protegidos fixos**, que nenhuma obra toca:

- na raiz: `.github/`, `.esteira/`, `.husky/`, `.gitignore`, `.gitattributes`, `.gitmodules`, `.mcp.json`,
  `.claude.json`, `.ripgreprc`, `CODEOWNERS` e `docs/CODEOWNERS`;
- em qualquer pasta: `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md` e `.claude/`.

**Arquivos que o repositório não pode ter**, conferidos na branch principal e no commit de cada obra: a lista está em
[INSTALAR.md](INSTALAR.md#nunca-ponha-no-repositório).

## O que o repositório precisa ter

- **Ruleset ativo na branch principal**, com: PR obrigatório; pelo menos 1 aprovação; revisão de Code Owners;
  aprovação velha descartada a cada push; sem force push (`non_fast_forward`); e cada nome de `ci.checks` nos checks
  obrigatórios. O núcleo confere antes de cada obra: se faltar algo, a obra não começa, e o motivo lista o que falta.
  Modelo: [modelos/ruleset-main.json](modelos/ruleset-main.json).
- **CI no push** das branches `esteira/**`, com o nome de `ci.workflow` (o `name:` do workflow ou, sem ele, o caminho
  do arquivo) e os checks de `ci.checks`. Como o ruleset exige os checks em todo PR para a branch principal (o do
  Dependabot também), a CI roda também nos outros PRs: em todo push ou em `pull_request`.
- **Uma GitHub App sua**, só com Contents (Read & write), instalada só neste repositório. O App ID e o slug vão no
  config (`app`), e a chave privada no segredo `ESTEIRA_APP_PRIVATE_KEY`.
- **Allow GitHub Actions to create and approve pull requests** ligado: o PR da esteira é aberto com o token do
  workflow, e o autor dele é o `github-actions[bot]`.
- **`.github/CODEOWNERS`** com `* @<titular>` no topo e o bloco da esteira no fim
  ([modelos/CODEOWNERS.bloco](modelos/CODEOWNERS.bloco)).

## Labels

A esteira cria os que faltam no push na branch principal (a guarda), antes de aplicar a triagem e antes de cada obra.

| Label | Significado |
|---|---|
| `esteira:ideia` | ideia nova, esperando o PO |
| `esteira:perguntas` | o PO perguntou; esperando quem pediu |
| `esteira:proposta` | proposta pronta; esperando aprovação |
| `esteira:bloqueada` | aprovada, mas depende de uma issue ainda aberta |
| `esteira:implementando` | a obra está rodando |
| `esteira:pr-aberto` | PR aberto; revisão e merge são de uma pessoa |
| `esteira:pausada` | parou; responda "tentar de novo" |
| `esteira:recusada` | o PO recusou |
| `esteira:alerta` | alerta da guarda (um commit chegou na base sem PR) |
| `tamanho:P`, `tamanho:M`, `tamanho:G` | o tamanho da proposta |
| `tipo:feature`, `tipo:fix` | o tipo da proposta |

**Quando a issue fecha** (merge com `Closes #N` ou à mão, por qualquer pessoa), sai o label de estado: todos os
`esteira:` da tabela, menos `esteira:recusada` e `esteira:alerta`. Ficam esses dois, `tamanho:*` e `tipo:*`.

- A limpeza espera a fila `esteira-obra`: se uma obra está rodando, o label sai quando ela terminar.
- Com o freio ligado, nada sai, nem depois que o freio desliga: tire o label à mão.
- Uma issue fechada por uma automação que usa o token do workflow (como a `actions/stale`) não dispara nada, e o
  label fica.
- Reabrir não devolve o label. Ponha de volta à mão o que saiu (a linha do tempo da issue mostra qual), ou ponha
  `esteira:ideia` para triar de novo (antes, feche o PR antigo, se ele ainda estiver aberto).

## Marcadores e textos

- **Comentários da esteira:** o autor é o `github-actions[bot]`, e a primeira linha é
  `<!-- esteira:bot tipo=<tipo> ... -->`, com o tipo `perguntas`, `proposta`, `recusa`, `grande`, `bloqueada`,
  `comecei`, `pr`, `pausa`, `ci`, `alerta` ou `ajuste`. Um comentário com esse marcador nunca dispara a esteira.
- **Proposta:** entre `<!-- esteira:proposta:inicio -->` e `<!-- esteira:proposta:fim -->`. A obra só começa se o
  bloco for o mesmo que o PO escreveu: editar a proposta depois invalida a aprovação.
- **Dependências:** a linha `Depende de: #12, #15`, dentro do bloco da proposta. Com uma delas aberta, a issue
  aprovada vai para `esteira:bloqueada`. Quando a última fecha, a esteira retoma sozinha.
- **Origem:** um adaptador (de chat, de e-mail) que comenta por uma pessoa põe `<!-- esteira:origem=<chave> -->` no
  comentário. O rótulo vem de `aviso.origens`.
- **Trailer:** cada commit do corrigir-ci leva a linha `Esteira-Correcao: ci`.

## Aviso

A primeira linha identifica o repositório e onde olhar:

- issue: `🛠 Esteira · <dono/repo> #<n> <título>`
- PR sem issue: `🛠 Esteira · <dono/repo> PR #<m> <título>`
- alerta da guarda: `🛠 Esteira · <dono/repo> <base>`

| Canal | Como chega |
|---|---|
| `telegram` | texto puro, até 3.500 caracteres, sem prévia de link |
| `webhook` | `POST` https, `Content-Type: application/json`, `User-Agent: esteira`, com o corpo abaixo. Sem seguir redirecionamento, em até 20 s, sem repetir. Qualquer resposta 2xx conta como entregue |
| `nenhum` | nada sai do runner: o texto fica no log da execução |

```json
{"versao": 1, "repositorio": "<dono/repo>", "linha": "<1ª linha>", "texto": "<o texto, até 3.500 caracteres>", "execucao": "<endereço da execução>"}
```

Uma falha no aviso nunca derruba a execução: vira um warning.
