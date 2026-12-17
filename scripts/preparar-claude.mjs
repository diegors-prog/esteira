// Job claude, antes do isolamento. Só código do núcleo: confere que o checkout é o commit que o decidir conferiu,
// cria a branch da obra, reconfere o repositório nesse commit, grava o contexto em .esteira/saida/ e monta o pedido
// ao Claude (montar-args). Nunca derruba o passo: devolve pronto=true, ou pronto=false com o motivo, e o concluir
// pausa com ele.
//
// O passo existe porque, fora de contexto de PR, o action não restaura .claude/ nem .mcp.json da base: um push entre
// o decidir e este job executaria ganchos e servidores MCP da branch fora do isolamento. Por isso o checkout é pelo
// SHA, nunca pelo nome da branch, e a árvore baixada é conferida de novo (a mesma conferência do portão, no disco que
// o CLI vai ler).
//
// O freio e a reexecução por quem não é o titular são conferidos de novo aqui: no "Re-run failed jobs" o GitHub não roda
// o decidir outra vez e reaproveita as saídas dele.
//
// Ordem: fluxo → freio → checkout == SHA → config → reexecução → dados de entrada do fluxo → branch (só nas obras) →
// PR (só no ajustar e no corrigir-ci) → reconferência da árvore → contexto → montar-args. A branch: git switch -c no
// implementar (nova, saindo do topo da base); git switch -C no ajustar e no corrigir-ci (no topo do PR que o portão
// leu: o gancho só envia fast-forward). O PR: o checkout com o histórico inteiro e a base (fetch-depth: 0 no
// workflow), uma base de merge só com origin/<base> e nenhum caminho protegido em origin/<base>...HEAD; vem antes da
// árvore para que um .claude/ trazido pelo PR apareça como culpa da branch, e não da branch padrão.
//
// CLI: node preparar-claude.mjs <triagem|implementar|ajustar|corrigir-ci>
//   env de todos: ESTEIRA_DESLIGADA (o freio), ESTEIRA_CONFIG, SHA, MODELO, NUCLEO, RUNNER_TEMP, GITHUB_TOKEN (leitura),
//        GITHUB_ACTOR e GITHUB_TRIGGERING_ACTOR (do runner), GITHUB_STEP_SUMMARY (o resumo do alvo, quando barra)
//   triagem: ISSUE, RODADA · implementar: ISSUE, BRANCH, BASE, PROPOSTA_HASH · ajustar: ONDE, PR, ISSUE, BRANCH, BASE,
//   GITHUB_EVENT_PATH · corrigir-ci: PR, BRANCH, BASE, RUN_ID
//   saídas: pronto, motivo, prompt, claude_args

import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { conferirAlvo, motivoDoAlvo, resumoDoAlvo } from './alvo.mjs';
import { lerListaDeArquivos, motivoDasBases, motivoDaConferencia } from './caminhos.mjs';
import { lerConfig } from './config.mjs';
import { gravarContextoDaCi, gravarContextoDaIssue, gravarContextoDoAjuste } from './contexto.mjs';
import {
  arquivosProibidos, ehExecucaoDireta, escreverSaida, freioLigado, inteiroPositivo, MOTIVO_FREIO, motivoDaReexecucao,
  REGEX_BASE, REGEX_BRANCH_ESTEIRA, rodarCli, truncar,
} from './lib.mjs';
import { CONTEXTO, FLUXOS, FLUXOS_OBRA, montarArgs } from './montar-args.mjs';

export const PASTA_SAIDA = '.esteira/saida';

/** git sem fsmonitor e sem hooks (o checkout é recente, mas nada aqui confia no .git). */
function git(args) {
  return execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024,
  });
}

/** Motivo quando o checkout não é o commit esperado (ou '' quando é). */
export function motivoDoCheckout(head, sha) {
  if (!/^[0-9a-f]{40}$/.test(String(sha ?? ''))) return 'o decidir não informou o commit a baixar';
  if (head !== sha) return 'o checkout não é o commit que o portão conferiu; a próxima rodada decide';
  return '';
}

