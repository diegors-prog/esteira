// Leitura de workflows e actions como texto, sem parser de YAML (zero dependências). Basta para as invariantes:
// os arquivos do núcleo seguem um estilo fixo (2 espaços, jobs em "  nome:", passos em "      - ").
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RAIZ = fileURLToPath(new URL('../../', import.meta.url));

export const ler = (relativo) => readFileSync(join(RAIZ, relativo), 'utf8');
export const existe = (relativo) => existsSync(join(RAIZ, relativo));

/**
 * O dono do núcleo (login do GitHub), lido da linha "Copyright (c) <ano> <login>" do LICENSE: nenhum teste escreve o
 * login. Sem a linha, lança, para nenhuma regra que dependa do dono passar à toa.
 */
export function donoDoNucleo() {
  const m = /^Copyright \(c\) \d{4}(?:-\d{4})? ([A-Za-z0-9][A-Za-z0-9-]{0,38})[ \t]*$/m.exec(ler('LICENSE'));
  if (!m) throw new Error('o LICENSE não tem a linha "Copyright (c) <ano> <login do dono>"');
  return m[1];
}

/** Workflows do núcleo (.github/workflows/*.yml), como caminhos relativos à raiz. */
export function workflows() {
  return readdirSync(join(RAIZ, '.github/workflows'))
    .filter((n) => /\.ya?ml$/.test(n))
    .sort()
    .map((n) => `.github/workflows/${n}`);
}

/** Actions compostas do núcleo (acoes/<nome>/action.yml), como caminhos relativos à raiz. */
export function acoes() {
  if (!existe('acoes')) return [];
  return readdirSync(join(RAIZ, 'acoes'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && existe(`acoes/${d.name}/action.yml`))
    .map((d) => `acoes/${d.name}/action.yml`)
    .sort();
}

export const recuo = (linha) => linha.match(/^ */)[0].length;

/** Jobs de um workflow: Map nome → linhas do job (a primeira é "  nome:"). */
export function jobs(texto) {
  const linhas = texto.split('\n');
  const ini = linhas.findIndex((l) => /^jobs:\s*$/.test(l));
  const mapa = new Map();
  if (ini < 0) return mapa;
  let atual = null;
  for (let i = ini + 1; i < linhas.length; i++) {
    const l = linhas[i];
    if (/^\S/.test(l) && !l.startsWith('#')) break;
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l);
    if (m) {
      atual = [];
      mapa.set(m[1], atual);
    }
    if (atual) atual.push(l);
  }
  return mapa;
}

/** Linhas de uma chave direta do job ("    chave: ..." e o bloco abaixo dela), ou null. */
export function chaveDoJob(linhasDoJob, chave) {
  const i = linhasDoJob.findIndex((l) => new RegExp(`^ {4}${chave}:`).test(l));
  if (i < 0) return null;
  let fim = i + 1;
  while (fim < linhasDoJob.length && (!linhasDoJob[fim].trim() || recuo(linhasDoJob[fim]) > 4)) fim++;
  return linhasDoJob.slice(i, fim);
}

/** Passos de um job, ou de uma action composta: lista de listas de linhas, cada uma começando no "- ". */
export function passos(linhas) {
  const i = linhas.findIndex((l) => /^\s*steps:\s*$/.test(l));
  if (i < 0) return [];
  const nivelSteps = recuo(linhas[i]);
  const lista = [];
  let atual = null;
  let nivelPasso = -1;
  for (let j = i + 1; j < linhas.length; j++) {
    const l = linhas[j];
    if (l.trim() && recuo(l) <= nivelSteps) break;
    if (/^\s*- /.test(l) && (nivelPasso < 0 || recuo(l) === nivelPasso)) {
      nivelPasso = recuo(l);
      atual = [l];
      lista.push(atual);
    } else if (atual) {
      atual.push(l);
    }
  }
  return lista;
}

/**
 * Linhas de uma chave direta de um passo ("chave:" e o bloco abaixo dela, mais recuado), ou null. Serve para os
 * blocos with: e env:, lidos depois com paresDoBloco.
 */
