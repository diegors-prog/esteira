// Portão da esteira: decide se um evento deve acordar o Claude. Roda ANTES de qualquer segredo.
// Repo público: quem não está na config é ignorado sem resposta na issue. Bot e marcador da esteira saem cedo
// (anti-loop). Quando não roda, o motivo vira anotação do run: o log do job exige login, a anotação não.
//
// CLI: node autorizar.mjs triagem|implementar|ajustar|corrigir-ci
// Saídas: rodar, issue, motivo, acao, rodada, max_rodadas, titulo, linha, pr, branch, base, pessoas_responder
// Obras (implementar, ajustar, corrigir-ci): antes de dizer "rodar", confere que a main tem ruleset com PR
// obrigatório e sem force push. Sem isso o CLI FALHA (fail-closed, erro visível no Actions).

import { execFileSync } from 'node:child_process';
import {
  caminhoRepo,
  comandoAnotacao,
  contarMarcadores,
  ehBot,
  ehComando,
  ehExecucaoDireta,
  escreverSaida,
  extrairCloses,
  gh,
  lerConfigDoArquivo,
  lerEvento,
  linhaAviso,
  linhaAvisoPR,
  nomesLabels,
  paginar,
  pode,
  regrasFaltandoNaMain,
  repo,
  rodarCli,
  ultimaPausa,
} from './lib.mjs';

export const MODOS = Object.freeze(['triagem', 'implementar', 'ajustar', 'corrigir-ci']);
/** Quem dispara o implementar ao desbloquear (GITHUB_TOKEN do job desbloquear). */
export const BOT_DISPATCH = 'github-actions[bot]';
/** Quem faz push nas branches da esteira (app do Claude). */
export const BOTS_CI = Object.freeze(['claude[bot]']);
export const PREFIXOS_BRANCH = Object.freeze(['feature/', 'fix/']);
/** Teto de correções automáticas de CI por PR (cinto de segurança além do trailer). */
export const MAX_CORRECOES_CI = 3;
export const TRAILER_CI = /^Esteira-Correcao:\s*ci\s*$/im;
/** Modos que acordam um Claude com escrita no repositório. */
export const MODOS_OBRA = Object.freeze(['implementar', 'ajustar', 'corrigir-ci']);

const ESTADOS_DE_OBRA = ['esteira:implementando', 'esteira:pr-aberto', 'esteira:bloqueada'];

function ignorar(motivo, extra = {}) {
  return { rodar: false, issue: null, motivo, acao: 'ignorar', rodada: null, ...extra };
}

function rodar(acao, extra = {}) {
  return { rodar: true, issue: null, motivo: '', acao, rodada: null, ...extra };
}

function temMarcadorBot(texto) {
  return String(texto ?? '').includes('<!-- esteira:bot');
}

