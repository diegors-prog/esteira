# Instalar a esteira

A esteira roda no **seu** GitHub, com as **suas** chaves. A instalação leva uns 30 minutos.

Com um assistente de IA: cole o endereço deste repositório e este guia, e peça "me guie, passo a passo, para instalar
a esteira no meu repositório".

## Antes de começar

- **Uma pessoa por repositório (v0.1).** Só você, o titular, dispara a esteira, com a sua assinatura do Claude.
- **Node sem instalar pacotes (v0.1).** A esteira foi feita e testada para um repositório Node que roda os testes sem
  `npm install`.
- **Internet aberta nos testes.** Os testes que o Claude escreve rodam com acesso à internet, porque o GitHub não deixa
  cortar. Leia o [SEGURANCA.md](SEGURANCA.md), principalmente se o repositório for privado.
- **Sem Docker nos testes da obra.** Antes do Claude, a esteira para o Docker do runner: de dentro do isolamento, ele
  daria acesso a todas as chaves do job. Testes que precisam de Docker (testcontainers, docker compose) ficam para a
  sua CI.
- **Sem configuração do Claude Code no repositório.** A esteira recusa o repositório que tiver `.mcp.json` ou
  `.claude.json` na raiz, ou, em qualquer pasta `.claude`, `settings.json`, `settings.local.json`, `hooks.json`,
  `.mcp.json`, `.lsp.json` ou a pasta `.claude-plugin`. Na sua máquina esses arquivos podem continuar, desde que
  fiquem fora do git (por exemplo, no `.gitignore`). Se algum deles já está no git, o `.gitignore` sozinho não o tira
  de lá: rode `git rm -r --cached <caminho>` (ele continua na sua máquina), ponha o caminho no `.gitignore` e faça o
  commit num PR. A lista inteira, com as outras regras, está em
  [Nunca ponha no repositório](#nunca-ponha-no-repositório).
- **Sem outro workflow do Claude.** Se o repositório já tem um workflow com `anthropics/claude-code-action` (por
  exemplo, o `.github/workflows/claude.yml` e o `claude-code-review.yml` que o `/install-github-app` do Claude Code
  cria), apague antes de instalar. Ele também responde ao `@claude` nos PRs e nas issues da esteira, com credencial
  de escrita e fora das regras dela.
- **Repositório privado.** As regras da branch exigem um plano pago do GitHub (Pro na conta pessoal, Team na
  organização). Os minutos saem da cota do plano: a triagem leva uns 3, a obra de 4 a 7, cada ajuste uns 3.
- **Repositório de organização.** O dono da organização precisa permitir workflows de outros repositórios e deixar o
  GitHub Actions criar PRs. A App (passo 1) é criada na própria organização, por quem pode gerenciar Apps dela.
- **App sua.** Nunca instale a App da esteira de outra pessoa: quem tem a chave de uma App mexe no código dos
  repositórios onde ela está instalada.
- **Versão travada.** Os arquivos apontam para o commit de uma versão. As correções chegam como PR do Dependabot, e
  você decide se aceita.

## 1. Crie a sua App de envio

É ela que envia as branches da esteira para o GitHub, com uma permissão só.

1. No GitHub, clique na sua foto → **Settings** → **Developer settings** → **GitHub Apps** → **New GitHub App**.
   Numa organização, comece pelas **Settings** da organização.
2. **GitHub App name:** um nome seu, por exemplo `esteira-<seu-login>`.
3. **Homepage URL:** o endereço do seu repositório.
4. **Webhook:** desmarque **Active**.
5. **Permissions** → **Repository permissions** → **Contents:** escolha **Read & write**. Não mude mais nada.
6. **Where can this GitHub App be installed?:** escolha **Only on this account**.
7. Clique em **Create GitHub App**.
8. Na página da App, anote o **App ID** (um número).
9. Anote o slug: o nome da App no endereço público dela, `https://github.com/apps/<slug>`.
10. Em **Credentials** → **Key pairs**, clique em **New key**. Um arquivo `.pem` é baixado: é a chave da App.
11. Em **Install App**, clique em **Install**.
12. Escolha **Only select repositories**, marque o seu repositório e clique em **Install**.

## 2. Guarde os segredos

1. No repositório: **Settings** → **Secrets and variables** → **Actions** → **New repository secret**.
2. Crie `CLAUDE_CODE_OAUTH_TOKEN`: rode `claude setup-token` no seu computador, com o Claude Code instalado e a sua
   assinatura, e cole o token, sem o Enter do fim.
3. Crie `ESTEIRA_APP_PRIVATE_KEY`: o conteúdo inteiro do `.pem`, da primeira à última linha.
   - Copie sem abrir o arquivo num editor com assistente de IA: o texto selecionado pode ir parar na conversa. Copie
     pelo terminal:
     - Mac: `pbcopy < caminho/do/arquivo.pem`;
     - Windows (PowerShell): `Get-Content -Raw caminho\do\arquivo.pem | Set-Clipboard`;
     - Linux: `xclip -selection clipboard < caminho/do/arquivo.pem`.
   - Guarde o `.pem` fora do repositório. Se ele vazar, gere outra chave na página da App e apague a velha.
4. Para receber avisos (opcional), crie um destes:
   - Telegram: `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID` (como pegar, logo abaixo);
   - webhook: `ESTEIRA_WEBHOOK_URL`, um endereço https secreto e difícil de adivinhar.

   No passo 4, ponha o canal em `aviso.canal`, no config. Se um aviso não chegar, o motivo fica num aviso amarelo da
   execução, em **Actions**, e a esteira segue sem ele.

Para o Telegram:

1. No Telegram, abra o **@BotFather**, mande `/newbot` e responda o que ele perguntar.
2. Crie `TELEGRAM_BOT_TOKEN` com o token que ele dá no fim.
3. Mande uma mensagem qualquer ao seu bot. Um bot não começa conversa: sem essa mensagem, ele não fala com você.
4. No navegador, abra `https://api.telegram.org/bot<TOKEN>/getUpdates`, trocando `<TOKEN>` pelo token. Esse endereço
   leva o token: não compartilhe.
5. Na resposta, copie o número que vem depois de `"chat":{"id":` e crie `TELEGRAM_CHAT_ID` com ele.

## 3. Ajuste o GitHub Actions

1. No repositório: **Settings** → **Actions** → **General**.
2. Em **Workflow permissions**, marque **Allow GitHub Actions to create and approve pull requests** e clique em
   **Save**. A esteira abre o PR com o token do próprio workflow.
3. Se o repositório limita as ações permitidas, libere o núcleo (`diegors-prog/esteira`) e as ações que ele usa:
   `actions/checkout`, `actions/setup-node`, `actions/create-github-app-token`, `anthropics/claude-code-action` e
   `oven-sh/setup-bun`, que o `claude-code-action` usa por dentro.

## 4. Copie os arquivos

1. Em **Releases** deste repositório, escolha a versão mais nova (por exemplo, `v0.1.2`). Ela vai em `{{VERSAO}}`,
   com o `v`.
2. Pegue o commit dela, trocando `v0.1.2` pela versão escolhida:

   ```sh
   git ls-remote https://github.com/diegors-prog/esteira 'refs/tags/v0.1.2^{}' refs/tags/v0.1.2
   ```

   Use o código de 40 caracteres da linha que termina em `^{}`. Se vier uma linha só, use o dessa linha. Ele vai em
   `{{SHA}}`.

   Sem git: em **Releases**, ao lado da versão, aparece o código curto do commit. Clique nele: o código inteiro, de 40
   caracteres, aparece no endereço da página, depois de `/commit/`.
3. Crie uma branch no seu repositório, por exemplo `instalar-esteira`.
4. Abra os arquivos da versão: na página deste repositório, clique no seletor de branch, abra a aba **Tags** e escolha
   a versão. Depois, copie de [modelos/](modelos/):

| De `modelos/` | Para o seu repositório | O que trocar |
|---|---|---|
| `chamadores/esteira-triagem.yml`, `esteira-implementar.yml`, `esteira-ajustar.yml`, `esteira-corrigir-ci.yml` e `esteira-guarda.yml` | `.github/workflows/`, com os mesmos nomes | `{{SHA}}`: o código de 40 caracteres do item 2; `{{VERSAO}}`: a versão, com o `v` (`v0.1.2`); `{{CI}}`, no `esteira-corrigir-ci.yml`: o nome da sua CI (passo 5); `{{BASE}}`, no `esteira-guarda.yml`: a sua branch principal |
| `esteira-pin.yml` | `.github/workflows/esteira-pin.yml` | nada |
| `config.json` | `.esteira/config.json` | os campos do item 5, logo abaixo da tabela |
| `esteira-ideia.yml` | `.github/ISSUE_TEMPLATE/esteira-ideia.yml` | nada |
| `CODEOWNERS.bloco` | o fim do `.github/CODEOWNERS`. Se ele não existe, crie com a 1ª linha `* @<seu-login>` e cole o bloco depois dela | `{{DONO}}`: o seu login |
| `dependabot.yml` | `.github/dependabot.yml` (se já existir, veja logo abaixo da tabela) | nada |
| `contexto.md` (opcional) | `.esteira/contexto.md` | os `<...>` |
| `CLAUDE.md.bloco` (opcional) | o fim do seu `CLAUDE.md` | nada |
| `actionlint.yaml` (se você usa o actionlint) | `.github/actionlint.yaml` | nada |
| `ci-minima/node.yml` (se o repositório não tem CI) | `.github/workflows/ci.yml` | nada |

Se o seu repositório já tem um `.github/dependabot.yml`, não troque o seu pelo modelo:

- sem uma entrada `github-actions` na pasta `/`: acrescente a entrada do modelo na lista `updates:` do seu, sem apagar
  as outras;
- com uma entrada `github-actions` na pasta `/`: junte as duas numa só, porque o GitHub aceita uma entrada por
  ecossistema e pasta. Leve para a sua os `groups`, o `cooldown` e o `ignore` do modelo.

5. No `.esteira/config.json`, troque:
   - `pessoas` e `auth.titular`: o seu login (na v0.1, só você). Troque o `seu-login` do modelo nos dois lugares: se
     esquecer, o config passa na validação, mas a esteira ignora você ("pessoa não autorizada");
   - `app.id` e `app.slug`: o App ID e o slug do passo 1;
   - `branches.base`: a sua branch principal;
   - `verificacao.teste`: o comando que roda os testes; `verificacao.comandos`: os comandos que o Claude pode rodar;
   - `caminhos.editaveis`: o que o Claude pode mudar; `caminhos.protegidos`: o que ele nunca muda, além dos fixos;
   - `ci.workflow`: o nome da sua CI; `ci.checks`: os nomes dos checks obrigatórios, com `esteira-pin` (os dois no
     passo 5);
   - `aviso.canal`: `telegram`, `webhook` ou `nenhum`.

   As regras de cada campo estão no [CONTRATO.md](CONTRATO.md#config). Um erro no config aparece, com a lista inteira,
   no resumo da execução (aba **Summary**).

## 5. Confira a CI

A sua CI precisa:

- rodar no push das branches `esteira/**` (o PR aberto pela esteira não dispara `pull_request`);
- rodar também nos outros PRs para a branch principal, inclusive nos do Dependabot, porque o ruleset (passo 7) exige
  os checks em todo PR. Rode em todo push, ou também em `pull_request`. A CI mínima do modelo já roda em todo push;
- ter o nome que vai em `ci.workflow` e no `{{CI}}`: o `name:` do workflow ou, sem `name:`, o caminho do arquivo (por
  exemplo, `.github/workflows/ci.yml`);
- ter os checks que vão em `ci.checks`.

O nome de um check é o `name:` do job ou, sem `name:`, o id do job. Num job com `matrix`, cada combinação vira um
check, com o valor entre parênteses: por exemplo, `build (22.x)`. Use esse nome em `ci.checks`, ou tire a matrix do
job que entra nos checks. Com mais de uma variável na matrix, o nome leva vírgula (`build (22.x, ubuntu-latest)`), e o
`ci.checks` não aceita vírgula: tire a matrix.

## 6. Faça o merge da instalação

1. Antes de enviar, confira que não sobrou marcador nos arquivos copiados: procure `{{` neles. Só podem ficar os
   `${{ ... }}`, que são do GitHub Actions. No Mac ou no Linux, este comando não pode mostrar nada:

   ```sh
   grep -rnE '\{\{[A-Z]+\}\}' .github .esteira
   ```

   O `esteira-pin` só confere a linha do `uses:`: um marcador esquecido em outro lugar não dá erro. Com `{{BASE}}`
   sobrando, a guarda nunca roda; com `{{CI}}` errado, o corrigir-ci nunca roda.
2. Envie a branch e abra um PR para a branch principal.
3. Espere os checks da CI e o `esteira-pin` ficarem verdes.
4. Faça o merge. No primeiro push na branch principal, a **Esteira · guarda** roda e cria os labels da esteira. Nessa
   primeira vez, ela mostra um aviso amarelo: não leu o `.esteira/config.json`. É esperado: ela lê o config de antes
   do push, quando ele ainda não existia.
5. Confira em **Issues** → **Labels** que os labels `esteira:` apareceram. Se não apareceram, confira a branch em
   `branches:` no `.github/workflows/esteira-guarda.yml` (o `{{BASE}}`): precisa ser a sua branch principal. Ou crie à
   mão o label `esteira:ideia`: os outros a esteira cria sozinha, antes de aplicar cada triagem e antes de cada obra.

## 7. Proteja a branch principal

1. Baixe o [modelos/ruleset-main.json](modelos/ruleset-main.json). Nos checks obrigatórios do arquivo
   (`required_status_checks`), deixe exatamente os nomes do seu `ci.checks`: troque `testes` pelo nome do seu check
   (com mais de um, repita a linha do `testes` para cada) e mantenha o `esteira-pin`.
2. No repositório: **Settings** → **Rules** → **Rulesets** → **New ruleset** → **Import a ruleset**.
3. Escolha o arquivo e clique em **Create**.
4. No ruleset criado, em **Bypass list**, clique em **Add bypass**, escolha **Repository admin** e clique em
   **Add Selected**.
5. No menu ao lado de **Always allow**, escolha **For pull requests only** e salve. Assim você faz o merge dos seus
   próprios PRs, e ninguém envia direto para a branch principal.

Nunca ponha uma App, o Dependabot ou o GitHub Actions no bypass: a esteira não enxerga o bypass e confia nessas
regras.

Se criar o ruleset à mão, em vez de importar, siga as regras do modelo e desmarque **Require an additional approval
for unattributed Copilot pull requests**, que vem marcada. Hoje ela só vale para PR do Copilot sem uma pessoa
atribuída; o modelo já vem sem ela, por prevenção.

## 8. Teste

1. Abra uma issue pelo formulário **Ideia**, com algo pequeno.
2. Em uns 3 minutos, a esteira comenta: perguntas ou uma proposta.
3. Responda o que ela perguntar. Quando vier a proposta, responda começando por **aprovado**. "Aprovado!" e
   "aprovado, pode seguir" servem; "ok, aprovado" vira um pedido de mudança.
4. Em uns 7 minutos, o PR aparece. Revise, aprove e faça o merge.

Com o config do modelo, a esteira implementa sozinha só propostas P. Se você aprovar uma proposta M, ela responde com
o que fazer: pedir ao PO uma proposta menor ou pôr `"M"` em `implementar_tamanhos` (num PR seu), e responder
**aprovado** de novo.

Se algo parar ou nada acontecer, veja em qual caso você está:

- **A issue ganhou o label `esteira:pausada`** e um comentário com o motivo: conserte e responda **tentar de novo**.
- **A execução ficou vermelha**, em **Actions**, e a issue não ganhou label nem comentário: a esteira parou antes de
  começar (config inválido, segredo faltando, arquivo proibido, chamador fora do contrato ou branch principal sem
  ruleset). Abra a execução, aba **Summary**, e leia o motivo. Conserte e rode de novo:
  - config, arquivo proibido ou chamador: num PR seu (rode de novo depois do merge);
  - segredo: em **Settings** → **Secrets and variables** → **Actions** (passo 2);
  - ruleset: em **Settings** → **Rules** → **Rulesets** (passo 7).
- **A execução ficou verde**, mas com a anotação "não roda (...)": o motivo está nela. O mais comum é "pessoa não
  autorizada", com o login recusado: o seu login não está em `pessoas` e em `auth.titular` do `.esteira/config.json`.
  Esquecer de trocar o `seu-login` do modelo passa na validação do config.
- **Nenhuma execução:** a issue não tem o label `esteira:ideia`, ou os labels não existem no repositório (passo 6).
- **Só execuções cinza (puladas):** o chamador pulou o evento. É o normal para o que não é da esteira; se acontece com
  tudo, confira se a variável `ESTEIRA_DESLIGADA` não ficou em `true` ([Pausar tudo](#pausar-tudo)).

Para rodar de novo:

- ideia sem resposta: **Actions** → **Esteira · triagem** → **Run workflow**, na branch principal, com o número da
  issue. Ou tire e ponha de novo o label `esteira:ideia`;
- "aprovado" sem resposta: responda **aprovado** de novo.

Sem o label `esteira:pausada`, não responda "tentar de novo": numa issue com `esteira:proposta`, isso vira um pedido
de mudança, e o PO reescreve a proposta.

## Pausar tudo

**Settings** → **Secrets and variables** → **Actions** → aba **Variables** → **New repository variable**:
`ESTEIRA_DESLIGADA` com o valor `true`. Para voltar, apague a variável ou mude o valor para `false`.

## Atualizar

- **Correção (patch):** o Dependabot abre um PR só com os 5 chamadores, que troca o commit e a versão, e o
  `esteira-pin` confere que é o commit da versão oficial. Em 02/01/2027, na v0.1.1, foi assim: um PR, com o
  `esteira-pin` verde. Aceite troca de commit só do Dependabot ou feita por você.
- **Versão nova (minor):** o Dependabot não propõe a troca (o `ignore` do `dependabot.yml`). Leia a **Ação
  necessária** nas notas da versão, em **Releases**, e faça o que ela pede. Em geral, é copiar de novo os chamadores
  de `modelos/chamadores/` da versão nova, como no passo 4.
- **Outras actions:** o Dependabot as troca num PR separado, 3 dias depois de saírem, inclusive a do
  `esteira-pin.yml`.

Se uma execução ficar vermelha com "chamador e núcleo com contratos diferentes", copie de novo os 5 chamadores de
`modelos/chamadores/`, da versão que está no `uses:` deles (passo 4).

## Nunca ponha no repositório

O Claude Code lê estes arquivos ao iniciar e usa o que há neles antes de qualquer permissão. A esteira recusa o
repositório que tiver qualquer um deles: o run fica vermelho, com a lista inteira na aba **Summary**, e nada é
comentado na issue.

- Na raiz: `.mcp.json` e `.claude.json`.
- Em qualquer pasta `.claude`: `settings.json`, `settings.local.json`, `hooks.json`, `.mcp.json`, `.lsp.json` e a
  pasta `.claude-plugin`.
- Nos arquivos `.md` de uma pasta `.claude` (agentes, skills, comandos): as palavras `hooks`, `mcpServers` ou
  `permissionMode` em qualquer lugar do cabeçalho (entre os `---`), **até numa descrição**. A regra é ampla de
  propósito: se for só texto, reescreva.
- Link simbólico dentro de uma pasta `.claude`. Em qualquer lugar, link para fora do repositório ou que passa por outro
  link. Um link para dentro do repositório (como `AGENTS.md` → `CLAUDE.md`) pode.
- Nas pastas `.claude`: mais de 1.000 arquivos `.md`, mais de 16 MiB deles, um com mais de 1 MiB, ou um em UTF-16 ou
  binário.
