// Comentário + aviso do corrigir-CI.
// CLI (env PR, RUN_URL, HEAD_SHA, BRANCH):
//   node ci.mjs corrigi   → depois da tentativa do Claude (diz se houve commit novo)
//   node ci.mjs de-novo   → CI falhou de novo depois da correção: só avisa
// Saída: aviso

import {
  caminhoRepo,
  ehExecucaoDireta,
  escreverSaida,
  gh,
  inteiroPositivo,
  linhaDoPR,
  rodarCli,
} from './lib.mjs';
import { avisoCi, comentarioCi } from './mensagens.mjs';

async function main() {
  const acao = process.argv[2];
  if (acao !== 'corrigi' && acao !== 'de-novo') throw new Error('uso: node ci.mjs corrigi|de-novo');
  const pr = inteiroPositivo(process.env.PR, 'PR');
  const runUrl = String(process.env.RUN_URL ?? '');
  const { linha, pr: dadosPR } = await linhaDoPR(pr);

  let mudou = false;
  if (acao === 'corrigi') {
    // Fail-closed: só diz "tentei corrigir com commit" se o topo da branch realmente mudou.
    mudou = Boolean(dadosPR.head?.sha) && dadosPR.head.sha !== process.env.HEAD_SHA;
  }
  await gh('POST', `${caminhoRepo()}/issues/${pr}/comments`, { body: comentarioCi(acao, { runUrl, mudou }) });
  escreverSaida('aviso', avisoCi(acao, { linha, pr, urlPR: dadosPR.html_url, runUrl, mudou }));
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
