// Quando uma issue fecha (merge com "Closes #N" ou à mão, por qualquer pessoa), duas coisas, nesta ordem:
// 1. Tira dela o label de estado (ESTADOS_VIVOS). Ficam esteira:recusada, esteira:alerta, tamanho:* e tipo:*. Quem
//    fechou não importa: issue fechada não anda na esteira. A issue é lida na hora, não no evento: a execução pode ter
//    esperado na fila esteira-obra (o abrir-pr pode ter posto esteira:pr-aberto nesse meio-tempo), e a issue pode ter
//    sido reaberta (aí nada sai). Uma falha aqui vira ::warning::, nunca impede o desbloqueio e nunca derruba o passo:
//    o label velho é o comportamento de antes, e o portão sempre olha o state da issue antes de decidir.
// 2. Desbloqueia: acha as issues esteira:bloqueada cujas dependências fecharam TODAS e dispara o chamador do
//    implementar (workflow_dispatch, ref = branches.base do config, input issue), pelo nome fixo que o portão também
//    confere (arquivoDoChamador). GITHUB_TOKEN pode disparar workflow_dispatch (é exceção à regra "token do workflow
//    não dispara workflow"). Falha no config ou no disparo derruba o passo (código 1).
// O job que roda este script não tem decidir (não há ESTEIRA_CONFIG): ele lê o config do arquivo, no checkout da
// branch padrão, depois da limpeza (um config quebrado não impede a limpeza). Com o freio ligado (env
// ESTEIRA_DESLIGADA), sai antes de qualquer chamada: nada tirado nem disparado.
// CLI: node desbloquear.mjs <n_fechada>

import { arquivoDoChamador } from './autorizar.mjs';
import { lerConfigDoArquivo } from './config.mjs';
import {
  ESTADOS_VIVOS,
  FREIO,
  MOTIVO_FREIO,
  caminhoRepo,
  comandoAnotacao,
  ehExecucaoDireta,
  freioLigado,
  gh,
  inteiroPositivo,
  nomesLabels,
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

/**
 * Os labels que saem da issue que fechou: os estados vivos que ela tem, na ordem em que aparecem. Nada para a issue
 * nula, para um PR, para a issue que não está fechada (reaberta) e para labels que não vêm numa lista.
 */
export function labelsParaTirar(issue) {
  if (!issue || issue.pull_request || issue.state !== 'closed' || !Array.isArray(issue.labels)) return [];
  return nomesLabels(issue.labels).filter((nome) => ESTADOS_VIVOS.includes(nome));
}

/** 404 ou 410: a issue (ou o label nela) já não existe. */
const sumiu = (erro) => erro?.status === 404 || erro?.status === 410;

/**
 * Tira da issue que fechou os labels de estado vivos e devolve os que saíram (404 e 410 contam como feito). Lê a
 * issue na hora. Nunca lança: cada falha, e também uma resposta estranha da API, vira ::warning:: (a issue que sumiu,
 * ::notice::), e o laço segue.
 */
export async function limparEstado(numero, opcoes = {}) {
  let issue;
  try {
    issue = await gh('GET', `${caminhoRepo()}/issues/${numero}`, undefined, opcoes);
  } catch (erro) {
    const [nivel, texto] = sumiu(erro)
      ? ['notice', `a #${numero} não está mais no repositório (apagada ou transferida): nada a tirar`]
      : ['warning', `não consegui ler a #${numero} (${erro?.status ?? erro?.message}): não tirei o label de estado`];
    console.log(comandoAnotacao(nivel, texto));
    return [];
  }
  if (issue?.pull_request) {
    console.log(`#${numero} é um PR: não tirei nada`);
    return [];
  }
  if (issue?.state === 'open') {
    console.log(`#${numero} foi reaberta: não tirei nada`);
    return [];
  }
  if (issue?.state !== 'closed' || !Array.isArray(issue.labels)) {
    // Resposta estranha: sem saber se a issue fechou nem quais labels ela tem, não tira nada e diz por quê.
    const texto = `a API devolveu a #${numero} sem o state closed ou sem a lista de labels: não tirei nada`;
    console.log(comandoAnotacao('warning', texto));
    return [];
  }
  const nomes = labelsParaTirar(issue);
  if (!nomes.length) {
    console.log(`#${numero} fechou; nenhum label de estado para tirar`);
    return [];
  }
  const tirados = [];
  for (const nome of nomes) {
    try {
      await gh('DELETE', `${caminhoRepo()}/issues/${numero}/labels/${encodeURIComponent(nome)}`, undefined, opcoes);
      tirados.push(nome);
    } catch (erro) {
      if (sumiu(erro)) tirados.push(nome);
      else console.log(comandoAnotacao('warning', `não consegui tirar ${nome} da #${numero} (${erro?.status ?? erro?.message})`));
    }
  }
  console.log(tirados.length
    ? `#${numero} fechou; tirei ${tirados.join(', ')}`
    : `#${numero} fechou; não consegui tirar o label de estado`);
  return tirados;
}

async function main() {
  const fechada = inteiroPositivo(process.argv[2], 'issue fechada');
  if (freioLigado(process.env[FREIO])) {
    console.log(`#${fechada} fechou; ${MOTIVO_FREIO}: nada tirado nem disparado`);
    return;
  }
  // Antes do config: um config quebrado não impede a limpeza, e a limpeza nunca lança.
  await limparEstado(fechada);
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
