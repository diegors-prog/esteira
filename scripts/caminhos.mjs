// Confere, pelo git (sem o teto de 300 arquivos da API de compare), se a branch de uma obra mexeu em caminho
// protegido: a lista única do lib.mjs (ehProtegido) mais os extras de caminhos.protegidos do config. Roda em job SEM
// Claude, a partir da base. Vale para as três obras: implementar (antes do PR), ajustar e corrigir-ci (depois do
// envio pelo gancho).
//
// O diff sai com -z e core.quotePath=false: cada nome vem cru, terminado por NUL. Sem isso, o git escreve entre aspas,
// com escapes, todo nome com acento, aspas, tabulação ou quebra de linha, e o nome citado não seria o do arquivo. Um
// nome cru só vai para texto público por nomeSeguro. Sai também com --ignore-submodules=none: um "ignore = all" no
// .gitmodules da base esconderia a troca de um gitlink num caminho protegido.
//
// Antes do diff, a branch precisa ter uma base de merge só com a base (git merge-base --all). O diff de três pontos
// compara com uma delas; com duas ou mais (histórico cruzado), o merge do PR parte de outra árvore e pode apagar ou
// voltar um protegido que o diff não lista. Sem uma base só, falha fechado, antes do diff e sem a lista de proibidos.
//
// CLI: node caminhos.mjs <base> <branch>   (env ESTEIRA_CONFIG: a saída config do decidir, obrigatória;
//   env opcional SAIDA: saída estruturada do Claude, no implementar)
//   saídas: proibidos (os nomes por nomeSeguro, separados por vírgula; vazia = ok), motivo (quando falha)
//   código de saída 1 quando a branch não tem uma base de merge só, quando há caminho protegido ou quando o Claude
//   disse "nao_consegui" (fail-closed: o workflow pausa e avisa). Ordem: caminho protegido primeiro (alerta de
//   segurança nunca some), depois a resposta do Claude. Em 12/12/2026 a conferência falhava antes de ler o que o
//   Claude disse e isso se perdia.

import { execFileSync } from 'node:child_process';
import { lerConfig } from './config.mjs';
import {
  acharSegredos,
  arquivosProibidos,
  ehExecucaoDireta,
  escreverSaida,
  nomeSeguro,
  rodarCli,
  truncar,
  umaLinha,
} from './lib.mjs';

/** Nome de branch aceito aqui: sem espaço, sem "..", sem começar com "-" (não vira opção do git). */
export const REGEX_REF = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;

/** Onde o gancho de envio registra o resultado: o log de repositório público esconde a saída do Claude. */
export const VER_RESUMO = 'veja o resumo da execução, na aba Summary';

/**
 * Argumentos do git para os arquivos que a branch mudou desde que saiu da base: nomes crus (-z, sem citar), sem
 * juntar renomeação (o nome antigo e o novo contam, cada um por si) e com todo submódulo, mesmo os que o .gitmodules
 * manda ignorar.
 */
export function argumentosDoDiff(base, branch) {
  return ['-c', 'core.quotePath=false', 'diff', '--name-only', '-z', '--no-renames', '--ignore-submodules=none',
    `origin/${base}...origin/${branch}`, '--'];
}

/** Argumentos do git para as bases de merge da branch com a base, com os mesmos refs do diff. */
export function argumentosDasBases(base, branch) {
  return ['merge-base', '--all', `origin/${base}`, `origin/${branch}`];
}

/**
 * Saída do git merge-base --all (um commit por linha) → '' quando há exatamente uma base de merge; senão, o motivo
 * público da falha (até 300 caracteres). Com duas ou mais, o diff de três pontos não mostra o que o merge faz; com
 * nenhuma, não há o que comparar. Os nomes passam por nomeSeguro.
 */
export function motivoDasBases({ base, branch, saida }) {
  const bases = String(saida ?? '').split('\n').filter((linha) => linha.trim() !== '');
  if (bases.length === 1) return '';
  return truncar(`a branch ${nomeSeguro(branch)} tem ${bases.length} bases de merge com ${nomeSeguro(base)}; `
    + 'a conferência de caminhos precisa de uma só (refaça a obra a partir da base)', 300);
}

/**
 * Saída de `git diff --name-only -z` → lista de caminhos, cada um como está (sem trim: espaço e quebra de linha fazem
 * parte do nome). O -z termina cada nome com NUL. Uma saída que não termina em NUL não veio com -z, e a lista inteira
 * viraria um nome só, que não casaria nenhum protegido: lança (fecha na dúvida).
 */
