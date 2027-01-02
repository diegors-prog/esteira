# CHANGELOG

Cada versão diz o contrato do chamador, o `claude-code-action` que ela usa (e o Claude Code dentro dele), a fumaça que
passou antes da tag e o que fazer para chegar nela ("Ação necessária"). As regras de patch e minor estão no
[CONTRATO.md](CONTRATO.md#versões).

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