export function chaveDoPasso(passo, chave) {
  if (!passo?.length) return null;
  const nivel = recuo(passo[0]) + 2;
  const re = new RegExp(`^\\s*(?:- )?${chave}:`);
  const i = passo.findIndex((l, j) => re.test(l) && (j === 0 || recuo(l) === nivel));
  if (i < 0) return null;
  let fim = i + 1;
  while (fim < passo.length && (!passo[fim].trim() || recuo(passo[fim]) > nivel)) fim++;
  return passo.slice(i, fim);
}

/** Valor (texto depois de "chave:") de uma chave de um passo, ou null. Só a primeira linha. */
export function valorNoPasso(passo, chave) {
  for (const l of passo) {
    const m = new RegExp(`^\\s*(?:- )?${chave}:\\s*(.*)$`).exec(l);
    if (m) return m[1];
  }
  return null;
}

/** Todas as linhas com "uses:" de um texto: [{ alvo, resto, numero }]. */
export function usos(texto) {
  const achados = [];
  texto.split('\n').forEach((l, i) => {
    const m = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/.exec(l);
    if (m) achados.push({ alvo: m[1], resto: m[2], numero: i + 1 });
  });
  return achados;
}

/** Corpos de todo "run:" de um texto (bloco "|"/">" ou valor na mesma linha): [{ corpo, numero }]. */
export function corposRun(texto) {
  const linhas = texto.split('\n');
  const achados = [];
  linhas.forEach((l, i) => {
    const m = /^(\s*(?:- )?)run:\s*(.*)$/.exec(l);
    if (!m) return;
    const coluna = m[1].length;
    const resto = m[2];
    if (!/^[|>][-+]?\s*(#.*)?$/.test(resto)) {
      achados.push({ corpo: resto, numero: i + 1 });
      return;
    }
    const corpo = [];
    for (let j = i + 1; j < linhas.length; j++) {
      const c = linhas[j];
      if (c.trim() && recuo(c) <= coluna) break;
      corpo.push(c);
    }
    achados.push({ corpo: corpo.join('\n'), numero: i + 1 });
  });
  return achados;
}

/** Pares "chave: valor" de um bloco (as linhas abaixo da primeira, um nível a mais) ou de um mapa em linha. */
export function paresDoBloco(linhasDoBloco) {
  const pares = new Map();
  if (!linhasDoBloco?.length) return pares;
  const emLinha = /:\s*\{(.*)\}\s*$/.exec(linhasDoBloco[0]);
  if (emLinha) {
    for (const parte of emLinha[1].split(',')) {
      const m = /^\s*([A-Za-z0-9_-]+):\s*(.*?)\s*$/.exec(parte);
      if (m) pares.set(m[1], m[2]);
    }
    return pares;
  }
  const nivel = linhasDoBloco.slice(1).find((l) => l.trim() && !l.trim().startsWith('#'));
  if (!nivel) return pares;
  const r = recuo(nivel);
  for (const l of linhasDoBloco.slice(1)) {
    if (recuo(l) !== r) continue;
    const m = /^\s*([A-Za-z0-9_-]+):\s*(.*?)\s*$/.exec(l);
    if (m) pares.set(m[1], m[2]);
  }
  return pares;
}

/** Permissões de um job como objeto { escopo: 'read' | 'write' }. */
export function permissoesDoJob(linhasDoJob) {
  return Object.fromEntries(paresDoBloco(chaveDoJob(linhasDoJob, 'permissions')));
}

/** Linhas de uma chave de topo do arquivo ("on:", "permissions:"…), com o bloco abaixo dela. */
export function chaveDoTopo(texto, chave) {
  const linhas = texto.split('\n');
  const i = linhas.findIndex((l) => new RegExp(`^${chave}:`).test(l));
  if (i < 0) return null;
  let fim = i + 1;
  while (fim < linhas.length && (!linhas[fim].trim() || /^\s/.test(linhas[fim]) || linhas[fim].startsWith('#'))) fim++;
  return linhas.slice(i, fim);
}

/** Jobs de que um job depende (needs: x ou needs: [x, y]). */
export function needsDoJob(linhasDoJob) {
  const linha = chaveDoJob(linhasDoJob, 'needs')?.[0] ?? '';
  const valor = linha.replace(/^\s*needs:\s*/, '').replace(/[[\]]/g, '');
  return valor.split(',').map((s) => s.trim()).filter(Boolean);
}
