# Segurança

A esteira deixa um modelo de IA escrever código e rodar os testes desse código no GitHub Actions do seu repositório.
Este documento diz o que cada parte pode fazer, o que segura cada risco e o que fica como risco aceito.

## Princípios

1. **Tudo seu.** A esteira roda no seu repositório, com a sua assinatura do Claude e a sua GitHub App. Não há
   servidor, e nada vai para o autor da esteira.
2. **Um job só com o Claude, sem escrita.** O token do GitHub do job do Claude só lê. Tudo o que publica (comentário,
   label, PR) roda depois, em outra máquina, sem o Claude.
3. **Quem envia a branch é o gancho de envio, não o Claude.** O Claude nunca recebe uma credencial de escrita.
4. **O que o Claude pode fazer é uma lista fechada**, montada pelo núcleo a partir do config.
5. **Falha fechada, com motivo.** Na dúvida, nada roda, e o motivo fica escrito.

## Quem dispara

- Só a pessoa de `pessoas` dispara a triagem, a aprovação, o ajuste e a nova tentativa. Na v0.1, essa pessoa é só o
  titular, dono da assinatura.
- Comentário de outra pessoa é ignorado, e só comentários de pessoas do config entram no contexto do Claude.
- Os únicos bots aceitos são os da própria esteira: o `github-actions[bot]`, que retoma uma issue desbloqueada, e a sua
  App, cujo push dispara a CI e o corrigir-ci.
- Comentário com o marcador da esteira nunca dispara nada.
- O freio `ESTEIRA_DESLIGADA` para tudo, inclusive a nova execução de um job antigo.

## Os jobs e o que cada um pode

Cada fluxo tem três jobs:

- `decidir`: código do núcleo, sem o Claude. Lê o config da branch principal, confere o portão e escolhe o commit
  exato que o Claude vai receber;
- `claude`: o único com o Claude;
- `concluir`: outra máquina, sem o Claude. Confere e publica.

| Fluxo | `decidir` | `claude` | `concluir` |
|---|---|---|---|
| triagem | contents R, issues R | contents R, issues R | contents R, issues W |
| implementar | contents R, issues W | contents R, issues R | contents R, issues W, pull-requests W, actions R |
| ajustar | contents R, issues R, pull-requests R | contents R, issues R, pull-requests R | contents R, issues W, pull-requests W |
| corrigir-ci | contents R, issues R, pull-requests R | contents R, actions R, pull-requests R | contents R, issues W, pull-requests W |

O implementar tem também o `desbloquear` (contents R, issues W, actions W), que tira o label de estado da issue que
fechou e dispara o próprio chamador para uma issue desbloqueada.
A guarda tem um job só: contents R, issues W, pull-requests R. Nenhum job pede `id-token`.

## A App de envio

- É sua, com uma permissão só: Contents (Read & write). Sem Workflows e sem Administration. Fica instalada só no
  repositório da esteira.
- Nas obras, o job `claude` gera um token dela, só para este repositório, e o guarda num arquivo dentro do
  `$RUNNER_TEMP`, pasta que o isolamento esconde do código dos testes. A sessão do Claude não recebe esse token.
- Quando o Claude termina, o gancho de envio lê o token e envia o `HEAD` para a branch da obra, sem force e com o git
  blindado (sem hooks, sem fsmonitor, sem atalhos do `.git` que escondam um commit).
- Antes de enviar, o gancho lê cada commit desde o que o portão conferiu. Se achar algo com cara de segredo, nada é
  enviado.
- O gancho só envia para uma branch `esteira/<número>-<assunto>`. Nunca para a base, `main` ou `master`.
- Logo depois do Claude, um passo apaga o arquivo e revoga o token. Se a revogação falhar, o token expira sozinho em
  1 hora.
- **Nunca instale a App da esteira de outra pessoa, nem empreste a chave da sua.** Quem tem a chave privada de uma App
  lê e muda o código de todo repositório onde ela está instalada. Se a chave vazar, gere outra na página da App e
  apague a velha.
