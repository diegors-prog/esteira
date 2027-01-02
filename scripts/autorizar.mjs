// Portão da esteira: decide se um evento deve acordar o Claude. Roda ANTES de qualquer segredo.
// Repo público: quem não está na config é ignorado sem resposta na issue. Bot e marcador da esteira saem cedo
// (anti-loop). Quando não roda, o motivo vira anotação do run: o log do job exige login, a anotação não.
//
// CLI: node autorizar.mjs triagem|implementar|ajustar|corrigir-ci
// Freio primeiro: com ESTEIRA_DESLIGADA ligado, o portão só grava rodar, acao e motivo e sai verde, sem ler o config
// nem chamar a API (o freio para tudo, até um repositório com o config quebrado).
// Saídas: rodar, issue, motivo, acao, rodada, titulo, linha, pr, onde, branch, pessoas_responder, sha, run_id e, do
// config v2 (saidasDoConfig), base, max_rodadas, config, node, modelo, canal, app_id e app_slug.
// O decidir é um dos leitores do .esteira/config.json (lido da branch padrão, antes do evento e da API). Config
// inválida: a lista de erros vai para o resumo da execução, os primeiros viram anotação ::error:: e o passo falha sem
// gravar nenhuma saída, então o Claude não acorda e nenhum aviso sai.
// Antes de dizer "rodar", tudo o que impede rodar sai de uma vez (errosAntesDeRodar): contrato do chamador, credencial
// e, na triagem e no implementar, o repositório alvo (alvo.mjs: nada que o Claude Code usaria antes de qualquer
// permissão). Com problema no alvo, a lista inteira vai para o resumo do run.
// Obras (implementar, ajustar, corrigir-ci): antes de dizer "rodar", confere que a base do config tem ruleset com PR
// obrigatório, os checks de ci.checks e sem force push. Sem isso o CLI FALHA (fail-closed, erro visível no Actions).

import { conferirAlvo, motivoDoAlvo, resumoDoAlvo } from './alvo.mjs';
import { ErroDeConfig, lerConfigDoArquivo, resumoDosErros, validarConfig } from './config.mjs';
import {
  FREIO,
  MOTIVO_BRANCH_DE_FORA,
  MOTIVO_FREIO,
  REGEX_BASE,
  anexarResumo,
  caminhoRepo,
  comandoAnotacao,
  contarMarcadores,
  contemGatilho,
  ehBot,
  ehBranchDaEsteira,
  ehComando,
  ehExecucaoDireta,
  ehLoginDeBot,
  ehTitular,
  escreverSaida,
  extrairCloses,
  freioLigado,
  gh,
  lerEvento,
  linhaAviso,
  linhaAvisoPR,
  motivoDaReexecucao,
  motivoForaDaEsteira,
  nomeSeguro,
  nomesLabels,
  numeroDaBranch,
  paginar,
  pode,
  regrasFaltandoNaBase,
  repo,
  rodarCli,
  truncar,
  ultimaPausa,
  unicoPrDaEsteira,
} from './lib.mjs';

export const MODOS = Object.freeze(['triagem', 'implementar', 'ajustar', 'corrigir-ci']);
/** Quem dispara o implementar ao desbloquear (GITHUB_TOKEN do job desbloquear). */
export const BOT_DISPATCH = 'github-actions[bot]';
/** Teto de correções automáticas de CI por PR (cinto de segurança além do trailer). */
export const MAX_CORRECOES_CI = 3;
export const TRAILER_CI = /^Esteira-Correcao:\s*ci\s*$/im;
/** Modos que acordam um Claude com escrita no repositório. */
export const MODOS_OBRA = Object.freeze(['implementar', 'ajustar', 'corrigir-ci']);
/**
 * Modos em que o job claude baixa o commit que o decidir tem no disco (o topo da branch padrão): só neles o alvo é
 * conferido aqui. No ajustar e no corrigir-ci o Claude trabalha na ponta do PR: a saída sha é o topo que o portão leu
 * (no corrigir-ci, o commit em que a CI falhou, igual ao topo da branch), e o preparar-claude confere a árvore dele.
 */
export const MODOS_COM_ALVO = Object.freeze(['triagem', 'implementar']);

/** O estado em que a issue tem o PR da esteira aberto: o único em que o ajuste pela issue roda. */
export const ESTADO_PR_ABERTO = 'esteira:pr-aberto';
const ESTADOS_DE_OBRA = ['esteira:implementando', ESTADO_PR_ABERTO, 'esteira:bloqueada'];

function ignorar(motivo, extra = {}) {
  return { rodar: false, issue: null, motivo, acao: 'ignorar', rodada: null, ...extra };
}

function rodar(acao, extra = {}) {
  return { rodar: true, issue: null, motivo: '', acao, rodada: null, ...extra };
}

function temMarcadorBot(texto) {
  return String(texto ?? '').includes('<!-- esteira:bot');
}

