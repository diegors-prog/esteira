// Guarda da base: todo commit que chega na base precisa pertencer a um PR mergeado nela.
// Se não pertencer: issue com label esteira:alerta + aviso. Só alerta; não reverte.
// A base é a branch do push (o chamador só chama a guarda no push na base); nada de nome fixo no código.
//
// Sem decidir: com o freio ligado (env ESTEIRA_DESLIGADA), sai antes de tudo. Depois lê o .esteira/config.json do
// checkout (lerConfigDoArquivo): o canal do aviso sai dele, e a branch do push precisa ser a branches.base; se não
// for, o alerta é "chamador e config divergem", no lugar da conferência dos commits. Um config que não dá para ler não
// cala a guarda: ela confere os commits sem ele, só sem aviso (o canal fica vazio). Calar o alerta quebrando o config
// no mesmo push seria fácil demais.
// CLI (evento push): node guarda-main.mjs  → saídas: aviso (vazio quando está tudo certo), canal (o do config)

import { setTimeout as esperar } from 'node:timers/promises';
import { ErroDeConfig, lerConfigDoArquivo } from './config.mjs';
import {
  FREIO,
  LABEL_ALERTA,
  MOTIVO_FREIO,
  caminhoRepo,
  ehExecucaoDireta,
  escreverSaida,
  freioLigado,
  gh,
  lerEvento,
  linhaAvisoGuarda,
  marcadorBot,
  repo,
  rodarCli,
  truncar,
  urlRun,
} from './lib.mjs';
import { garantirLabels } from './labels.mjs';
import { finalizarAviso, linhaLivre } from './mensagens.mjs';

/**
 * Commits sem PR mergeado na base. prsPorSha: Map sha → lista de PRs da API. A base é obrigatória (sem padrão):
 * sem ela, lança.
 */
export function commitsOrfaos(commits, prsPorSha, base) {
  if (typeof base !== 'string' || !base) throw new Error('commitsOrfaos: falta a base (a branch do push)');
  return commits.filter((c) => {
    const prs = prsPorSha.get(c.id) ?? [];
    return !prs.some((pr) => pr.merged_at && (!pr.base?.ref || pr.base.ref === base));
  });
}

/**
 * Issue e aviso do alerta. repositorio (dono/repo) e base são obrigatórios: os dois vão na 1ª linha do aviso
 * (linhaAvisoGuarda, que lança com um deles inválido, antes de montar o resto) e a base vai também no texto.
 */
export function montarAlertaMain({ orfaos, forcado, quem, runUrl, urlIssue = '', repositorio, base }) {
  const primeira = linhaAvisoGuarda(repositorio, base);
  // A mensagem do commit é texto de fora: na issue, uma linha só, sem menção e sem palavra de fechamento (linhaLivre).
  const lista = orfaos.slice(0, 20).map((c) => `- \`${String(c.id).slice(0, 7)}\` ${linhaLivre(truncar(String(c.message ?? '').split('\n')[0], 100))}`);
  const titulo = forcado
    ? `Push forçado na ${base}`
    : `Push na ${base} sem PR (${orfaos.length} commit${orfaos.length === 1 ? '' : 's'})`;
  const corpo = [
    marcadorBot('alerta'),
    `**${titulo}** por @${quem}.`,
    '',
    ...(lista.length ? ['Commits sem PR mergeado:', ...lista, ''] : []),
    orfaos.length > 20 ? `(+${orfaos.length - 20} commits)` : null,
    'A esteira só alerta; não reverte. Confira e, se preciso, reverta à mão.',
    `Dica: ligue a proteção de branch da ${base} (grátis em repositório público).`,
    runUrl ? `\n[Execução](${runUrl})` : null,
  ].filter((l) => l !== null).join('\n');
  const aviso = finalizarAviso([
    primeira,
    `${titulo} (por ${quem}).`,
    lista.length ? `${orfaos.length} commit(s) fora de PR.` : null,
    urlIssue || null,
  ]);
  return { titulo, corpo, aviso };
}

/**
 * Issue e aviso de "chamador e config divergem": o push foi numa branch que não é a branches.base do config. Os dois
 * nomes são obrigatórios e passam pela regra da 1ª linha do aviso (linhaAvisoGuarda lança com um deles inválido,
 * antes de montar o resto).
 */