export function lerListaDeArquivos(texto) {
  const bruto = String(texto ?? '');
  if (bruto && !bruto.endsWith('\0')) throw new Error('a lista do git diff não veio separada por NUL (falta o -z)');
  return bruto.split('\0').filter((nome) => nome !== '');
}

/**
 * Se a saída estruturada do Claude (env SAIDA, só no implementar) diz "nao_consegui", o motivo público é o
 * resumo dele (sem cara de segredo); senão ''. Vai para comentário público: nunca a saída do git.
 */
export function motivoNaoConseguiu(saidaTexto) {
  let saida = null;
  try {
    saida = JSON.parse(String(saidaTexto ?? ''));
  } catch {
    saida = null;
  }
  if (saida?.status !== 'nao_consegui') return '';
  const resumo = typeof saida.resumo === 'string' ? umaLinha(saida.resumo) : '';
  if (!resumo || acharSegredos(resumo).length) return `o Claude disse que não conseguiu implementar (${VER_RESUMO})`;
  return truncar(`o Claude não conseguiu implementar: ${resumo}`, 300);
}

/** Motivo público quando a branch da obra não chegou ao GitHub. */
export function motivoBranchAusente(branch, saidaTexto) {
  return motivoNaoConseguiu(saidaTexto)
    || truncar(`a branch ${branch} não chegou ao GitHub, nem pelo envio automático do fim da obra (${VER_RESUMO})`, 300);
}

/**
 * Decisão depois do diff: '' = pode seguir. Caminho protegido vence (com o resumo do Claude junto, se couber);
 * senão, o "nao_consegui" do Claude. Os nomes vêm crus do git e vão para comentário público: passam por nomeSeguro.
 */
export function motivoDaConferencia({ branch, proibidos = [], saidaTexto }) {
  const naoConseguiu = motivoNaoConseguiu(saidaTexto);
  if (proibidos.length) {
    const nomes = proibidos.slice(0, 3).map(nomeSeguro).join(', ');
    const lista = `${nomes}${proibidos.length > 3 ? ` (+${proibidos.length - 3})` : ''}`;
    const motivo = `a branch ${branch} mexeu em caminho protegido: ${lista}`;
    const junto = naoConseguiu ? `${motivo}; ${naoConseguiu}` : motivo;
    return Array.from(junto).length <= 300 ? junto : truncar(motivo, 300);
  }
  return naoConseguiu;
}

function git(args) {
  // execFile com lista de argumentos: nada passa por shell.
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

/** A saída do git merge-base --all. Sem ancestral comum, o git sai com 1 e não lista nada: zero bases. */
function basesDeMerge(base, branch) {
  try {
    return git(argumentosDasBases(base, branch));
  } catch (erro) {
    if (erro.status === 1 && !erro.stdout) return '';
    throw erro;
  }
}

async function main() {
  const [base, branch] = process.argv.slice(2);
  if (!REGEX_REF.test(base ?? '') || !REGEX_REF.test(branch ?? '')) {
    throw new Error('uso: node caminhos.mjs <base> <branch> (nomes de branch válidos)');
  }
  // Os extras vêm do config que o decidir validou (ESTEIRA_CONFIG, nunca o arquivo da branch): sem ele, falha antes
  // do git.
  const extras = lerConfig().caminhos.protegidos;
  try {
    git(['fetch', '--no-tags', '--quiet', 'origin',
      `+refs/heads/${base}:refs/remotes/origin/${base}`,
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  } catch (erro) {
    // O motivo vai para comentário público: só o nome da branch (ou o resumo do Claude), nunca a saída do git.
    escreverSaida('motivo', motivoBranchAusente(branch, process.env.SAIDA));
    throw erro;
  }
  // Sem uma base de merge só, o diff não é confiável: falha aqui, sem gravar a lista de proibidos.
  const motivoBases = motivoDasBases({ base, branch, saida: basesDeMerge(base, branch) });
  if (motivoBases) {
    escreverSaida('motivo', motivoBases);
    throw new Error(motivoBases);
  }
  const arquivos = lerListaDeArquivos(git(argumentosDoDiff(base, branch)));
  const proibidos = arquivosProibidos(arquivos, extras);
  // nomeSeguro nunca deixa vírgula crua (vira \u002c): a lista continua separável.
  escreverSaida('proibidos', proibidos.map(nomeSeguro).join(','));
  const motivo = motivoDaConferencia({ branch, proibidos, saidaTexto: process.env.SAIDA });
  if (motivo) {
    escreverSaida('motivo', motivo);
    throw new Error(motivo);
  }
  console.log(`${arquivos.length} arquivo(s) alterado(s) em ${branch}; nenhum caminho protegido`);
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
