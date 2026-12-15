// Dependências entre issues. Fonte da verdade do v0: linha "Depende de: #12, #15" DENTRO do bloco da proposta.
// CLI: node dependencias.mjs check <n>  (env ESTEIRA_CONFIG)  → saída "abertas" (ex.: "10,12"; vazio = nenhuma)

import { lerConfig } from './config.mjs';
import {
  caminhoRepo,
  ehExecucaoDireta,
  ehPessoaDaConfig,
  escreverSaida,
  gh,
  inteiroPositivo,
  rodarCli,
  separarProposta,
} from './lib.mjs';

/** Números citados em "Depende de:" dentro do bloco da proposta (sem repetição, sem a própria issue). */
export function extrairDependencias(corpo, propria = null) {
  const { proposta } = separarProposta(corpo);
  if (!proposta) return [];
  const numeros = [];
  for (const linha of proposta.split(/\r?\n/)) {
    const m = /^\s*(?:[-*]\s*)?(?:\*\*)?Depende de:(?:\*\*)?\s*(.*)$/i.exec(linha);
    if (!m) continue;
    for (const ref of m[1].matchAll(/#(\d+)/g)) {
      const n = Number(ref[1]);
      if (n > 0 && n !== propria && !numeros.includes(n)) numeros.push(n);
    }
  }
  return numeros;
}

/**
 * O config é obrigatório: sem ele, qualquer pessoa que fechasse a dependência liberaria a obra (a checagem ficaria
 * aberta). Falta de config é erro de quem chama, nunca "libera".
 */
function exigirConfig(config) {
  if (!config || typeof config !== 'object' || !config.pessoas || typeof config.pessoas !== 'object') {
    throw new Error('dependências: falta o config (só uma pessoa da config libera uma dependência)');
  }
}

/**
 * Estado de uma dependência (dados da API da issue):
 *  - 'closed' só se fechou como concluída (state_reason "completed") E por uma pessoa da config
 *    (merge de PR com "Closes #n" conta: quem fecha é quem fez o merge);
 *  - 'fechada_sem_concluir' (not_planned, fechada por outra pessoa, sem motivo) segura a obra;
 *  - 'open' no resto.
 * Repo público: o autor de uma issue pode fechá-la; isso não pode liberar obra de ninguém. Sem config, lança.
 */
export function estadoDaDependencia(issue, config) {
  exigirConfig(config);
  if (issue?.state !== 'closed') return 'open';
  if (issue.state_reason !== 'completed') return 'fechada_sem_concluir';
  if (!ehPessoaDaConfig(config, issue.closed_by?.login)) return 'fechada_sem_concluir';
  return 'closed';
}

/**
 * Estado de cada dependência: 'open' | 'closed' | 'fechada_sem_concluir' | 'inexistente'.
 * Só 'closed' libera; inexistente BLOQUEIA (fail-closed): número errado não pode liberar obra.
 * opcoes.config (obrigatório): quem fechou precisa estar na config. Sem ele, lança antes de chamar a API.
 */
export async function estadosDasDependencias(numeros, opcoes = {}) {
  exigirConfig(opcoes.config);
  const estados = new Map();
  for (const n of numeros) {
    try {
      const issue = await gh('GET', `${caminhoRepo()}/issues/${n}`, undefined, opcoes);
      estados.set(n, estadoDaDependencia(issue, opcoes.config));
    } catch (erro) {
      if (erro.status !== 404 && erro.status !== 410) throw erro;
      estados.set(n, 'inexistente');
    }
  }
  return estados;
}

/** Dependências que ainda seguram a obra. */
export function dependenciasAbertas(numeros, estados) {
  return numeros.filter((n) => estados.get(n) !== 'closed');
}

export async function abertasDaIssue(numero, opcoes = {}) {
  exigirConfig(opcoes.config);
  const issue = await gh('GET', `${caminhoRepo()}/issues/${numero}`, undefined, opcoes);
  const deps = extrairDependencias(issue.body, numero);
  return dependenciasAbertas(deps, await estadosDasDependencias(deps, opcoes));
}

async function main() {
  const [comando, valor] = process.argv.slice(2);
  if (comando !== 'check') throw new Error('uso: node dependencias.mjs check <n>');
  const abertas = await abertasDaIssue(inteiroPositivo(valor, 'issue'), { config: lerConfig() });
  console.log(abertas.length ? `dependências abertas: ${abertas.map((n) => `#${n}`).join(', ')}` : 'sem dependências abertas');
  escreverSaida('abertas', abertas.join(','));
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