/**
 * A pasta do contexto: .esteira tem que ser uma pasta de verdade (ou não existir) e .esteira/saida não pode vir no
 * commit. Um link ali mandaria o contexto para outro lugar (uma pasta .claude, por exemplo). '' quando dá para gravar.
 */
export function motivoDaPastaDeSaida(raiz) {
  const tipo = (caminho) => {
    try {
      return lstatSync(caminho);
    } catch (erro) {
      if (erro?.code === 'ENOENT') return null;
      throw erro;
    }
  };
  const esteira = tipo(join(raiz, '.esteira'));
  // lstat não segue link: um link (para uma pasta .claude, por exemplo) nunca é pasta aqui.
  if (esteira && !esteira.isDirectory()) return 'o .esteira do repositório não é uma pasta comum';
  if (tipo(join(raiz, PASTA_SAIDA))) return 'o repositório já traz .esteira/saida, a pasta do contexto da esteira; tire do commit';
  return '';
}

/**
 * Os dados de entrada do fluxo, todos conferidos antes de mexer no checkout: nada de branch criada por um pedido que
 * não ia rodar. Nas obras, a branch tem o formato da esteira e a base é a do config.
 */
export function lerEntrada(fluxo, env, config) {
  if (fluxo === 'triagem') {
    return { issue: inteiroPositivo(env.ISSUE, 'ISSUE'), rodada: inteiroPositivo(env.RODADA, 'RODADA'), max: config.rodadas_perguntas };
  }
  const branch = String(env.BRANCH ?? '');
  if (!REGEX_BRANCH_ESTEIRA.test(branch)) throw new Error('a branch da obra não veio no formato esteira/<n>-<slug>');
  const base = String(env.BASE ?? '');
  if (!REGEX_BASE.test(base) || base !== config.branches.base) throw new Error('a base da obra não é a do config');
  if (fluxo === 'implementar') {
    const hash = String(env.PROPOSTA_HASH ?? '').trim();
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('o decidir não informou o hash da proposta aprovada');
    return { issue: inteiroPositivo(env.ISSUE, 'ISSUE'), branch, base, hash };
  }
  if (fluxo === 'ajustar') {
    const onde = String(env.ONDE ?? '');
    if (onde !== 'pr' && onde !== 'issue') throw new Error('ONDE precisa ser pr ou issue');
    if (!env.GITHUB_EVENT_PATH) throw new Error('sem GITHUB_EVENT_PATH: o pedido de ajuste vem do evento');
    return {
      onde, pr: inteiroPositivo(env.PR, 'PR'), issue: inteiroPositivo(env.ISSUE, 'ISSUE'), branch, base,
      eventoPath: env.GITHUB_EVENT_PATH,
    };
  }
  return { pr: inteiroPositivo(env.PR, 'PR'), runId: inteiroPositivo(env.RUN_ID, 'RUN_ID'), branch, base };
}

/** O motivo quando o checkout não tem o que a conferência do PR precisa. */
export const MOTIVO_RASO = 'o checkout veio sem o histórico da base (clone raso); o workflow da obra precisa de fetch-depth: 0';

/**
 * No ajustar e no corrigir-ci, a conferência do PR compara com origin/<base>: o checkout precisa do histórico inteiro
 * (num clone raso, a base de merge não aparece e o diff mente) e da base. '' quando tem os dois.
 */
