// Pausa depois de falha. Etapas da issue (triagem, implementar): label esteira:pausada + comentário
// tipo=pausa etapa=... ("tentar de novo" retoma a etapa certa). Nessas duas etapas, se a issue já fechou, não escreve
// nada (nem label, nem comentário, nem aviso) e sai 0 com um notice: issue fechada não anda na esteira, e o fechamento
// tira o label de estado (desbloquear.mjs). Etapas do PR (ajustar, corrigir-ci):
// só comentário no PR (a issue segue em esteira:pr-aberto; retoma com @claude).
// O ajuste pedido na issue (env ONDE=issue) pausa na issue: <n> é a issue, só o comentário, e o label não muda. Com a
// issue fechada, ele comenta e grava o aviso do mesmo jeito.
// CLI: node pausar.mjs <n> <etapa> <motivo>  → saída: aviso (só depois que a pausa foi registrada)
//   env ONDE (só no ajustar): pr (o padrão, também vazio) ou issue.

import {
  caminhoRepo,
  comandoAnotacao,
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
  const onde = process.env.ONDE || 'pr';
  if (onde !== 'pr' && onde !== 'issue') throw new Error(`ONDE inválido: ${onde} (use pr ou issue)`);
  if (onde === 'issue' && etapa !== 'ajustar') throw new Error('ONDE=issue só vale para a etapa ajustar');
  const motivo = resto.join(' ').trim() || 'erro inesperado';
  const runUrl = urlRun();

  let linha;
  if (ETAPAS_ISSUE.includes(etapa)) {
    const issue = await gh('GET', `${caminhoRepo()}/issues/${numero}`);
    if (issue.state === 'closed') {
      console.log(comandoAnotacao('notice', `a #${numero} está fechada: não registrei a pausa nela (${motivo})`));
      return;
    }
    linha = linhaAviso(repo(), numero, issue.title);
    const { comentario, aviso } = montarPausa({ etapa, motivo, runUrl, linha });
    await trocarEstado(numero, 'esteira:pausada', { labelsAtuais: issue.labels });
    await gh('POST', `${caminhoRepo()}/issues/${numero}/comments`, { body: comentario });
    escreverSaida('aviso', aviso);
  } else if (onde === 'issue') {
    // O ajuste pedido na issue: a pausa fica na issue, que segue em esteira:pr-aberto (o próximo @claude, ali).
    const issue = await gh('GET', `${caminhoRepo()}/issues/${numero}`);
    linha = linhaAviso(repo(), numero, issue.title);
    const { comentario, aviso } = montarPausa({ etapa, motivo, runUrl, linha, onde });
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
