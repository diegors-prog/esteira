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
   - Copie sem abrir o arquivo num editor com assistente de IA: o texto selecionado pode ir parar na conversa. No Mac:
     `pbcopy < caminho/do/arquivo.pem`.
   - Guarde o `.pem` fora do repositório. Se ele vazar, gere outra chave na página da App e apague a velha.
4. Para receber avisos (opcional), crie um destes:
   - Telegram: `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID`;
   - webhook: `ESTEIRA_WEBHOOK_URL`, um endereço https secreto e difícil de adivinhar.

## 3. Ajuste o GitHub Actions

1. No repositório: **Settings** → **Actions** → **General**.
2. Em **Workflow permissions**, marque **Allow GitHub Actions to create and approve pull requests** e clique em
   **Save**. A esteira abre o PR com o token do próprio workflow.
3. Se o repositório limita as ações permitidas, libere o núcleo (`diegors-prog/esteira`) e as ações que ele usa:
   `actions/checkout`, `actions/setup-node`, `actions/create-github-app-token` e `anthropics/claude-code-action`.

## 4. Copie os arquivos

1. Em **Releases** deste repositório, escolha a versão mais nova (por exemplo, `v0.1.0`).
2. Pegue o commit dela, trocando `v0.1.0` pela versão escolhida:

   ```sh
   git ls-remote https://github.com/diegors-prog/esteira 'refs/tags/v0.1.0^{}' refs/tags/v0.1.0
   ```

   Use o código de 40 caracteres da linha que termina em `^{}`. Se vier uma linha só, use o dessa linha.
3. Crie uma branch no seu repositório, por exemplo `instalar-esteira`.
4. Copie de [modelos/](modelos/) desta versão:

| De `modelos/` | Para o seu repositório | O que trocar |
|---|---|---|
| `chamadores/esteira-triagem.yml`, `esteira-implementar.yml`, `esteira-ajustar.yml`, `esteira-corrigir-ci.yml` e `esteira-guarda.yml` | `.github/workflows/`, com os mesmos nomes | `{{SHA}}`: o código do item 2; `{{VERSAO}}`: a versão; `{{CI}}`: o `name:` da sua CI; `{{BASE}}`: a sua branch principal |
| `esteira-pin.yml` | `.github/workflows/esteira-pin.yml` | nada |
| `config.json` | `.esteira/config.json` | veja o item 5 |
| `esteira-ideia.yml` | `.github/ISSUE_TEMPLATE/esteira-ideia.yml` | nada |
| `CODEOWNERS.bloco` | o fim do `.github/CODEOWNERS`, que começa com a linha `* @<seu-login>` | `{{DONO}}`: o seu login |
| `dependabot.yml` | `.github/dependabot.yml` (se já existir, junte os dois) | nada |
| `contexto.md` (opcional) | `.esteira/contexto.md` | os `<...>` |
| `CLAUDE.md.bloco` (opcional) | o fim do seu `CLAUDE.md` | nada |
| `actionlint.yaml` (se você usa o actionlint) | `.github/actionlint.yaml` | nada |
| `ci-minima/node.yml` (se o repositório não tem CI) | `.github/workflows/ci.yml` | nada |

5. No `.esteira/config.json`, troque:
   - `pessoas` e `auth.titular`: o seu login (na v0.1, só você);
   - `app.id` e `app.slug`: o App ID e o slug do passo 1;
   - `branches.base`: a sua branch principal;
   - `verificacao.teste`: o comando que roda os testes; `verificacao.comandos`: os comandos que o Claude pode rodar;
   - `caminhos.editaveis`: o que o Claude pode mudar; `caminhos.protegidos`: o que ele nunca muda, além dos fixos;
   - `ci.workflow`: o `name:` da sua CI; `ci.checks`: os checks obrigatórios, com `esteira-pin`;
   - `aviso.canal`: `telegram`, `webhook` ou `nenhum`.

   As regras de cada campo estão no [CONTRATO.md](CONTRATO.md#config). Um erro no config aparece, com a lista inteira,
   no resumo da execução (aba **Summary**).

## 5. Confira a CI

A sua CI precisa:

- rodar no push das branches `esteira/**` (o PR aberto pela esteira não dispara `pull_request`);
- ter o `name:` que está em `ci.workflow` e os jobs com os nomes de `ci.checks`.

## 6. Faça o merge da instalação

1. Envie a branch e abra um PR para a branch principal.
2. Espere os checks da CI e o `esteira-pin` ficarem verdes.
3. Faça o merge. No primeiro push na branch principal, a esteira cria os labels dela.
4. Confira em **Issues** → **Labels** que os labels `esteira:` apareceram.

## 7. Proteja a branch principal

1. Baixe o [modelos/ruleset-main.json](modelos/ruleset-main.json). Se o seu check de testes não se chama `testes`,
   troque o nome no arquivo.
2. No repositório: **Settings** → **Rules** → **Rulesets** → **New ruleset** → **Import a ruleset**.
3. Escolha o arquivo e clique em **Create**.
4. No ruleset criado, em **Bypass list**, clique em **Add bypass**, escolha **Repository admin** e clique em
   **Add Selected**.
5. No menu ao lado de **Always allow**, escolha **For pull requests only** e salve. Assim você faz o merge dos seus
   próprios PRs, e ninguém envia direto para a branch principal.

Nunca ponha uma App, o Dependabot ou o GitHub Actions no bypass: a esteira não enxerga o bypass e confia nessas
regras.

## 8. Teste

1. Abra uma issue pelo formulário **Ideia**, com algo pequeno.
2. Em uns 3 minutos, a esteira comenta: perguntas ou uma proposta.
3. Responda o que ela perguntar. Quando vier a proposta, responda **aprovado**.
4. Em uns 7 minutos, o PR aparece. Revise, aprove e faça o merge.

Se algo parar, a issue ganha o label `esteira:pausada` e um comentário com o motivo. Conserte e responda
**tentar de novo**. Se nada acontecer, abra a aba **Actions**: o motivo fica no resumo da execução (aba **Summary**).

## Pausar tudo

**Settings** → **Secrets and variables** → **Actions** → aba **Variables** → **New repository variable**:
`ESTEIRA_DESLIGADA` com o valor `true`. Para voltar, apague a variável ou mude o valor para `false`.

## Atualizar

- **Correção (patch):** o Dependabot abre um PR que troca o commit nos 5 chamadores, e o `esteira-pin` confere que é o
  commit da versão oficial. Aceite troca de commit só do Dependabot ou feita por você.
- **Versão nova (minor):** leia a **Ação necessária** nas notas da versão, em **Releases**, e copie de novo os
  chamadores de `modelos/chamadores/` da versão nova. Uma mensagem de erro que diga "rode /esteira:atualizar" fala de
  um comando que ainda não existe: por enquanto, atualizar é essa cópia.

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
