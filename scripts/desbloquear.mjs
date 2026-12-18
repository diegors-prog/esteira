// Quando uma issue fecha: acha as issues esteira:bloqueada cujas dependências fecharam TODAS
// e dispara o chamador do implementar (workflow_dispatch, ref = branches.base do config, input issue), pelo nome fixo
// que o portão também confere (arquivoDoChamador). GITHUB_TOKEN pode disparar workflow_dispatch (é exceção à regra
// "token do workflow não dispara workflow").
// O job que roda este script não tem decidir (não há ESTEIRA_CONFIG): ele lê o config do arquivo, no checkout da
// branch padrão. Com o freio ligado (env ESTEIRA_DESLIGADA), sai antes de ler qualquer coisa e não dispara nada.
// CLI: node desbloquear.mjs <n_fechada>

import { arquivoDoChamador } from './autorizar.mjs';
import { lerConfigDoArquivo } from './config.mjs';
import {
  FREIO,
  MOTIVO_FREIO,
  caminhoRepo,
  ehExecucaoDireta,
  freioLigado,
  gh,
  inteiroPositivo,
  paginar,
  rodarCli,
} from './lib.mjs';
import { dependenciasAbertas, estadosDasDependencias, extrairDependencias } from './dependencias.mjs';

/** Issues bloqueadas (com suas dependências) que já podem seguir, dado o estado de cada dependência. */
export function prontasParaDesbloquear(bloqueadas, estados) {
  return bloqueadas
    .filter((b) => dependenciasAbertas(b.dependencias, estados).length === 0)
    .map((b) => b.numero);
}

async function main() {
  const fechada = inteiroPositivo(process.argv[2], 'issue fechada');
  if (freioLigado(process.env[FREIO])) {
    console.log(`#${fechada} fechou; ${MOTIVO_FREIO}: nada disparado`);
    return;
  }
  const config = lerConfigDoArquivo();
  const lista = await paginar(`${caminhoRepo()}/issues?state=open&labels=${encodeURIComponent('esteira:bloqueada')}`);
  const bloqueadas = lista
    .filter((i) => !i.pull_request)
    .map((i) => ({ numero: i.number, dependencias: extrairDependencias(i.body, i.number) }));
  if (!bloqueadas.length) {
    console.log(`#${fechada} fechou; nenhuma issue bloqueada`);
    return;
  }
  const todas = [...new Set(bloqueadas.flatMap((b) => b.dependencias))];
  const estados = await estadosDasDependencias(todas, { config });
  const prontas = prontasParaDesbloquear(bloqueadas, estados);
  for (const numero of prontas) {
    await gh('POST', `${caminhoRepo()}/actions/workflows/${arquivoDoChamador('implementar')}/dispatches`, {
      ref: config.branches.base,
      inputs: { issue: String(numero) },
    });
    console.log(`#${numero} desbloqueada (dependências fechadas); implementar disparado`);
  }
  if (!prontas.length) console.log(`#${fechada} fechou; nenhuma bloqueada ficou livre`);
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