export function montarAlertaDivergencia({ branch, base, runUrl, urlIssue = '', repositorio }) {
  const primeira = linhaAvisoGuarda(repositorio, branch);
  linhaAvisoGuarda(repositorio, base);
  const titulo = `A guarda roda na ${branch}, mas a base do config é ${base}`;
  const corpo = [
    marcadorBot('alerta'),
    `**Chamador e config divergem.** O push foi na ${branch}, e o \`branches.base\` do \`.esteira/config.json\` é a ${base}.`,
    '',
    'A guarda não conferiu os commits deste push. Deixe os dois iguais: a branch do `push:` no '
      + '`.github/workflows/esteira-guarda.yml` e o `branches.base` do config.',
    runUrl ? `\n[Execução](${runUrl})` : null,
  ].filter((l) => l !== null).join('\n');
  const aviso = finalizarAviso([
    primeira,
    `Chamador e config divergem: a guarda roda na ${branch}, mas a base do config é ${base}.`,
    urlIssue || null,
  ]);
  return { titulo, corpo, aviso };
}

/** Abre a issue de alerta (label esteira:alerta) e devolve o endereço dela. */
async function abrirAlerta({ titulo, corpo }) {
  await garantirLabels([LABEL_ALERTA]);
  const issue = await gh('POST', `${caminhoRepo()}/issues`, { title: titulo, body: corpo, labels: [LABEL_ALERTA.nome] });
  console.log(`alerta aberto: ${issue.html_url}`);
  return issue.html_url;
}

/** O config do checkout, ou null quando ele não dá para ler (ausente ou inválido): a guarda segue sem ele. */
function configOuNada() {
  try {
    return lerConfigDoArquivo();
  } catch (erro) {
    if (!(erro instanceof ErroDeConfig)) throw erro;
    console.log('::warning::não consegui ler o .esteira/config.json; a guarda confere os commits sem ele e sem aviso');
    return null;
  }
}

async function prsDoCommit(sha) {
  return gh('GET', `${caminhoRepo()}/commits/${sha}/pulls`);
}

async function main() {
  // O freio vem antes de tudo: com ele ligado, nada é lido e nada é aberto.
  if (freioLigado(process.env[FREIO])) {
    console.log(`${MOTIVO_FREIO}: nada conferido`);
    escreverSaida('aviso', '');
    return;
  }
  const evento = lerEvento();
  const branch = String(evento.ref ?? '').replace(/^refs\/heads\//, '');
  if (/^0+$/.test(String(evento.before ?? ''))) {
    console.log('branch criada agora; nada a conferir');
    escreverSaida('aviso', '');
    return;
  }
  const config = configOuNada();
  escreverSaida('canal', config ? config.aviso.canal : '');
  if (config && branch !== config.branches.base) {
    const dados = { branch, base: config.branches.base, runUrl: urlRun(), repositorio: repo() };
    // Monta antes de escrever: um nome inválido lança aqui, sem label nem issue pela metade.
    const rascunho = montarAlertaDivergencia(dados);
    const urlIssue = await abrirAlerta(rascunho);
    escreverSaida('aviso', montarAlertaDivergencia({ ...dados, urlIssue }).aviso);
    return;
  }
  let commits = (evento.commits ?? []).map((c) => ({ id: c.id, message: c.message }));
  if (commits.length >= 20) {
    // O payload de push traz no máximo 20 commits: pega a lista completa pela comparação.
    const comparacao = await gh('GET', `${caminhoRepo()}/compare/${evento.before}...${evento.after}`);
    commits = (comparacao.commits ?? []).map((c) => ({ id: c.sha, message: c.commit?.message }));
  }

  const prsPorSha = new Map();
  for (const c of commits) prsPorSha.set(c.id, await prsDoCommit(c.id));
  let orfaos = commitsOrfaos(commits, prsPorSha, branch);
  if (orfaos.length) {
    // Logo depois do merge a associação commit→PR pode demorar: confere de novo uma vez.
    await esperar(15000);
    for (const c of orfaos) prsPorSha.set(c.id, await prsDoCommit(c.id));
    orfaos = commitsOrfaos(orfaos, prsPorSha, branch);
  }

  const forcado = Boolean(evento.forced);
  if (!orfaos.length && !forcado) {
    console.log(`${commits.length} commit(s) na ${branch}, todos de PR mergeado`);
    escreverSaida('aviso', '');
    return;
  }

  const quem = evento.sender?.login ?? evento.pusher?.name ?? 'desconhecido';
  const dados = { orfaos, forcado, quem, runUrl: urlRun(), repositorio: repo(), base: branch };
  // Monta antes de escrever: um repositório ou uma base inválida lança aqui, sem label nem issue pela metade.
  const rascunho = montarAlertaMain(dados);
  const urlIssue = await abrirAlerta(rascunho);
  escreverSaida('aviso', montarAlertaMain({ ...dados, urlIssue }).aviso);
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