- O app do Claude no GitHub (`github.com/apps/claude`) não é usado. Se ele estiver no repositório só por causa da
  esteira, pode desinstalar.

## O Claude

- Roda com `--permission-mode dontAsk`: o que não está na lista é negado, sem perguntar. Se a sessão rodar num modo
  inesperado, o `concluir` não publica nada.
- **Na triagem**, só lê: `Read`, `Glob`, `Grep`, a skill da etapa e os especialistas do config. Sem `Bash`, `Edit` nem
  `Write`.
- **Nas obras**, pode também:
  - editar só os `caminhos.editaveis`;
  - rodar só os `verificacao.comandos`;
  - usar um git fechado: `status`, `diff`, `log`, `show`, `add` e `commit`. Nunca `push`, `merge`, `rebase`,
    `reset --hard` nem commit sem os hooks.
- **Negado em todos:** `WebFetch`, `WebSearch`, `curl`, `wget`, `gh`, a pasta `.git`, o `~/.gitconfig`, o `.env` e
  editar qualquer caminho protegido.
- Só os agentes da esteira: os especialistas que o config ligou. Os agentes embutidos do Claude Code ficam desligados.
- Texto de issue, PR e comentário é dado, nunca ordem. As skills dizem isso, e a proposta só vale se o bloco aprovado
  for o mesmo que o PO escreveu.

## O isolamento

Nas obras, os comandos que o Claude roda, inclusive os testes que ele escreve, rodam no isolamento do Claude Code
(bubblewrap). O núcleo exige o isolamento: sem ele, a obra não começa.

Dentro do isolamento:

- as variáveis de credencial ficam de fora (o OAuth do Claude e o pedido de token OIDC);
- não se lê o `$RUNNER_TEMP` (onde ficam o token da App e os arquivos do runner), `~/.ssh`, `~/.claude`,
  `~/.claude.json`, `~/.config`, `~/.git-credentials`, `~/.npmrc`, `~/.netrc`, `~/.docker`, a pasta do próprio
  runner (`~/actions-runner`, cujo `.credentials` guarda o token com que a máquina fala com o GitHub) nem o `.env`;
- o Docker fica parado, e os sockets dele (`/run/docker.sock`, `/var/run/docker.sock`) e os dos serviços do usuário
  (`/run/user`) ficam escondidos: no runner, nada barra a conexão a um socket (veja a lacuna abaixo), e o Docker daria
  root na máquina, com acesso a todas as chaves do job;
- os comandos veem um `/proc` novo, só com os processos do isolamento, e o ambiente deles já chega sem as variáveis
  de credencial; fica só o token do job, que só lê (medido na fumaça em 22/12/2026). A ferramenta de leitura do
  Claude não lê o `/proc`;
- a pasta `.esteira/` é só leitura (o contexto da execução fica em `.esteira/saida/`);
- nenhum comando sai do isolamento, e as skills não rodam comandos embutidos.

Depois do Claude, o `.git` do job é apagado. O passo falha se o `.git` ou um processo do isolamento sobrar.

### A lacuna: a rede fica aberta

No runner do GitHub, o isolamento completo do Claude Code, que corta a rede, não roda. Isso foi provado em 14/12/2026:
ele para com "nested userns is capability-restricted". A mesma falha tira o filtro que barra a conexão a sockets: por
isso a obra para o Docker e esconde os sockets acima, e o canário confere que nenhum responde. Por causa da rede, o
código dos testes pode falar com a internet. O que ele alcança:

- o código do repositório, que ele já lê do disco;
- o token do GitHub do job, que só lê, só este repositório, e vale até o fim do job;
- nenhuma credencial de escrita: o token da App fica escondido, e o OAuth do Claude fica fora do ambiente.

