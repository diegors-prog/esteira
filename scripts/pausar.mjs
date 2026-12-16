// Pausa depois de falha. Etapas da issue (triagem, implementar): label esteira:pausada + comentário
// tipo=pausa etapa=... ("tentar de novo" retoma a etapa certa). Etapas do PR (ajustar, corrigir-ci):
// só comentário no PR (a issue segue em esteira:pr-aberto; retoma com @claude).
// CLI: node pausar.mjs <n> <etapa> <motivo>  → saída: aviso (só depois que a pausa foi registrada)

import {
  caminhoRepo,
  ehExecucaoDireta,
  escreverSaida,
  gh,
  inteiroPositivo,
  linhaAviso,
  linhaDoPR,
  repo,
  rodarCli,
  trocarEstado,
  urlRun,
} from './lib.mjs';
import { ETAPAS_ISSUE, ETAPAS_PR, montarPausa } from './mensagens.mjs';

export const ETAPAS = Object.freeze([...ETAPAS_ISSUE, ...ETAPAS_PR]);

async function main() {
  const [valor, etapa, ...resto] = process.argv.slice(2);
  const numero = inteiroPositivo(valor, 'número');
  if (!ETAPAS.includes(etapa)) throw new Error(`etapa inválida: ${etapa} (use ${ETAPAS.join(', ')})`);
  const motivo = resto.join(' ').trim() || 'erro inesperado';
  const runUrl = urlRun();

  let linha;
  if (ETAPAS_ISSUE.includes(etapa)) {
    const issue = await gh('GET', `${caminhoRepo()}/issues/${numero}`);
    linha = linhaAviso(repo(), numero, issue.title);
    const { comentario, aviso } = montarPausa({ etapa, motivo, runUrl, linha });
    await trocarEstado(numero, 'esteira:pausada', { labelsAtuais: issue.labels });
    await gh('POST', `${caminhoRepo()}/issues/${numero}/comments`, { body: comentario });
    escreverSaida('aviso', aviso);
  } else {
    ({ linha } = await linhaDoPR(numero));
    const { comentario, aviso } = montarPausa({ etapa, motivo, runUrl, linha });
    await gh('POST', `${caminhoRepo()}/issues/${numero}/comments`, { body: comentario });
    escreverSaida('aviso', aviso);
  }
  console.log(`pausa registrada: #${numero} (${etapa}): ${motivo}`);
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