function branchDaEsteira(branch) {
  return typeof branch === 'string' && PREFIXOS_BRANCH.some((p) => branch.startsWith(p));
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
 * Filtro barato (sem API): tipo de evento, anti-loop e pessoa autorizada.
 * Devolve null quando passa, ou o resultado "ignorar".
 */
export function filtroInicial({ modo, evento, config, ator }) {
  const nome = evento?.nome;
  const p = evento?.payload ?? {};

  if (modo === 'triagem' || modo === 'implementar') {
    const permissaoComentario = modo === 'triagem' ? 'responder' : 'aprovar';
    if (nome === 'issues') {
      if (modo !== 'triagem') return ignorar('evento de issue não é deste modo');
      if (p.action !== 'labeled') return ignorar('ação de issue não tratada');
      if (p.label?.name !== 'esteira:ideia') return ignorar('label não é esteira:ideia');
      if (ehBot(p.sender)) return ignorar('autor é bot');
      if (!pode(config, p.sender?.login, 'pedir')) return ignorar('pessoa não autorizada');
      return null;
    }
    if (nome === 'issue_comment') {
      if (p.action !== 'created') return ignorar('ação de comentário não tratada');
      if (p.issue?.pull_request) return ignorar('comentário em PR');
      if (ehBot(p.comment?.user)) return ignorar('autor é bot');
      if (temMarcadorBot(p.comment?.body)) return ignorar('comentário da esteira');
      if (!pode(config, p.comment?.user?.login, permissaoComentario)) return ignorar('pessoa não autorizada');
      return null;
    }
    if (nome === 'workflow_dispatch') {
      if (!numeroDoEvento(evento)) return ignorar('input issue inválido');
      const login = ator ?? p.sender?.login;
      if (modo === 'implementar' && login === BOT_DISPATCH) return null;
      if (!pode(config, login, modo === 'triagem' ? 'pedir' : 'aprovar')) return ignorar('pessoa não autorizada');
      return null;
    }
    return ignorar(`evento não tratado: ${nome}`);
  }

  if (modo === 'ajustar') {
    if (nome !== 'issue_comment' && nome !== 'pull_request_review_comment') return ignorar(`evento não tratado: ${nome}`);
    if (p.action !== 'created') return ignorar('ação de comentário não tratada');
    if (nome === 'issue_comment' && !p.issue?.pull_request) return ignorar('comentário não é em PR');
    if (ehBot(p.comment?.user)) return ignorar('autor é bot');
    if (temMarcadorBot(p.comment?.body)) return ignorar('comentário da esteira');
    if (!String(p.comment?.body ?? '').includes('@claude')) return ignorar('sem @claude');
    if (!pode(config, p.comment?.user?.login, 'responder')) return ignorar('pessoa não autorizada');
    return null;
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
    if (!branchDaEsteira(wr.head_branch)) return ignorar('branch não é feature/ nem fix/');
    const login = wr.actor?.login ?? ator;
    const ehBotCi = BOTS_CI.some((b) => b.toLowerCase() === String(login ?? '').toLowerCase());
    if (!ehBotCi && !pode(config, login, 'aprovar')) return ignorar('push de pessoa não autorizada');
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

function decidirAjustar({ pr }) {
  if (!pr?.numero) return ignorar('PR não encontrado');
  const base = { pr: pr.numero, branch: pr.branch ?? '', issue: extrairCloses(pr.corpo) };
  if (pr.estado !== 'open') return ignorar('PR não está aberto', base);
  if (!pr.mesmoRepo) return ignorar('PR de fork', base);
  if (!branchDaEsteira(pr.branch)) return ignorar('branch não é feature/ nem fix/', base);
  return rodar('ajustar', base);
}

function decidirCorrigirCi({ evento, pr, topoAtual, comentarios }) {
  const wr = evento.payload?.workflow_run ?? {};
  const base = { branch: wr.head_branch ?? '' };
  if (!pr?.numero) return ignorar('sem PR aberto para a branch', base);
  Object.assign(base, { pr: pr.numero, issue: extrairCloses(pr.corpo) });
  if (!topoAtual) return ignorar('a branch não existe mais', base);
  if (topoAtual !== wr.head_sha) return ignorar('há commit mais novo na branch; a próxima CI decide', base);
  if (TRAILER_CI.test(String(wr.head_commit?.message ?? ''))) {
    return ignorar('a CI falhou de novo depois da correção', { ...base, acao: 'avisar_de_novo' });
  }
  if (contarMarcadores(comentarios, 'ci', { acao: 'corrigi' }) >= MAX_CORRECOES_CI) {
    return ignorar('limite de correções automáticas neste PR', { ...base, acao: 'avisar_de_novo' });
  }
  return rodar('corrigir', base);
}

/**
 * Decisão pura. Entradas:
 *  - modo: triagem | implementar | ajustar | corrigir-ci
 *  - evento: { nome: GITHUB_EVENT_NAME, payload }
 *  - config: .esteira/config.json
 *  - labels, comentarios: da issue (frescos da API)
 *  - ator: github.actor
 *  - issue (opcional): { numero, estado, ehPR }
 *  - pr (ajustar/corrigir-ci): { numero, estado, branch, mesmoRepo, corpo }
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
// Contrato do chamador e credencial
// ---------------------------------------------------------------------------

/** Versão do contrato que os chamadores deste núcleo passam em `with: { chamador: '1' }`. */
export const CONTRATO = '1';

const ATUALIZAR = 'rode /esteira:atualizar';

/**
 * Erros do contrato (lista vazia = ok). O workflow_ref do chamador precisa ser o arquivo de nome fixo, na branch
 * padrão: isso barra um chamador editado noutra branch (workflow_dispatch) e o pull_request_review_comment, que roda
 * de refs/pull/N/merge.
 */
export function errosDoContrato({ modo, chamador, workflowRef, repositorio, base, padrao }) {
  const erros = [];
  if (chamador !== CONTRATO) {
    erros.push(`chamador desatualizado (contrato "${String(chamador ?? '').slice(0, 10)}", este núcleo usa "${CONTRATO}"): ${ATUALIZAR}`);
  }
  const esperado = `${repositorio}/.github/workflows/esteira-${modo}.yml@refs/heads/${base}`;
  if (workflowRef !== esperado) {
    erros.push(`chamador com nome errado ou fora da branch padrão (esperava ${esperado}): ${ATUALIZAR}`);
  }
  if (padrao && base !== padrao) {
    erros.push(`a branch base do config (${base}) não é a branch padrão do repositório (${padrao})`);
  }
  return erros;
}

/** Frase para o estado da credencial do Claude (ok, falta, quebra), ou '' quando está ok. */
export function erroDaCredencial(estado) {
  if (estado === 'ok') return '';
  if (estado === 'quebra') return 'o segredo CLAUDE_CODE_OAUTH_TOKEN tem uma quebra de linha: cole o token de novo, sem o Enter do fim';
  return 'falta o segredo CLAUDE_CODE_OAUTH_TOKEN (gere com claude setup-token e salve nos segredos do repositório)';
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

/** Fail-closed: obra só acorda o Claude com a main protegida por ruleset (PR com 1 aprovação de code owner,
 * aprovação velha descartada, checks testes/actionlint, sem force push). Ver regrasFaltandoNaMain. */
async function exigirMainProtegida(branch) {
  const caminho = branch.split('/').map(encodeURIComponent).join('/');
  const regras = await gh('GET', `${caminhoRepo()}/rules/branches/${caminho}`);
  const faltando = regrasFaltandoNaMain(regras);
  if (faltando.length) {
    throw new Error(`a ${branch} não está protegida por ruleset (falta: ${faltando.join(', ')}). `
      + 'A esteira não acorda o Claude com escrita sem isso. Veja o README, Configuração, passo 4.');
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

async function tituloDaIssue(numero) {
  try {
    return (await gh('GET', `${caminhoRepo()}/issues/${numero}`)).title;
  } catch (erro) {
    if (erro.status === 404) return null;
    throw erro;
  }
}

async function linhaPara(pr) {
  const issue = extrairCloses(pr.corpo);
  const titulo = issue ? await tituloDaIssue(issue) : null;
  return issue && titulo !== null ? linhaAviso(issue, titulo) : linhaAvisoPR(pr.numero, pr.titulo);
}

async function main() {
  const modo = process.argv[2];
  if (!MODOS.includes(modo)) throw new Error(`uso: node autorizar.mjs ${MODOS.join('|')}`);
  const config = lerConfigDoArquivo();
  const evento = { nome: process.env.GITHUB_EVENT_NAME, payload: lerEvento() };
  const ator = process.env.GITHUB_ACTOR || evento.payload.sender?.login;
  const saidas = { titulo: '', linha: '' };

  let resultado = filtroInicial({ modo, evento, config, ator });
  if (!resultado) {
    // Só agora (pessoa autorizada) busca o estado fresco na API.
    if (modo === 'triagem' || modo === 'implementar') {
      const numero = numeroDoEvento(evento);
      const contexto = await contextoDaIssue(numero);
      resultado = decidir({ modo, evento, config, ator, ...contexto });
      saidas.titulo = contexto.issue.titulo ?? '';
      saidas.linha = linhaAviso(numero, saidas.titulo);
    } else if (modo === 'ajustar') {
      const numeroPR = evento.payload.issue?.number ?? evento.payload.pull_request?.number;
      const pr = resumirPR(await gh('GET', `${caminhoRepo()}/pulls/${numeroPR}`));
      resultado = decidir({ modo, evento, config, ator, pr });
      if (resultado.rodar) saidas.linha = await linhaPara(pr);
    } else {
      const wr = evento.payload.workflow_run;
      const dono = repo().split('/')[0];
      const abertos = await gh('GET', `${caminhoRepo()}/pulls?state=open&head=${encodeURIComponent(`${dono}:${wr.head_branch}`)}`);
      const pr = Array.isArray(abertos) && abertos[0] ? resumirPR(abertos[0]) : null;
      let topoAtual = null;
      let comentarios = [];
      if (pr) {
        const caminhoBranch = String(wr.head_branch).split('/').map(encodeURIComponent).join('/');
        const refs = await gh('GET', `${caminhoRepo()}/git/matching-refs/heads/${caminhoBranch}`);
        topoAtual = (refs ?? []).find((r) => r.ref === `refs/heads/${wr.head_branch}`)?.object?.sha ?? null;
        comentarios = await paginar(`${caminhoRepo()}/issues/${pr.numero}/comments`);
      }
      resultado = decidir({ modo, evento, config, ator, pr, topoAtual, comentarios });
      if (pr && (resultado.rodar || resultado.acao === 'avisar_de_novo')) saidas.linha = await linhaPara(pr);
    }
  }

  if (resultado.rodar) {
    const erros = errosDoContrato({
      modo,
      chamador: process.env.CHAMADOR,
      workflowRef: process.env.WORKFLOW_REF,
      repositorio: repo(),
      base: config.branch_base,
      padrao: evento.payload.repository?.default_branch,
    });
    const credencial = erroDaCredencial(process.env.CREDENCIAL);
    if (credencial) erros.push(credencial);
    if (erros.length) throw new Error(erros.join(' · '));
  }
  if (resultado.rodar && MODOS_OBRA.includes(modo)) await exigirMainProtegida(config.branch_base);

  console.log(linhaDaDecisao(modo, resultado));
  escreverSaida('rodar', resultado.rodar ? 'true' : 'false');
  escreverSaida('issue', resultado.issue ?? '');
  escreverSaida('motivo', resultado.motivo ?? '');
  escreverSaida('acao', resultado.acao ?? '');
  escreverSaida('rodada', resultado.rodada ?? '');
  escreverSaida('max_rodadas', config.max_rodadas_perguntas);
  escreverSaida('pr', resultado.pr ?? '');
  escreverSaida('branch', resultado.branch ?? '');
  escreverSaida('base', config.branch_base);
  // O ajustar passa esta lista ao include_comments_by_actor: só comentários dessas pessoas entram no prompt.
  escreverSaida('pessoas_responder', pessoasCom(config, 'responder').join(','));
  for (const [nome, valor] of Object.entries(saidas)) escreverSaida(nome, valor);
  // O job claude baixa exatamente o commit que este portão conferiu (o topo da base, aqui), nunca um nome de branch.
  escreverSaida('sha', resultado.rodar && (modo === 'triagem' || modo === 'implementar') ? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() : '');
  escreverSaida('config', JSON.stringify(config));
  escreverSaida('node', '22');
  escreverSaida('modelo', modo === 'triagem' ? 'sonnet' : 'opus');
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
