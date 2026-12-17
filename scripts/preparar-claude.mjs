// Job claude, antes do isolamento. Só código do núcleo: confere que o checkout é o commit que o decidir conferiu,
// grava o contexto em .esteira/saida/ e monta o pedido ao Claude (montar-args). Nunca derruba o passo: devolve
// pronto=true, ou pronto=false com o motivo, e o concluir pausa com ele.
//
// O passo existe porque, fora de contexto de PR, o action não restaura .claude/ nem .mcp.json da base: um push entre
// o decidir e este job executaria ganchos e servidores MCP da branch fora do isolamento. Por isso o checkout é pelo
// SHA, nunca pelo nome da branch.
//
// O freio e a reexecução por quem não é o titular são conferidos de novo aqui: no "Re-run failed jobs" o GitHub não roda
// o decidir outra vez e reaproveita as saídas dele.
//
// CLI: node preparar-claude.mjs triagem
//   env: ESTEIRA_DESLIGADA (o freio), ESTEIRA_CONFIG, SHA, ISSUE, RODADA, MODELO, NUCLEO, RUNNER_TEMP, GITHUB_TOKEN
//        (leitura), GITHUB_ACTOR e GITHUB_TRIGGERING_ACTOR (do runner)
//   saídas: pronto, motivo, prompt, claude_args

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { lerConfig } from './config.mjs';
import { gravarContextoDaIssue } from './contexto.mjs';
import {
  ehExecucaoDireta, escreverSaida, freioLigado, inteiroPositivo, MOTIVO_FREIO, motivoDaReexecucao, rodarCli, truncar,
} from './lib.mjs';
import { montarArgs } from './montar-args.mjs';

export const PASTA_SAIDA = '.esteira/saida';

/** git sem fsmonitor e sem hooks (o checkout é recente, mas nada aqui confia no .git). */
function git(args) {
  return execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/** Motivo quando o checkout não é o commit esperado (ou '' quando é). */
export function motivoDoCheckout(head, sha) {
  if (!/^[0-9a-f]{40}$/.test(String(sha ?? ''))) return 'o decidir não informou o commit a baixar';
  if (head !== sha) return 'o checkout não é o commit que o portão conferiu; a próxima rodada decide';
  return '';
}

async function preparar(fluxo, env) {
  if (fluxo !== 'triagem') throw new Error(`fluxo ainda não suportado: ${fluxo}`);
  // O freio antes de tudo, como no decidir.
  if (freioLigado(env.ESTEIRA_DESLIGADA)) return { pronto: false, motivo: MOTIVO_FREIO };
  const motivoCheckout = motivoDoCheckout(git(['rev-parse', 'HEAD']), env.SHA);
  if (motivoCheckout) return { pronto: false, motivo: motivoCheckout };

  const config = lerConfig(env);
  const reexecucao = motivoDaReexecucao({ config, ator: env.GITHUB_ACTOR, disparador: env.GITHUB_TRIGGERING_ACTOR });
  if (reexecucao) return { pronto: false, motivo: reexecucao };
  mkdirSync(PASTA_SAIDA, { recursive: true });
  copyFileSync(join(env.NUCLEO, 'runtime', 'contrato-especialista.md'), join(PASTA_SAIDA, 'contrato-especialista.md'));

  const issue = inteiroPositivo(env.ISSUE, 'ISSUE');
  await gravarContextoDaIssue({ numero: issue, destino: join(PASTA_SAIDA, 'issue.md'), config });

  const { prompt, claudeArgs } = montarArgs({
    fluxo,
    config,
    nucleo: env.NUCLEO,
    runnerTemp: env.RUNNER_TEMP,
    modelo: env.MODELO,
    dados: { issue, rodada: inteiroPositivo(env.RODADA, 'RODADA'), max: config.rodadas_perguntas },
  });
  return { pronto: true, motivo: '', prompt, claudeArgs };
}

async function main() {
  const fluxo = process.argv[2];
  let r;
  try {
    r = await preparar(fluxo, process.env);
  } catch (erro) {
    r = { pronto: false, motivo: `não consegui preparar o pedido ao Claude (${truncar(String(erro?.message ?? erro), 200)})` };
  }
  console.log(r.pronto ? 'pedido ao Claude pronto' : `não preparado: ${r.motivo}`);
  escreverSaida('pronto', r.pronto ? 'true' : 'false');
  escreverSaida('motivo', r.motivo);
  escreverSaida('prompt', r.prompt ?? '');
  escreverSaida('claude_args', r.claudeArgs ?? '');
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