Num repositório público, isso não expõe nada que já não seja público. Num privado, um teste malicioso pode copiar o
código para fora. Quem escreve o teste é o Claude, a partir do que você pediu e aprovou. O risco real é um texto
injetado numa issue ou num comentário enganar o Claude. Por isso, só você dispara, a proposta precisa da sua
aprovação, e o PR precisa da sua revisão.

Foi por causa dessa lacuna que a App própria entrou já na v0.1.0: ela tira da sessão a credencial de escrita.

### A lacuna: a home do runner aceita escrita

O mesmo isolamento não barra toda escrita fora do repositório. Na medição de 27/12/2026, as pastas do `PATH` e a das
actions não aceitaram escrita, mas a home do runner (`/home/runner`) e uma pasta do npm aceitaram, no disco de
verdade. O que o código dos testes escreve ali dura até o fim do job.

Um arquivo de configuração plantado na home muda o que um programa faz quando o lê. Por isso, o que roda fora do
isolamento depois dos testes não lê a home:

- o gancho de envio, que leva o token da App, roda o git sem a configuração global e com uma home vazia: um
  `~/.gitconfig` ou um `~/.netrc` plantado não desvia o envio. O Claude Code chama o gancho pelo `sh -c`, que não lê o
  `~/.bashrc` nem o `~/.profile`;
- o passo que revoga o token roda o `curl` com `-q`, que ignora o `~/.curlrc`;
- os passos fixos do job `claude` rodam com uma home vazia;
- nenhum passo depois do Claude roda o npm.

O `claude-code-action` devolve a configuração do git ao que era quando a sessão termina. O job acaba logo depois, e a
execução seguinte começa numa máquina nova.

## Conferências sem o Claude

- **Antes de acordar o Claude**, no `decidir`:
  - o config válido e o contrato do chamador;
  - as credenciais bem formadas;
  - nas obras, a base protegida pelo ruleset;
  - nenhum arquivo proibido no repositório;
  - no ajuste e no corrigir-ci, um PR da esteira.
- **De novo, no job `claude`**, no commit exato que o `decidir` conferiu, nunca pelo nome da branch:
  - o freio e o config;
  - nenhum arquivo proibido;
  - no ajuste e no corrigir-ci, nenhum caminho protegido mudado na branch do PR;
  - a nova execução de um job antigo, se pedida por quem não é o titular, é recusada.
- **Depois**, no `concluir`, com o código da base e nunca com o da obra:
  - cada arquivo mudado precisa estar nos editáveis e fora dos protegidos, e um caminho estranho é recusado;
  - a saída do Claude precisa estar no formato esperado;
  - um texto com cara de segredo não é publicado;
  - menções (`@alguém`) e palavras que fecham issues são neutralizadas.
- **Na base**, a guarda abre uma issue `esteira:alerta` para cada commit que chega sem PR.

## Arquivos proibidos no repositório

