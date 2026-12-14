// Guarda da main: todo commit que chega na main precisa pertencer a um PR mergeado.
// Se não pertencer: issue com label esteira:alerta + aviso. Só alerta; não reverte.
// CLI (evento push): node guarda-main.mjs  → saída: aviso (vazio quando está tudo certo)

import { setTimeout as esperar } from 'node:timers/promises';
import {
  LABEL_ALERTA,
  LINHA_MAIN,
  caminhoRepo,
  ehExecucaoDireta,
  escreverSaida,
  gh,
  lerEvento,
  marcadorBot,
  rodarCli,
  truncar,
  umaLinha,
  urlRun,
} from './lib.mjs';
import { garantirLabels } from './labels.mjs';
import { finalizarAviso } from './mensagens.mjs';

/** Commits sem PR mergeado na branch alvo. prsPorSha: Map sha → lista de PRs da API. */
export function commitsOrfaos(commits, prsPorSha, branch = 'main') {
  return commits.filter((c) => {
    const prs = prsPorSha.get(c.id) ?? [];
    return !prs.some((pr) => pr.merged_at && (!pr.base?.ref || pr.base.ref === branch));
  });
}

export function montarAlertaMain({ orfaos, forcado, quem, runUrl, urlIssue = '' }) {
  const lista = orfaos.slice(0, 20).map((c) => `- \`${String(c.id).slice(0, 7)}\` ${umaLinha(truncar(String(c.message ?? '').split('\n')[0], 100))}`);
  const titulo = forcado
    ? 'Push forçado na main'
    : `Push na main sem PR (${orfaos.length} commit${orfaos.length === 1 ? '' : 's'})`;
  const corpo = [
    marcadorBot('alerta'),
    `**${titulo}** por @${quem}.`,
    '',
    ...(lista.length ? ['Commits sem PR mergeado:', ...lista, ''] : []),
    orfaos.length > 20 ? `(+${orfaos.length - 20} commits)` : null,
    'A esteira só alerta; não reverte. Confira e, se preciso, reverta à mão.',
    'Dica: ligue a proteção de branch da main (grátis em repositório público).',
    runUrl ? `\n[Execução](${runUrl})` : null,
  ].filter((l) => l !== null).join('\n');
  const aviso = finalizarAviso([
    LINHA_MAIN,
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
  await garantirLabels([LABEL_ALERTA]);
  const rascunho = montarAlertaMain({ orfaos, forcado, quem, runUrl: urlRun() });
  const issue = await gh('POST', `${caminhoRepo()}/issues`, {
    title: rascunho.titulo,
    body: rascunho.corpo,
    labels: [LABEL_ALERTA.nome],
  });
  const { aviso } = montarAlertaMain({ orfaos, forcado, quem, runUrl: urlRun(), urlIssue: issue.html_url });
  console.log(`alerta aberto: ${issue.html_url}`);
  escreverSaida('aviso', aviso);
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
