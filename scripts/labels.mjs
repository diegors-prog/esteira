// Garante os labels da esteira no repositório (cria os que faltam; 422 = alguém criou antes).
// CLI: node labels.mjs

import {
  LABELS,
  LABEL_ALERTA,
  caminhoRepo,
  ehExecucaoDireta,
  gh,
  nomesLabels,
  paginar,
  rodarCli,
} from './lib.mjs';

export const TODOS_OS_LABELS = Object.freeze([...LABELS, LABEL_ALERTA]);

/** Labels desejados que ainda não existem (nome sem diferenciar maiúsculas, como o GitHub). */
export function labelsFaltando(existentes, desejados = TODOS_OS_LABELS) {
  const nomes = new Set(nomesLabels(existentes).map((n) => n.toLowerCase()));
  return desejados.filter((l) => !nomes.has(l.nome.toLowerCase()));
}

export async function garantirLabels(desejados = TODOS_OS_LABELS, opcoes = {}) {
  const existentes = await paginar(`${caminhoRepo()}/labels`, opcoes);
  const criados = [];
  for (const label of labelsFaltando(existentes, desejados)) {
    try {
      await gh('POST', `${caminhoRepo()}/labels`, { name: label.nome, color: label.cor, description: label.descricao }, opcoes);
      criados.push(label.nome);
    } catch (erro) {
      if (erro.status !== 422) throw erro; // 422 = já existe (corrida com outro run)
    }
  }
  return criados;
}

async function main() {
  const criados = await garantirLabels();
  console.log(criados.length ? `labels criados: ${criados.join(', ')}` : 'labels ok');
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
