// Guarda da base: todo commit que chega na base precisa pertencer a um PR mergeado nela.
// Se não pertencer: issue com label esteira:alerta + aviso. Só alerta; não reverte.
// A base é a branch do push (o workflow só chama a guarda no push na base); nada de nome fixo no código.
// CLI (evento push): node guarda-main.mjs  → saída: aviso (vazio quando está tudo certo)

import { setTimeout as esperar } from 'node:timers/promises';
import {
  LABEL_ALERTA,
  caminhoRepo,
  ehExecucaoDireta,
  escreverSaida,
  gh,
  lerEvento,
  linhaAvisoGuarda,
  marcadorBot,
  repo,
  rodarCli,
  truncar,
  umaLinha,
  urlRun,
} from './lib.mjs';
import { garantirLabels } from './labels.mjs';
import { finalizarAviso } from './mensagens.mjs';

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
  const lista = orfaos.slice(0, 20).map((c) => `- \`${String(c.id).slice(0, 7)}\` ${umaLinha(truncar(String(c.message ?? '').split('\n')[0], 100))}`);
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

async function prsDoCommit(sha) {
  return gh('GET', `${caminhoRepo()}/commits/${sha}/pulls`);
}

async function main() {
  const evento = lerEvento();
  const branch = String(evento.ref ?? '').replace(/^refs\/heads\//, '');
  if (/^0+$/.test(String(evento.before ?? ''))) {
    console.log('branch criada agora; nada a conferir');
    escreverSaida('aviso', '');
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
  await garantirLabels([LABEL_ALERTA]);
  const issue = await gh('POST', `${caminhoRepo()}/issues`, {
    title: rascunho.titulo,
    body: rascunho.corpo,
    labels: [LABEL_ALERTA.nome],
  });
  const { aviso } = montarAlertaMain({ ...dados, urlIssue: issue.html_url });
  console.log(`alerta aberto: ${issue.html_url}`);
  escreverSaida('aviso', aviso);
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
