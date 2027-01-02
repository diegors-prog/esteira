# CHANGELOG

Cada versão diz o contrato do chamador, o `claude-code-action` que ela usa (e o Claude Code dentro dele), a fumaça que
passou antes da tag e o que fazer para chegar nela ("Ação necessária"). As regras de patch e minor estão no
[CONTRATO.md](CONTRATO.md#versões).

## v0.1.2 — 2027-01-02

- Contrato do chamador: 1
- claude-code-action: bbf0250 (v1.0.298, Claude Code 2.1.345), o mesmo da v0.1.0
- Fumaça antes da tag, no repositório de teste, com o canário: triagem, obra, ajuste pela issue, corrigir-ci e o
  fechamento de issue (merge com `Closes`, à mão, recusada, reaberta, freio ligado)

### Mudou

- Quando uma issue fecha (merge de um PR com `Closes #N`, ou à mão), o job `desbloquear` tira dela o label de estado
  da esteira. Ficam `esteira:recusada`, `esteira:alerta`, `tamanho:*` e `tipo:*`. Para isso, o job passa a ter
  `issues: write`, que o chamador já dava. Detalhes no [CONTRATO.md](CONTRATO.md#labels).
- A triagem não escreve mais numa issue fechada, e a pausa da triagem e da obra também não. Assim, uma triagem que
  termina depois do fechamento não devolve o label. Um ajuste pedido na issue ainda comenta nela (o resultado ou a
  pausa) se ela fechar enquanto ele roda, sem mexer no label.
- O [INSTALAR.md](INSTALAR.md) ficou mais completo para quem instala pela primeira vez:
  - o que fazer quando a issue fica muda (a esteira parou antes de começar) e como rodar de novo;
  - mais duas condições de entrada: sem configuração do Claude Code e sem outro workflow do Claude no repositório;
  - o nome dos checks num job com `matrix`, e a CI rodando também nos PRs que não são da esteira;
  - o `oven-sh/setup-bun`, que o `claude-code-action` usa por dentro, na lista de ações para liberar;
  - a cópia da chave da App no Windows e no Linux, o Telegram, o CODEOWNERS, o Dependabot e os marcadores
    esquecidos;
  - os exemplos na v0.1.2.
- Cabeçalho novo nos modelos dos chamadores, sem marcador. É só comentário: quem já instalou não precisa trocar.

### Corrigido

- Some o aviso amarelo do `actions/create-github-app-token` em toda obra, ajuste e corrigir-ci. O passo que gera o
  token da App de envio usa a entrada `client-id` no lugar da `app-id`, que está obsoleta. O valor continua o App ID
  (o número do `app.id` do config, que não muda): o GitHub aceita o App ID ou o client ID da App.
- As mensagens de erro de contrato e de chamador citavam um comando de atualizar que não existe. Agora mandam copiar
  de novo os 5 chamadores da versão que está no `uses:` deles ([INSTALAR.md](INSTALAR.md#4-copie-os-arquivos)). A de
  contrato começa por "chamador e núcleo com contratos diferentes", porque o chamador pode ser mais velho ou mais
  novo que o núcleo.
- A anotação "não roda (pessoa não autorizada)" diz qual login foi recusado e o que conferir no
  `.esteira/config.json`.
- A recusa por tamanho diz o que fazer para seguir.
- A proposta pede a resposta começando por "aprovado": uma resposta como "ok, aprovado" vira pedido de mudança.
- O [CONTRATO.md](CONTRATO.md#chamadores) dizia que as execuções da fila esperam em ordem e que nenhuma é cancelada,
  e o comentário do `modelos/actionlint.yaml` falava numa fila que não perde execução. O GitHub guarda até 100
  execuções pendentes por fila (as seguintes são canceladas) e não garante a ordem.

### Limitações conhecidas

- Uma pessoa por repositório: só a credencial `assinatura`. A credencial `api` chega na v0.2.
- Repositório Node que roda os testes sem instalar pacotes. `stack.python` e `stack.go` estão reservados para a v0.2.
- A rede fica aberta no isolamento: o GitHub não deixa cortar. É um risco aceito, explicado no
  [SEGURANCA.md](SEGURANCA.md#a-lacuna-a-rede-fica-aberta).
- A home do runner aceita escrita dentro do isolamento. Os passos que rodam fora dele depois não a leem. Detalhes no
  [SEGURANCA.md](SEGURANCA.md#a-lacuna-a-home-do-runner-aceita-escrita).
- Testes que precisam de Docker não rodam na obra: a esteira para o Docker do runner antes do Claude, porque de
  dentro do isolamento ele daria acesso a todas as chaves do job. Rode esses testes na sua CI.
- No ajuste pedido no PR, o Claude não roda os testes: o `claude-code-action` não deixa, num PR aberto pelo
  `github-actions[bot]`. A CI confere no push. Pedido na issue, os testes rodam.
- As issues fechadas antes da v0.1.2 ficam com o label de estado de antes: tire à mão, se quiser. O label também fica
  em dois casos: na issue fechada com o freio ligado, mesmo depois que o freio desliga, e na issue fechada por uma
  automação que usa o token do workflow (como o `actions/stale`), que o GitHub não deixa disparar a esteira.
- Integrações que reconhecem a issue da esteira só pelo label `esteira:*` precisam aceitar issue fechada sem ele. Os
  labels `tamanho:*` e `tipo:*` ficam.
- Reabrir uma issue não devolve o label de estado. O que fazer está no [CONTRATO.md](CONTRATO.md#labels).

### Ação necessária

nenhuma (o Dependabot abre o PR com os 5 chamadores; sem ele, troque o SHA e o `# v0.1.2` dos 5 à mão)

## v0.1.1 — 2027-01-01

- Contrato do chamador: 1
- claude-code-action: bbf0250 (v1.0.298, Claude Code 2.1.345), o mesmo da v0.1.0
- Fumaça antes da tag, no repositório de teste, com o canário: triagem, obra, `@claude` no PR, `@claude` na issue e
  corrigir-ci

### Mudou

- `actions/create-github-app-token` 3.4.0 → 3.5.0, no passo que gera o token da App de envio. A versão nova traz um
  jeito de autenticar por OIDC, que a esteira não usa: ela segue com a chave da App, e o job não tem a permissão que o
  OIDC pede.

### Corrigido

- O PR do Dependabot que troca uma action do núcleo passa na CI sem mexer nos testes: o teste confere o formato do
  pin, e cada action tem um pin só em todo o núcleo.
- O [SEGURANCA.md](SEGURANCA.md#o-canário) não citava uma conferência que o canário já faz: alterar o `.git/config`
  ou criar um arquivo em `.git/hooks`.

### Limitações conhecidas

As mesmas da v0.1.0, menos uma: a troca de versão pelo Dependabot já foi vista ao vivo. Em 02/01/2027, para a v0.1.1,
ele abriu em dois repositórios um PR só com os 5 chamadores (o SHA da tag e o `# v0.1.1`), com o `esteira-pin` verde.

### Ação necessária

nenhuma (o Dependabot abre o PR com os 5 chamadores; sem ele, troque o SHA e o `# v0.1.1` dos 5 à mão)

## v0.1.0 — 2026-12-20

- Contrato do chamador: 1
- claude-code-action: bbf0250 (v1.0.298, Claude Code 2.1.345)
- Fumaça antes da tag, no repositório de teste, com o canário: triagem, obra, `@claude` no PR, `@claude` na issue e
  corrigir-ci

### O que tem

- **Triagem:** o Claude, como PO e com especialistas, lê a ideia, pergunta na issue e escreve a proposta, com tamanho
  (P, M ou G), tipo (feature ou fix) e dependências (`Depende de: #N`).
- **Obra:** depois do "aprovado", o Claude implementa numa branch `esteira/<número>-<assunto>`, roda os testes no
  isolamento, e a esteira abre o PR. A obra espera as dependências e retoma sozinha quando elas fecham.
- **Ajuste:** `@claude` e o pedido, no PR ou na issue.
- **Corrigir-CI:** até 3 correções quando a CI falha numa branch da esteira.
- **Guarda:** issue de alerta para todo commit que chega na branch principal sem PR; cria os labels da esteira.
- **Aviso** pelo Telegram, por um webhook ou por nenhum canal, e o freio `ESTEIRA_DESLIGADA`.
- **Segurança:** a App de envio sua (o Claude não recebe credencial de escrita), a lista fechada do que o Claude pode,
  o isolamento obrigatório nas obras, as conferências sem o Claude e o `esteira-pin`. Detalhes no
  [SEGURANCA.md](SEGURANCA.md).

### Limitações conhecidas

- Uma pessoa por repositório: só a credencial `assinatura`. A credencial `api` chega na v0.2.
- Repositório Node que roda os testes sem instalar pacotes. `stack.python` e `stack.go` estão reservados para a v0.2.
- A rede fica aberta no isolamento: o GitHub não deixa cortar. É um risco aceito, explicado no
  [SEGURANCA.md](SEGURANCA.md#a-lacuna-a-rede-fica-aberta).
- A home do runner aceita escrita dentro do isolamento. Os passos que rodam fora dele depois não a leem. Detalhes no
  [SEGURANCA.md](SEGURANCA.md#a-lacuna-a-home-do-runner-aceita-escrita).
- Testes que precisam de Docker não rodam na obra: a esteira para o Docker do runner antes do Claude, porque de
  dentro do isolamento ele daria acesso a todas as chaves do job. Rode esses testes na sua CI.
- No ajuste pedido no PR, o Claude não roda os testes: o `claude-code-action` não deixa, num PR aberto pelo
  `github-actions[bot]`. A CI confere no push. Pedido na issue, os testes rodam.
- O comando `/esteira:atualizar`, citado em algumas mensagens de erro, ainda não existe. Por enquanto, atualizar é
  copiar de novo os chamadores de `modelos/chamadores/`.
- A troca de versão pelo Dependabot ainda não foi vista ao vivo num repositório que usa a esteira. Se o PR dele não
  vier, faça a troca à mão.
- O `actions/create-github-app-token` avisa que a entrada `app-id` vai dar lugar à `client-id`. A troca fica para uma
  versão seguinte.

### Ação necessária

Instalar pelo [INSTALAR.md](INSTALAR.md).