export function motivoDoHistorico({ base, gitFn = git }) {
  if (gitFn(['rev-parse', '--is-shallow-repository']).trim() !== 'false') return MOTIVO_RASO;
  try {
    gitFn(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${base}^{commit}`]);
  } catch {
    return `o checkout veio sem a base origin/${base}; o workflow da obra precisa de fetch-depth: 0`;
  }
  return '';
}

/**
 * No ajustar e no corrigir-ci: uma base de merge só com origin/<base> e nenhum caminho protegido no que o PR muda
 * (origin/<base>...HEAD). '' quando passa.
 */
export function motivoDoPr({ base, branch, extras, gitFn = git }) {
  let bases = '';
  try {
    bases = gitFn(['merge-base', '--all', `origin/${base}`, 'HEAD']);
  } catch (erro) {
    if (!(erro?.status === 1 && !erro?.stdout)) throw erro;
  }
  const motivoBases = motivoDasBases({ base, branch, saida: bases });
  if (motivoBases) return motivoBases;
  const arquivos = lerListaDeArquivos(gitFn(['-c', 'core.quotePath=false', 'diff', '--name-only', '-z', '--no-renames',
    '--ignore-submodules=none', `origin/${base}...HEAD`, '--']));
  return motivoDaConferencia({ branch, proibidos: arquivosProibidos(arquivos, extras), saidaTexto: '' });
}

function anexarResumo(texto, env) {
  if (texto && env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, texto, 'utf8');
}

async function preparar(fluxo, env, raiz = process.cwd()) {
  if (!FLUXOS.includes(fluxo)) throw new Error(`fluxo desconhecido: ${fluxo}`);
  // O freio antes de tudo, como no decidir.
  if (freioLigado(env.ESTEIRA_DESLIGADA)) return { pronto: false, motivo: MOTIVO_FREIO };
  const motivoCheckout = motivoDoCheckout(git(['rev-parse', 'HEAD']).trim(), env.SHA);
  if (motivoCheckout) return { pronto: false, motivo: motivoCheckout };

  const config = lerConfig(env);
  const reexecucao = motivoDaReexecucao({ config, ator: env.GITHUB_ACTOR, disparador: env.GITHUB_TRIGGERING_ACTOR });
  if (reexecucao) return { pronto: false, motivo: reexecucao };

  const entrada = lerEntrada(fluxo, env, config);
  // A branch nasce no HEAD (sem ponto de partida): o commit não muda, e a conferência da árvore abaixo exige HEAD == SHA.
  if (FLUXOS_OBRA.includes(fluxo)) git(['switch', '--quiet', '--no-guess', fluxo === 'implementar' ? '-c' : '-C', entrada.branch]);
  if (fluxo === 'ajustar' || fluxo === 'corrigir-ci') {
    const motivo = motivoDoHistorico({ base: entrada.base })
      || motivoDoPr({ base: entrada.base, branch: entrada.branch, extras: config.caminhos.protegidos });
    if (motivo) return { pronto: false, motivo };
  }

  // A árvore baixada, de novo: o que o Claude Code usaria antes de qualquer permissão.
  const alvo = conferirAlvo({ cwd: raiz });
  if (alvo.head !== env.SHA) return { pronto: false, motivo: motivoDoCheckout(alvo.head, env.SHA) };
  if (alvo.problemas.length) {
    anexarResumo(resumoDoAlvo(alvo.problemas), env);
    return { pronto: false, motivo: motivoDoAlvo(alvo.problemas) };
  }

  const motivoPasta = motivoDaPastaDeSaida(raiz);
  if (motivoPasta) return { pronto: false, motivo: motivoPasta };
  mkdirSync(join(raiz, PASTA_SAIDA), { recursive: true });
  copyFileSync(join(env.NUCLEO, 'runtime', 'contrato-especialista.md'), join(raiz, PASTA_SAIDA, 'contrato-especialista.md'));
  const destino = join(raiz, PASTA_SAIDA, CONTEXTO[fluxo]);

  const { issue, rodada, max, onde, pr, branch, base } = entrada;
  let dados;
  if (fluxo === 'triagem') {
    await gravarContextoDaIssue({ numero: issue, destino, config });
    dados = { issue, rodada, max };
  } else if (fluxo === 'implementar') {
    await gravarContextoDaIssue({ numero: issue, destino, config, hashEsperado: entrada.hash });
    dados = { issue, branch, base };
  } else if (fluxo === 'ajustar') {
    await gravarContextoDoAjuste({ eventoPath: entrada.eventoPath, onde, pr, issue, base, config, destino, cwd: raiz });
    dados = { onde, pr, issue, branch, base };
  } else {
    await gravarContextoDaCi({ runId: entrada.runId, destino });
    dados = { pr, branch, base };
  }

  const { prompt, claudeArgs } = montarArgs({
    fluxo,
    config,
    nucleo: env.NUCLEO,
    runnerTemp: env.RUNNER_TEMP,
    modelo: env.MODELO,
    dados,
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