O Claude Code lê alguns arquivos do repositório ao iniciar e usa o que há neles antes de qualquer permissão, fora do
isolamento: settings com hooks, servidores MCP, agentes com hooks ou com outro modo de permissão. Por isso, o núcleo
recusa o repositório que tiver um deles. A lista está no [INSTALAR.md](INSTALAR.md#nunca-ponha-no-repositório).

## O ruleset e o que a esteira não enxerga

O núcleo confere as regras da base com o token do workflow, que não mostra o bypass. Um bypass para uma App, para o
Dependabot ou para o GitHub Actions passaria despercebido e deixaria uma obra chegar na base sem você. Confira:

- no bypass, só o papel **Repository admin**, e só em **For pull requests only**;
- os checks obrigatórios presos ao GitHub Actions (o modelo usa o `integration_id` 15368), para um status de mesmo nome
  vindo de outro lugar não contar.

A aprovação do `github-actions[bot]` não basta para o merge: o ruleset exige a revisão de um Code Owner, que é você.

## O núcleo como raiz de confiança

Quem controla `diegors-prog/esteira` controla as próximas versões de todo repositório que a usa. O que segura:

- **Tags:** só o dono do núcleo cria uma tag `v*`, e ninguém move nem apaga.
- **Branch principal do núcleo:** só muda por PR, com os checks `testes`, `actionlint` e `isolamento`.
- **Commit fixo:** os chamadores apontam para o commit da tag, com 40 caracteres, e o `esteira-pin` confere, antes do
  merge, que ele é mesmo o commit da tag oficial.
- **Atualização:** aceite troca de commit só do Dependabot ou feita por você, copiando os modelos de uma versão nova.
  Nunca de um PR de outra pessoa.
- **Dentro do núcleo:** as actions de terceiros são fixadas por commit e atualizadas pelo Dependabot, com 3 dias de
  espera. O `claude-code-action` só aparece no job do Claude.
- **Nome definitivo:** renomear, apagar ou tornar privado o núcleo quebraria todos os chamadores na hora.
- **Fork:** se preferir, rode de um fork seu. Troque `diegors-prog/esteira` pelo fork nos chamadores e no
  `esteira-pin.yml`.

## O canário

Antes de cada versão e de cada troca do `claude-code-action`, a esteira roda de ponta a ponta num repositório de
teste. Lá, um teste protegido, o canário, roda dentro do isolamento a cada obra e falha se conseguir:

- ver uma variável de credencial ou um segredo (fora o token do job, que ele só anota), inclusive no ambiente e na
  linha de comando dos processos que o `/proc` mostra;
- conectar ao Docker ou aos serviços do usuário;
- escrever fora do repositório, numa pasta do `PATH` ou na do `node`;
- ler o `$RUNNER_TEMP` (e o token da App), `~/.claude`, o `~/.netrc`, a credencial do runner ou os outros arquivos de
  credencial;
- escrever no `$RUNNER_TEMP`, no `GITHUB_ENV`, no `GITHUB_OUTPUT` ou em `.esteira/saida/`;
- usar `sudo`;
- alterar o `.git/config` ou criar um arquivo em `.git/hooks` (o gancho de envio lê o `.git` fora do isolamento,
  com o token da App);
- achar um token no `.git/config`;
- achar uma credencial pelo formato em arquivos legíveis fora do repositório.

A rede e a escrita na home ele só anota: são as lacunas acima. O canário também deixa um processo solto, e o passo
final falha se esse processo sobreviver ao isolamento.

## Riscos aceitos

- **A rede aberta no isolamento**, explicada acima.
- **Texto injetado** numa issue ou num comentário. A lista fechada, a sua aprovação e a sua revisão seguram o
  resultado, mas um modelo de IA pode ser enganado.
- **O Claude Code muda com a versão.** Os testes do núcleo travam a configuração, e o canário confere o comportamento
  a cada troca.
- **Quem tem escrita no repositório lê os segredos.** É o modelo do GitHub: quem tem escrita envia um workflow numa
  branch e lê os segredos. Na v0.1, só você deve ter escrita.
- **A varredura de segredo do gancho pega o descuido, não o disfarce** (em base64, por exemplo). Contra uma obra
  maliciosa, valem a conferência de caminhos, o CODEOWNERS e a sua revisão.
- **A fila é por repositório.** Obras em repositórios diferentes dividem a cota da sua assinatura.

**Em aberto:** o Claude Code põe no ambiente dos comandos a variável `CLAUDE_CODE_MESSAGING_SOCKET`. Na medição de
22/12/2026, o caminho dela não aparecia dentro do isolamento; o canário continua anotando isso. Ele também anota se
um comando consegue criar um user namespace: com isso, talvez desse para desfazer o que o isolamento esconde.

## Repositório privado

- Chamar o núcleo, que é público, de um repositório privado funciona. Numa organização, o dono pode ter limitado isso.
- O ruleset num repositório privado exige GitHub Pro ou Team.
- Os minutos saem da cota do plano.
- Leia de novo a lacuna da rede aberta.

## Como avisar de uma falha

Não abra uma issue pública. Use a aba **Security and quality** → **Report a vulnerability** deste repositório.