/** Número da issue do evento (payload) ou do input do workflow_dispatch: "12" ou "#12", como o GitHub mostra. */
export function numeroDoEvento(evento) {
  const p = evento?.payload ?? {};
  if (p.issue?.number) return p.issue.number;
  const input = p.inputs?.issue;
  if (input === undefined || input === null) return null;
  const texto = String(input).trim().replace(/^#/, '');
  return /^[1-9]\d{0,9}$/.test(texto) ? Number(texto) : null;
}

/**
 * Linha com a decisão do portão. Quando não roda, vira anotação (notice): sem ela, um run verde que não fez nada
 * só explica o porquê no log, que exige login.
 */
export function linhaDaDecisao(modo, resultado) {
  const linha = `${modo}: ${resultado.rodar ? 'RODAR' : 'não roda'} (${resultado.acao}${resultado.motivo ? `: ${resultado.motivo}` : ''})`;
  return resultado.rodar ? linha : comandoAnotacao('notice', linha);
}

/**
 * Pessoa que pode acionar: a permissão do config (pode) e, com a credencial "assinatura" (a conta de uma pessoa só),
 * ser o titular (desenho 5.5). O config já recusa uma 2ª pessoa com a assinatura; o portão confere de novo, para não
 * depender disso (a v0.2 traz a credencial api).
 */
export function podeAcionar(config, login, permissao) {
  if (!pode(config, login, permissao)) return false;
  return config?.auth?.credencial !== 'assinatura' || ehTitular(config, login);
}

/** O começo do motivo quando a pessoa não pode acionar: os testes e quem lê a anotação contam com ele. */
export const MOTIVO_PESSOA = 'pessoa não autorizada';

/**
 * Por que o login não pode acionar (podeAcionar), ou '' quando pode. Começa sempre por MOTIVO_PESSOA e diz qual login
 * foi recusado e o que conferir no .esteira/config.json: sem isso, a anotação não diz a quem instala o que consertar
 * (o caso comum é o seu-login do modelo esquecido no config). O login vem do evento (o do GitHub só tem letras,
 * números e hífen) e passa pelo nomeSeguro: nada nele quebra a anotação.
 */
export function motivoDaPessoa(config, login, permissao) {
  if (podeAcionar(config, login, permissao)) return '';
  if (typeof login !== 'string' || !login) return `${MOTIVO_PESSOA}: o evento veio sem o login de quem disparou`;
  const quem = nomeSeguro(login);
  if (!pode(config, login, permissao)) {
    const lembrete = config?.auth?.credencial === 'assinatura' && !ehTitular(config, login)
      ? '; com a credencial assinatura, só o titular (auth.titular) aciona'
      : '';
    return `${MOTIVO_PESSOA}: ${quem} não está em pessoas do .esteira/config.json com a permissão `
      + `${permissao}${lembrete}`;
  }
  return `${MOTIVO_PESSOA}: ${quem} não é o titular (auth.titular do .esteira/config.json); com a credencial `
    + 'assinatura, só o titular aciona';
}

/**
 * Filtro barato (sem API): reexecução, tipo de evento, anti-loop e pessoa autorizada. Devolve null quando passa, ou o
 * resultado "ignorar".
 *  - disparador: o GITHUB_TRIGGERING_ACTOR (quem clicou no Re-run); a reexecução é conferida antes de tudo;
 *  - botsDeEnvio: os bots que fazem push nas branches da esteira (a App de envio, que o passo das obras passa); só
 *    logins de bot contam.
 * Pessoa sem permissão: o motivo sai do motivoDaPessoa (o login recusado e o que conferir no config).
 */
export function filtroInicial({ modo, evento, config, ator, disparador, botsDeEnvio = [] }) {
  const nome = evento?.nome;
  const p = evento?.payload ?? {};

  const reexecucao = motivoDaReexecucao({ config, ator, disparador });
  if (reexecucao) return ignorar(reexecucao);

  if (modo === 'triagem' || modo === 'implementar') {
    const permissaoComentario = modo === 'triagem' ? 'responder' : 'aprovar';
    if (nome === 'issues') {
      if (modo !== 'triagem') return ignorar('evento de issue não é deste modo');
      if (p.action !== 'labeled') return ignorar('ação de issue não tratada');
      if (p.label?.name !== 'esteira:ideia') return ignorar('label não é esteira:ideia');
      if (ehBot(p.sender)) return ignorar('autor é bot');
      const pessoa = motivoDaPessoa(config, p.sender?.login, 'pedir');
      return pessoa ? ignorar(pessoa) : null;
    }
    if (nome === 'issue_comment') {
      if (p.action !== 'created') return ignorar('ação de comentário não tratada');
      if (p.issue?.pull_request) return ignorar('comentário em PR');
      if (ehBot(p.comment?.user)) return ignorar('autor é bot');
      if (temMarcadorBot(p.comment?.body)) return ignorar('comentário da esteira');
      const pessoa = motivoDaPessoa(config, p.comment?.user?.login, permissaoComentario);
      return pessoa ? ignorar(pessoa) : null;
    }
    if (nome === 'workflow_dispatch') {
      if (!numeroDoEvento(evento)) return ignorar('input issue inválido');
      const login = ator ?? p.sender?.login;
      if (modo === 'implementar' && login === BOT_DISPATCH) return null;
      const pessoa = motivoDaPessoa(config, login, modo === 'triagem' ? 'pedir' : 'aprovar');
      return pessoa ? ignorar(pessoa) : null;
    }
    return ignorar(`evento não tratado: ${nome}`);
  }

  if (modo === 'ajustar') {
    // Só issue_comment: o comentário numa linha do código (pull_request_review_comment) roda de refs/pull/N/merge, que
    // o contrato sempre recusaria, e fica de fora (desenho 1.2).
    // Num PR ou numa issue: o caminho sai do evento (issue.pull_request), e a decisão confere o PR ou a issue na API.
    if (nome !== 'issue_comment') return ignorar(`evento não tratado: ${nome}`);
    if (p.action !== 'created') return ignorar('ação de comentário não tratada');
    // Os números do evento entram no caminho da API (o PR ou a issue, e o comentário relido): só inteiro positivo.
    if (!Number.isSafeInteger(p.issue?.number) || p.issue.number <= 0) return ignorar('o evento veio sem o número da issue');
    if (!Number.isSafeInteger(p.comment?.id) || p.comment.id <= 0) return ignorar('o evento veio sem o número do comentário');
    if (ehBot(p.comment?.user)) return ignorar('autor é bot');
    if (temMarcadorBot(p.comment?.body)) return ignorar('comentário da esteira');
    // Em modo agente o action não confere o gatilho: este é o único portão do "@claude" (contemGatilho, do lib).
    if (!contemGatilho(p.comment?.body)) return ignorar('sem @claude');
    const pessoa = motivoDaPessoa(config, p.comment?.user?.login, 'responder');
    return pessoa ? ignorar(pessoa) : null;
  }

  if (modo === 'corrigir-ci') {
    if (nome !== 'workflow_run') return ignorar(`evento não tratado: ${nome}`);
    const wr = p.workflow_run ?? {};
    if (p.action !== 'completed') return ignorar('run não terminou');
    if (wr.conclusion !== 'failure') return ignorar(`CI terminou com ${wr.conclusion}`);
    if (wr.event !== 'push') return ignorar('CI não veio de push');
    if (!wr.head_repository?.full_name || wr.head_repository.full_name !== p.repository?.full_name) {
      return ignorar('CI de outro repositório (fork)');
    }
    if (!ehBranchDaEsteira(wr.head_branch)) return ignorar(MOTIVO_BRANCH_DE_FORA);
    const login = wr.actor?.login ?? ator;
    const doEnvio = (Array.isArray(botsDeEnvio) ? botsDeEnvio : [])
      .some((bot) => ehLoginDeBot(bot) && typeof login === 'string' && bot.toLowerCase() === login.toLowerCase());
    if (!doEnvio && !podeAcionar(config, login, 'aprovar')) {
      // Um bot nunca entra em pessoas: o único aceito é o da App de envio, e o motivo aponta para o app.slug. O login
      // já passou pelo ehLoginDeBot (letras, números, hífen e [bot]) e entra como está.
      const motivo = ehLoginDeBot(login)
        ? `${MOTIVO_PESSOA}: ${login} não é o bot da App de envio (app.slug do .esteira/config.json)`
        : motivoDaPessoa(config, login, 'aprovar');
      return ignorar(`push de ${motivo}`);
    }
    return null;
  }

  return ignorar(`modo desconhecido: ${modo}`);
}

function decidirTriagem({ evento, config, labels, comentarios, issue: info }) {
  const numero = info?.numero ?? numeroDoEvento(evento);
  if (!numero) return ignorar('sem número de issue');
  if (info?.ehPR) return ignorar('é um PR, não uma issue', { issue: numero });
  if (info?.estado && info.estado !== 'open') return ignorar('issue fechada', { issue: numero });

  const nomes = nomesLabels(labels);
  const rodada = contarMarcadores(comentarios, 'perguntas') + 1;
  const base = { issue: numero, rodada };
  const nome = evento.nome;

  if (nome === 'issues' || nome === 'workflow_dispatch') {
    const emObra = ESTADOS_DE_OBRA.find((e) => nomes.includes(e));
    if (emObra) return ignorar(`issue já está em ${emObra}`, base);
    return rodar(nome === 'issues' ? 'triar' : 'manual', base);
  }

  // issue_comment
  const corpo = evento.payload?.comment?.body;
  if (nomes.includes('esteira:pausada')) {
    if (!ehComando(corpo, config.comandos.tentar_de_novo)) return ignorar('issue pausada; esperando "tentar de novo"', base);
    const pausa = ultimaPausa(comentarios);
    if (pausa?.etapa !== 'triagem') return ignorar('a pausa não é da triagem', base);
    return rodar('tentar_de_novo', base);
  }
  if (nomes.includes('esteira:proposta')) {
    if (ehComando(corpo, config.comandos.aprovar)) return ignorar('aprovação é do implementar', base);
    return rodar('ajustar_proposta', base);
  }
  if (nomes.includes('esteira:perguntas')) return rodar('resposta', base);
  return ignorar('o estado da issue não espera resposta', base);
}

function decidirImplementar({ evento, config, labels, comentarios, ator, issue: info }) {
  const numero = info?.numero ?? numeroDoEvento(evento);
  if (!numero) return ignorar('sem número de issue');
  if (info?.ehPR) return ignorar('é um PR, não uma issue', { issue: numero });
  if (info?.estado && info.estado !== 'open') return ignorar('issue fechada', { issue: numero });

  const nomes = nomesLabels(labels);
  const base = { issue: numero };
  const pausaDoImplementar = () => ultimaPausa(comentarios)?.etapa === 'implementar';

  if (evento.nome === 'issue_comment') {
    const corpo = evento.payload?.comment?.body;
    if (nomes.includes('esteira:pausada')) {
      if (!ehComando(corpo, config.comandos.tentar_de_novo)) return ignorar('issue pausada; esperando "tentar de novo"', base);
      if (!pausaDoImplementar()) return ignorar('a pausa não é do implementar', base);
      return rodar('tentar_de_novo', base);
    }
    if (nomes.includes('esteira:proposta')) {
      if (!ehComando(corpo, config.comandos.aprovar)) return ignorar('não é comando de aprovação', base);
      return rodar('aprovar', base);
    }
    return ignorar('o estado da issue não espera aprovação', base);
  }

  if (evento.nome === 'workflow_dispatch') {
    const login = ator ?? evento.payload?.sender?.login;
    if (login === BOT_DISPATCH) {
      return nomes.includes('esteira:bloqueada')
        ? rodar('desbloquear', base)
        : ignorar('disparo interno só vale para issue bloqueada', base);
    }
    // esteira:implementando entra para destravar uma obra que morreu sem registrar pausa (ex.: runner caiu).
    // A fila esteira-obra garante que não roda junto com outra obra; se a anterior terminar antes, o portão
    // depois da fila vê o estado novo (pr-aberto ou pausada) e decide de novo.
    if (['esteira:proposta', 'esteira:bloqueada', 'esteira:implementando'].some((e) => nomes.includes(e))) {
      return rodar('manual', base);
    }
    if (nomes.includes('esteira:pausada') && pausaDoImplementar()) return rodar('tentar_de_novo', base);
    return ignorar('o estado da issue não permite implementar', base);
  }

  return ignorar(`evento não tratado: ${evento.nome}`, base);
}

/**
 * O comentário do pedido, relido agora na API (null = não existe mais). O pedido que o Claude recebe é o texto do
 * evento, o mesmo que passou no portão: apagado ou editado depois, ele já não é o que está no GitHub, e a esteira não
 * age sobre ele. '' quando o comentário segue como no evento.
 */
export function motivoDoComentario(comentario) {
  if (!comentario) return 'o comentário do pedido foi apagado';
  const criado = String(comentario.created_at ?? '');
  if (!criado || String(comentario.updated_at ?? '') !== criado) return 'o comentário do pedido foi editado; comente de novo';
  return '';
}

/**
 * O ajuste, pelo PR ou pela issue: o evento diz onde o pedido foi feito (issue.pull_request). Nos dois, comentario é
 * o comentário do pedido, relido na API (null se não existe mais).
 *  - pr (pelo PR): o PR cru (GET pulls/N), que precisa ser da esteira (motivoForaDaEsteira, do lib);
 *  - issueDaApi e prs (pela issue): a issue crua (GET issues/N) e os PRs abertos do repositório, crus.
 */
function decidirAjustar({ evento, config, pr, issueDaApi, prs, comentario }) {
  const numero = evento.payload.issue.number;
  if (evento.payload.issue.pull_request) {
    const motivo = motivoForaDaEsteira(pr, config);
    if (motivo) return ignorar(motivo, { pr: Number.isInteger(pr?.number) ? pr.number : null });
    return ajusteNoTopo({ onde: 'pr', pr, issue: numeroDaBranch(pr.head.ref), comentario, base: { pr: pr.number } });
  }
  // Pela issue: aberta e em esteira:pr-aberto, e o PR é o único PR da esteira aberto para ela. Nenhum, ou mais de um,
  // não roda, com o motivo (unicoPrDaEsteira, do lib).
  const base = { issue: numero };
  if (!issueDaApi) return ignorar('issue não encontrada', base);
  if (issueDaApi.pull_request) return ignorar('é um PR, não uma issue', base);
  if (issueDaApi.state !== 'open') return ignorar('issue fechada', base);
  if (!nomesLabels(issueDaApi.labels).includes(ESTADO_PR_ABERTO)) return ignorar(`a issue não está em ${ESTADO_PR_ABERTO}`, base);
  const escolha = unicoPrDaEsteira(prs, config, { issue: numero });
  if (!escolha.pr) return ignorar(escolha.motivo, base);
  return ajusteNoTopo({ onde: 'issue', pr: escolha.pr, issue: numero, comentario, base: { ...base, pr: escolha.pr.number } });
}

/** O PR da esteira já achado: confere o comentário do pedido e o topo do PR, e roda nesse topo. */
function ajusteNoTopo({ onde, pr, issue, comentario, base }) {
  const motivoComentario = motivoDoComentario(comentario);
  if (motivoComentario) return ignorar(motivoComentario, base);
  // O Claude trabalha no topo do PR que o portão leu: o job claude baixa este commit, nunca o nome da branch.
  if (!/^[0-9a-f]{40}$/.test(String(pr.head?.sha ?? ''))) return ignorar('o PR veio sem o commit do topo', base);
  return rodar('ajustar', { onde, pr: pr.number, branch: pr.head.ref, issue, sha: pr.head.sha });
}

/** prs: os PRs abertos da branch, crus (GET pulls?state=open&head=...). Só o único PR da esteira da branch conta. */
function decidirCorrigirCi({ evento, config, prs, topoAtual, comentarios }) {
  const wr = evento.payload?.workflow_run ?? {};
  const base = { branch: wr.head_branch ?? '' };
  if (!/^[0-9a-f]{40}$/.test(String(wr.head_sha ?? '')) || !Number.isSafeInteger(wr.id) || wr.id <= 0) {
    return ignorar('o evento da CI veio sem o commit ou sem o número do run', base);
  }
  const escolha = unicoPrDaEsteira(prs, config, { branch: wr.head_branch });
  if (!escolha.pr) return ignorar(escolha.motivo, base);
  Object.assign(base, { pr: escolha.pr.number, issue: escolha.issue });
  if (!topoAtual) return ignorar('a branch não existe mais', base);
  if (topoAtual !== wr.head_sha) return ignorar('há commit mais novo na branch; a próxima CI decide', base);
  if (TRAILER_CI.test(String(wr.head_commit?.message ?? ''))) {
    return ignorar('a CI falhou de novo depois da correção', { ...base, acao: 'avisar_de_novo' });
  }
  if (contarMarcadores(comentarios, 'ci', { acao: 'corrigi' }) >= MAX_CORRECOES_CI) {
    return ignorar('limite de correções automáticas neste PR', { ...base, acao: 'avisar_de_novo' });
  }
  return rodar('corrigir', { ...base, sha: wr.head_sha, runId: wr.id });
}

/**
 * A CI do evento (a do workflows: do chamador) precisa ser a do config (ci.workflow): se diferem, o run fica vermelho
 * com o motivo, antes de qualquer chamada à API. '' quando batem.
 */
export function divergenciaDaCi(workflowRun, config) {
  const nome = String(workflowRun?.name ?? '');
  const doConfig = String(config?.ci?.workflow ?? '');
  if (nome && nome === doConfig) return '';
  return `chamador e config divergem: o chamador ouve a CI ${nomeSeguro(nome)}, mas o ci.workflow do config é `
    + `${nomeSeguro(doConfig)}`;
}

/**
 * Decisão pura. Entradas:
 *  - modo: triagem | implementar | ajustar | corrigir-ci
 *  - evento: { nome: GITHUB_EVENT_NAME, payload }
 *  - config: o config v2 normalizado (config.mjs)
 *  - labels, comentarios: da issue (frescos da API)
 *  - ator: github.actor
 *  - disparador: GITHUB_TRIGGERING_ACTOR; botsDeEnvio (corrigir-ci): os bots de envio (veja filtroInicial)
 *  - issue (opcional): { numero, estado, ehPR }
 *  - pr (ajustar pelo PR): o PR cru da API (GET pulls/{n})
 *  - issueDaApi e prs (ajustar pela issue): a issue crua (GET issues/{n}) e os PRs abertos, crus
 *  - comentario (ajustar): o comentário do pedido, relido na API (null se não existe mais)
 *  - prs (corrigir-ci): os PRs abertos da branch, crus (GET pulls?state=open&head=...)
 *  - topoAtual (corrigir-ci): sha atual da branch
 * Saída: { rodar, issue, motivo, acao, rodada, ... }
 */
export function decidir(entrada) {
  const filtro = filtroInicial(entrada);
  if (filtro) return filtro;
  switch (entrada.modo) {
    case 'triagem': return decidirTriagem(entrada);
    case 'implementar': return decidirImplementar(entrada);
    case 'ajustar': return decidirAjustar(entrada);
    case 'corrigir-ci': return decidirCorrigirCi(entrada);
    default: return ignorar(`modo desconhecido: ${entrada.modo}`);
  }
}

/** Logins da config com uma permissão (ex.: "responder"), na ordem da config. */
export function pessoasCom(config, permissao) {
  return Object.entries(config?.pessoas ?? {})
    .filter(([, pessoa]) => Array.isArray(pessoa?.pode) && pessoa.pode.includes(permissao))
    .map(([login]) => login);
}

// ---------------------------------------------------------------------------
// Saídas que vêm do config
// ---------------------------------------------------------------------------

/**
 * Saídas do decidir que vêm do config v2, em texto, como chegam aos jobs. O config é validado de novo (a normalização
 * é idempotente), e um config inválido lança ErroDeConfig: nenhum valor sai fixo do código nem fica vazio.
 *  - base: branches.base; max_rodadas: rodadas_perguntas; config: o JSON normalizado, numa linha;
 *  - node: stack.node, o Node do alvo, que o job do Claude instala;
 *  - modelo: modelos.triagem na triagem e modelos.obra nas obras;
 *  - canal: aviso.canal, o canal da ação avisar;
 *  - app_id e app_slug: a App de envio (app.id e app.slug), que o job claude das obras usa para gerar o token do push.
 */
export function saidasDoConfig(config, modo) {
  if (!MODOS.includes(modo)) throw new Error(`modo desconhecido: ${String(modo).slice(0, 20)}`);
  const { erros, config: normal } = validarConfig(config);
  if (erros.length) throw new ErroDeConfig(erros);
  return {
    base: normal.branches.base,
    max_rodadas: String(normal.rodadas_perguntas),
    config: JSON.stringify(normal),
    node: normal.stack.node,
    modelo: modo === 'triagem' ? normal.modelos.triagem : normal.modelos.obra,
    canal: normal.aviso.canal,
    app_id: String(normal.app.id),
    app_slug: normal.app.slug,
  };
}

/** Os bots que enviam as obras: só o da App de envio do config (<slug>[bot]). O corrigir-ci confia no push deles. */
export function botsDeEnvioDoConfig(config) {
  return [`${config.app.slug}[bot]`];
}

/**
 * Teto de anotações ::error:: para uma config inválida, contando a frase final (que o rodarCli também imprime como
 * ::error::). O GitHub mostra até 10 anotações de erro por passo: com 9 erros e a frase, nenhuma some.
 */
export const MAX_ANOTACOES_CONFIG = 10;

/**
 * Config inválida no decidir (puro): o markdown do resumo da execução (resumoDosErros, até 50 erros), as anotações
 * dos primeiros erros e a frase fixa com que o passo falha.
 */
export function relatorioDeConfigInvalida(erros) {
  const lista = Array.isArray(erros) ? erros.map((erro) => String(erro)) : [];
  return {
    resumo: resumoDosErros(lista),
    anotacoes: lista.slice(0, MAX_ANOTACOES_CONFIG - 1).map((erro) => comandoAnotacao('error', `config inválida: ${erro}`)),
    mensagem: `config inválida (${lista.length} erro(s); veja o resumo da execução)`,
  };
}

// ---------------------------------------------------------------------------
// Contrato do chamador e credencial
// ---------------------------------------------------------------------------

/** Versão do contrato que os chamadores deste núcleo passam em `with: { chamador: '1' }`. */
export const CONTRATO = '1';

/** Os fluxos com um chamador no repositório alvo: os 4 modos do portão e a guarda da base. */
export const FLUXOS = Object.freeze([...MODOS, 'guarda']);

/** O nome fixo do chamador de um fluxo, em .github/workflows/ do repositório alvo. Fluxo desconhecido lança. */
export function arquivoDoChamador(fluxo) {
  if (!FLUXOS.includes(fluxo)) throw new Error(`fluxo desconhecido: ${String(fluxo).slice(0, 20)}`);
  return `esteira-${fluxo}.yml`;
}

/**
 * O que fazer quando o chamador não bate com o núcleo: copiar de novo os chamadores da versão do uses:. É o que
 * funciona hoje (não há comando de atualizar), e vale nos dois sentidos: chamador mais velho ou mais novo que o
 * núcleo. O documentos.test confere que o passo citado é o do INSTALAR que copia os chamadores.
 */
export const ATUALIZAR = 'copie de novo os 5 chamadores de modelos/chamadores/, da versão que está no uses: deles '
  + '(INSTALAR.md, passo 4)';

/**
 * Erros do contrato (lista vazia = ok), uma frase por causa, e a instrução de copiar de novo os chamadores
 * (ATUALIZAR) só quando isso resolve. O workflow_ref (<dono>/<repo>/<caminho>@<ref>) precisa ser o chamador de nome
 * fixo deste repositório (o dono/repo sem diferenciar maiúsculas, o caminho exato), rodando da branch padrão: isso
 * barra um chamador editado noutra branch (Run workflow) e o que roda de refs/pull/N/merge. Sem a branch padrão no
 * evento, falha fechada. Os nomes que vêm de fora passam por nomeSeguro.
 */
export function errosDoContrato({ modo, chamador, workflowRef, repositorio, base, padrao }) {
  const erros = [];
  if (chamador !== CONTRATO) {
    erros.push(`chamador e núcleo com contratos diferentes (chamador "${String(chamador ?? '').slice(0, 10)}", núcleo `
      + `"${CONTRATO}"): ${ATUALIZAR}`);
  }
  const arquivo = `.github/workflows/${arquivoDoChamador(modo)}`;
  const texto = typeof workflowRef === 'string' ? workflowRef : '';
  const arroba = texto.indexOf('@');
  const caminho = arroba === -1 ? texto : texto.slice(0, arroba);
  const ref = arroba === -1 ? '' : texto.slice(arroba + 1);
  const prefixo = `${repositorio}/`;
  const desteRepositorio = caminho.length > prefixo.length && caminho.slice(0, prefixo.length).toLowerCase() === prefixo.toLowerCase();
  if (!desteRepositorio || caminho.slice(prefixo.length) !== arquivo) {
    erros.push(`o chamador precisa ser o ${arquivo} deste repositório (veio ${caminho ? nomeSeguro(caminho) : 'nenhum'}): ${ATUALIZAR}`);
  } else if (ref !== `refs/heads/${base}`) {
    erros.push(`o chamador rodou de ${ref ? nomeSeguro(ref) : 'lugar nenhum'}; a esteira só roda pelo chamador da branch padrão `
      + `(${base}). No Run workflow, use a branch ${base}`);
  }
  if (typeof padrao !== 'string' || !padrao) {
    erros.push('o evento não trouxe a branch padrão do repositório');
  } else if (base !== padrao) {
    erros.push(`a branch base do config (${base}) não é a branch padrão do repositório (${nomeSeguro(padrao)})`);
  }
  return erros;
}

/**
 * Frase para o estado da credencial do Claude (ok, falta, quebra, espaco), ou '' quando está ok. O estado vem de uma
 * expressão do workflow, que olha o segredo sem nunca o mostrar; um estado desconhecido vale como falta e nunca é
 * repetido na frase.
 */
export function erroDaCredencial(estado) {
  if (estado === 'ok') return '';
  if (estado === 'quebra') return 'o segredo CLAUDE_CODE_OAUTH_TOKEN tem uma quebra de linha: cole o token de novo, sem o Enter do fim';
  if (estado === 'espaco') return 'o segredo CLAUDE_CODE_OAUTH_TOKEN tem espaço ou tabulação: cole só o token, sem espaços nem texto em volta';
  return 'falta o segredo CLAUDE_CODE_OAUTH_TOKEN (gere com claude setup-token e salve nos segredos do repositório)';
}

/**
 * Frase para o estado da chave da App de envio (ok, falta, formato), ou '' quando está ok. Só as obras usam a App: a
 * triagem nunca a pede. Um estado desconhecido vale como falta.
 */
export function erroDaChaveDaApp(estado) {
  if (estado === 'ok') return '';
  if (estado === 'formato') {
    return 'o segredo ESTEIRA_APP_PRIVATE_KEY não parece uma chave privada: cole o arquivo .pem da App inteiro, da primeira à última linha';
  }
  return 'falta o segredo ESTEIRA_APP_PRIVATE_KEY (a chave privada da App de envio, que faz o push das obras)';
}

/** Os erros de credencial de um modo, na ordem: o Claude e, nas obras, a chave da App. */
export function errosDeCredencial({ modo, claude, app }) {
  const erros = [erroDaCredencial(claude)];
  if (MODOS_OBRA.includes(modo)) erros.push(erroDaChaveDaApp(app));
  return erros.filter(Boolean);
}

/**
 * Tudo o que impede rodar, de uma vez, para a pessoa consertar numa ida só: contrato do chamador, credencial e, nos
 * MODOS_COM_ALVO, o repositório alvo em `cwd`. O alvo lê o HEAD uma vez só, e esse mesmo commit vira a saída sha.
 * env: CHAMADOR, WORKFLOW_REF, CREDENCIAL e CHAVE_APP. `conferir` existe para o teste.
 * Devolve { erros, sha ('' fora dos MODOS_COM_ALVO), problemas (do alvo) }.
 */
export function errosAntesDeRodar({ modo, env, config, repositorio, padrao, cwd, conferir = conferirAlvo }) {
  const erros = errosDoContrato({
    modo, chamador: env.CHAMADOR, workflowRef: env.WORKFLOW_REF, repositorio, base: config.branches.base, padrao,
  });
  erros.push(...errosDeCredencial({ modo, claude: env.CREDENCIAL, app: env.CHAVE_APP }));
  if (!MODOS_COM_ALVO.includes(modo)) return { erros, sha: '', problemas: [] };
  let conferido;
  try {
    conferido = conferir({ cwd });
  } catch (erro) {
    // Falha fechada, junto com os outros erros.
    erros.push(`não consegui conferir o repositório (${truncar(String(erro?.message ?? erro), 200)})`);
    return { erros, sha: '', problemas: [] };
  }
  const { head, problemas } = conferido;
  const motivo = motivoDoAlvo(problemas);
  if (motivo) erros.push(motivo);
  return { erros, sha: head, problemas };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

/**
 * Fail-closed: obra só acorda o Claude com a base do config (branches.base) protegida por ruleset: PR com 1 aprovação
 * de code owner, aprovação velha descartada, os checks de ci.checks e sem force push (regrasFaltandoNaBase). O que
 * falta vai na mensagem de erro. opcoes vai para o gh (os testes passam um fetch falso).
 */
export async function exigirBaseProtegida(base, checks, opcoes = {}) {
  if (typeof base !== 'string' || !REGEX_BASE.test(base)) {
    throw new Error('exigirBaseProtegida: base inválida (precisa ser o branches.base do config)');
  }
  const caminho = base.split('/').map(encodeURIComponent).join('/');
  const regras = await gh('GET', `${caminhoRepo()}/rules/branches/${caminho}`, undefined, opcoes);
  const faltando = regrasFaltandoNaBase(regras, checks);
  if (faltando.length) {
    throw new Error(`a base ${base} não está protegida por ruleset (falta: ${faltando.join(', ')}). `
      + 'A esteira não acorda o Claude com escrita sem isso: a base precisa de PR obrigatório com 1 aprovação de code '
      + 'owner, aprovação velha descartada a cada push, os checks de ci.checks do config e bloqueio de force push.');
  }
}

async function contextoDaIssue(numero) {
  const issue = await gh('GET', `${caminhoRepo()}/issues/${numero}`);
  const comentarios = await paginar(`${caminhoRepo()}/issues/${numero}/comments`);
  return {
    issue: { numero, estado: issue.state, ehPR: Boolean(issue.pull_request), titulo: issue.title },
    labels: issue.labels,
    comentarios,
  };
}

function resumirPR(pr) {
  return {
    numero: pr.number,
    estado: pr.state,
    branch: pr.head?.ref ?? '',
    mesmoRepo: Boolean(pr.head?.repo?.full_name) && pr.head.repo.full_name === pr.base?.repo?.full_name,
    corpo: pr.body ?? '',
    titulo: pr.title ?? '',
    url: pr.html_url ?? '',
  };
}

async function tituloDaIssue(numero, opcoes) {
  try {
    return (await gh('GET', `${caminhoRepo()}/issues/${numero}`, undefined, opcoes)).title;
  } catch (erro) {
    if (erro.status === 404) return null;
    throw erro;
  }
}

/**
 * A issue do pedido de ajuste feito na issue, como está agora (número já conferido no filtro); null se ela não existe
 * mais (404, ou 410 da issue apagada): o portão ignora, com o motivo, como uma issue fechada.
 */
async function lerIssue(numero) {
  try {
    return await gh('GET', `${caminhoRepo()}/issues/${numero}`);
  } catch (erro) {
    if (erro.status === 404 || erro.status === 410) return null;
    throw erro;
  }
}

/** O comentário do pedido de ajuste, como está agora (id já conferido no filtro); null se foi apagado. */
async function lerComentario(id) {
  try {
    return await gh('GET', `${caminhoRepo()}/issues/comments/${id}`);
  } catch (erro) {
    if (erro.status === 404) return null;
    throw erro;
  }
}

/**
 * 1ª linha dos avisos de um PR já lido (resumirPR), com o repositório: a da issue do "Closes #n" quando ela existe,
 * senão a do PR. Mesma regra do linhaDoPR do lib. opcoes vai para o gh (os testes passam um fetch falso).
 */
export async function linhaPara(pr, opcoes = {}) {
  const issue = extrairCloses(pr.corpo);
  const titulo = issue ? await tituloDaIssue(issue, opcoes) : null;
  return issue && titulo !== null ? linhaAviso(repo(), issue, titulo) : linhaAvisoPR(repo(), pr.numero, pr.titulo);
}

/**
 * O config do arquivo da branch padrão. Inválido: grava o resumo da execução, imprime as anotações e falha com a frase
 * fixa, antes de qualquer saída.
 */
function lerConfigDoDecidir() {
  try {
    return lerConfigDoArquivo();
  } catch (erro) {
    if (!(erro instanceof ErroDeConfig)) throw erro;
    const relatorio = relatorioDeConfigInvalida(erro.erros);
    anexarResumo(relatorio.resumo);
    for (const anotacao of relatorio.anotacoes) console.error(anotacao);
    throw new Error(relatorio.mensagem);
  }
}

async function main() {
  const modo = process.argv[2];
  if (!MODOS.includes(modo)) throw new Error(`uso: node autorizar.mjs ${MODOS.join('|')}`);
  // O freio vem antes de tudo: com ele ligado, nada é lido e nada roda (desenho 2.1).
  if (freioLigado(process.env[FREIO])) {
    console.log(linhaDaDecisao(modo, ignorar(MOTIVO_FREIO)));
    escreverSaida('rodar', 'false');
    escreverSaida('acao', 'ignorar');
    escreverSaida('motivo', MOTIVO_FREIO);
    return;
  }
  // O config vem antes do evento e da API: config inválida falha aqui, sem saída nenhuma.
  const config = lerConfigDoDecidir();
  const doConfig = saidasDoConfig(config, modo);
  const evento = { nome: process.env.GITHUB_EVENT_NAME, payload: lerEvento() };
  const ator = process.env.GITHUB_ACTOR || evento.payload.sender?.login;
  // Num Re-run, quem clicou (o ator continua o do evento): a reexecução é conferida antes da API.
  const disparador = process.env.GITHUB_TRIGGERING_ACTOR;
  const saidas = { titulo: '', linha: '' };

  const botsDeEnvio = botsDeEnvioDoConfig(config);
  let resultado = filtroInicial({ modo, evento, config, ator, disparador, botsDeEnvio });
  if (!resultado) {
    // Só agora (pessoa autorizada) busca o estado fresco na API.
    if (modo === 'triagem' || modo === 'implementar') {
      const numero = numeroDoEvento(evento);
      const contexto = await contextoDaIssue(numero);
      resultado = decidir({ modo, evento, config, ator, disparador, ...contexto });
      saidas.titulo = contexto.issue.titulo ?? '';
      saidas.linha = linhaAviso(repo(), numero, saidas.titulo);
    } else if (modo === 'ajustar') {
      // O filtro garante um issue_comment com os dois números válidos. O comentário é relido agora (apagado ou editado
      // depois do evento, não roda).
      const numero = evento.payload.issue.number;
      if (evento.payload.issue.pull_request) {
        const pr = await gh('GET', `${caminhoRepo()}/pulls/${numero}`);
        const comentario = await lerComentario(evento.payload.comment.id);
        resultado = decidir({ modo, evento, config, ator, disparador, pr, comentario });
        if (resultado.rodar) saidas.linha = await linhaPara(resumirPR(pr));
      } else {
        // Pela issue: os PRs abertos só são listados quando a issue pode ter o PR da esteira (aberta, em pr-aberto).
        const issueDaApi = await lerIssue(numero);
        const comentario = await lerComentario(evento.payload.comment.id);
        const podeTerPr = issueDaApi?.state === 'open' && nomesLabels(issueDaApi.labels).includes(ESTADO_PR_ABERTO);
        const prs = podeTerPr ? await paginar(`${caminhoRepo()}/pulls?state=open`) : [];
        resultado = decidir({ modo, evento, config, ator, disparador, issueDaApi, prs, comentario });
        if (resultado.rodar) saidas.linha = linhaAviso(repo(), numero, issueDaApi.title);
      }
    } else {
      const wr = evento.payload.workflow_run;
      const divergencia = divergenciaDaCi(wr, config);
      if (divergencia) throw new Error(divergencia);
      const dono = repo().split('/')[0];
      const abertos = await gh('GET', `${caminhoRepo()}/pulls?state=open&head=${encodeURIComponent(`${dono}:${wr.head_branch}`)}`);
      const escolhido = unicoPrDaEsteira(abertos, config, { branch: wr.head_branch }).pr;
      const pr = escolhido ? resumirPR(escolhido) : null;
      let topoAtual = null;
      let comentarios = [];
      if (pr) {
        const caminhoBranch = String(wr.head_branch).split('/').map(encodeURIComponent).join('/');
        const refs = await gh('GET', `${caminhoRepo()}/git/matching-refs/heads/${caminhoBranch}`);
        topoAtual = (refs ?? []).find((r) => r.ref === `refs/heads/${wr.head_branch}`)?.object?.sha ?? null;
        comentarios = await paginar(`${caminhoRepo()}/issues/${pr.numero}/comments`);
      }
      resultado = decidir({ modo, evento, config, ator, disparador, botsDeEnvio, prs: abertos, topoAtual, comentarios });
      if (pr && (resultado.rodar || resultado.acao === 'avisar_de_novo')) saidas.linha = await linhaPara(pr);
    }
  }

  let sha = '';
  if (resultado.rodar) {
    const antes = errosAntesDeRodar({
      modo,
      env: process.env,
      config,
      repositorio: repo(),
      padrao: evento.payload.repository?.default_branch,
      cwd: process.cwd(),
    });
    if (antes.problemas.length) anexarResumo(resumoDoAlvo(antes.problemas));
    if (antes.erros.length) throw new Error(antes.erros.join(' · '));
    sha = antes.sha || resultado.sha || '';
  }
  if (resultado.rodar && MODOS_OBRA.includes(modo)) await exigirBaseProtegida(config.branches.base, config.ci.checks);

  console.log(linhaDaDecisao(modo, resultado));
  escreverSaida('rodar', resultado.rodar ? 'true' : 'false');
  escreverSaida('issue', resultado.issue ?? '');
  escreverSaida('motivo', resultado.motivo ?? '');
  escreverSaida('acao', resultado.acao ?? '');
  escreverSaida('rodada', resultado.rodada ?? '');
  escreverSaida('pr', resultado.pr ?? '');
  // ajustar: onde o pedido foi feito (pr ou issue), onde o resultado e a pausa são comentados.
  escreverSaida('onde', resultado.onde ?? '');
  escreverSaida('branch', resultado.branch ?? '');
  // O ajustar passa esta lista ao include_comments_by_actor: só comentários dessas pessoas entram no prompt.
  escreverSaida('pessoas_responder', pessoasCom(config, 'responder').join(','));
  for (const [nome, valor] of Object.entries(saidas)) escreverSaida(nome, valor);
  // O job claude baixa exatamente o commit que este portão conferiu (o topo da base, aqui, ou o topo do PR em que a CI
  // falhou), nunca um nome de branch.
  escreverSaida('sha', sha);
  // corrigir-ci: o run da CI que falhou, de onde o preparo do Claude baixa o log.
  escreverSaida('run_id', resultado.runId ?? '');
  // base, max_rodadas, config, node, modelo e canal: todos do config (nada fixo no código).
  for (const [nome, valor] of Object.entries(doConfig)) escreverSaida(nome, valor);
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
