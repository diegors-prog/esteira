// Confere, pelo git (sem o teto de 300 arquivos da API de compare), se a branch de uma obra mexeu em caminho
// protegido (a lista única do lib.mjs, ehProtegido, mais os extras de caminhos.protegidos do config) ou fora da lista
// branca (caminhos.editaveis do config). Roda em job SEM Claude, a partir da base. Vale para as três obras:
// implementar (antes do PR), ajustar e corrigir-ci (depois do envio pelo gancho).
//
// Os protegidos valem para o PR inteiro (origin/<base>...origin/<branch>). A lista branca vale para o que a rodada
// mudou: no implementar, o PR inteiro; no ajustar e no corrigir-ci, só <desde>..origin/<branch>, com <desde> o topo
// que o portão conferiu antes da rodada (um ajuste feito à mão antes, fora da lista, não trava a rodada seguinte).
// <desde> precisa ser ancestral do topo; senão, falha fechado. Apagar e renomear contam (o nome antigo e o novo). A
// lista branca diferencia maiúsculas (o lado estrito: "Lib/x" não está em "lib/**").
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
// Confere também as mensagens dos commits da rodada (os mesmos da lista branca: o PR inteiro no implementar,
// <desde>..topo no ajustar e no corrigir-ci). Uma palavra de fechamento seguida de referência ("fixes #3") numa
// mensagem fecha essa issue quando o commit chega à branch padrão. A skill proíbe; aqui é a trava dura.
//
// CLI: node caminhos.mjs <base> <branch> [<desde>]   (env ESTEIRA_CONFIG: a saída config do decidir, obrigatória;
//   env opcional SAIDA: saída estruturada do Claude, no implementar e no ajustar)
//   saídas: proibidos e fora (os nomes por nomeSeguro, separados por vírgula; vazias = ok), fechamentos (os commits
//   com palavra de fechamento, 7 caracteres cada, separados por vírgula), motivo (quando falha)
//   código de saída 1 quando a branch não tem uma base de merge só, quando <desde> não é ancestral do topo, quando há
//   caminho protegido, quando há arquivo fora da lista branca, quando um commit tem palavra de fechamento ou quando o
//   Claude disse "nao_consegui" (fail-closed: o workflow pausa e avisa). Ordem: caminho protegido primeiro (alerta de
//   segurança nunca some), depois fora da lista, depois o commit com palavra de fechamento, depois a resposta do
//   Claude. Em 12/12/2026 a conferência falhava antes de ler o que o Claude disse e isso se perdia.

import { execFileSync } from 'node:child_process';
import { lerConfig } from './config.mjs';
import {
  acharSegredos,
  arquivosProibidos,
  casaGlob,
  ehExecucaoDireta,
  escreverSaida,
  nomeSeguro,
  rodarCli,
  temFechamento,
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

/** Argumentos do git para o que a rodada mudou: de <desde> (um sha) até o topo da branch, com as regras do diff. */
export function argumentosDoDiffDesde(desde, branch) {
  return ['-c', 'core.quotePath=false', 'diff', '--name-only', '-z', '--no-renames', '--ignore-submodules=none',
    desde, `origin/${branch}`, '--'];
}

/** O <desde> do CLI: um sha completo, em minúsculas (nunca um nome que o git resolveria de outro jeito). */
export const REGEX_SHA = /^[0-9a-f]{40}$/;

/**
 * Argumentos do git para os commits da rodada, com a mensagem inteira: de <inicio> (origin/<base> no implementar, o
 * sha <desde> no ajustar e no corrigir-ci) até o topo da branch, merges incluídos. Cada commit sai como "sha", quebra
 * de linha e a mensagem, terminado por NUL (-z), em UTF-8 e sem a assinatura nem cor no meio.
 */
export function argumentosDoLog(inicio, branch) {
  return ['-c', 'log.showSignature=false', 'log', '-z', '--no-color', '--encoding=UTF-8', '--format=%H%n%B',
    `${inicio}..origin/${branch}`, '--'];
}

/**
 * Saída de argumentosDoLog → [{ sha, mensagem }]. Cada registro precisa começar por um sha completo e terminar em
 * NUL; um que não começa (uma mensagem com NUL no meio partiria o registro) lança: fecha na dúvida.
 */
export function lerCommits(texto) {
  const bruto = String(texto ?? '');
  if (bruto && !bruto.endsWith('\0')) throw new Error('a lista do git log não veio separada por NUL (falta o -z)');
  return bruto.split('\0').filter((registro) => registro !== '').map((registro) => {
    const quebra = registro.indexOf('\n');
    const sha = quebra === -1 ? registro : registro.slice(0, quebra);
    if (!REGEX_SHA.test(sha)) throw new Error('um registro do git log não começa por um sha completo');
    return { sha, mensagem: quebra === -1 ? '' : registro.slice(quebra + 1) };
  });
}

/** Os shas dos commits cuja mensagem tem palavra de fechamento seguida de referência, na ordem do git log. */
export function commitsComFechamento(commits) {
  return (commits ?? []).filter((commit) => temFechamento(commit.mensagem)).map((commit) => commit.sha);
}

/** Motivo público dos commits com palavra de fechamento: até 3 shas curtos, e quantos mais. */
export function motivoDosFechamentos(branch, shas) {
  const curtos = (shas ?? []).map((sha) => String(sha).slice(0, 7));
  const lista = `${curtos.slice(0, 3).join(', ')}${curtos.length > 3 ? ` (+${curtos.length - 3})` : ''}`;
  const quem = curtos.length === 1 ? `o commit ${lista} da branch ${branch} tem` : `os commits ${lista} da branch ${branch} têm`;
  return truncar(`${quem} palavra de fechamento na mensagem (fixes, closes ou resolves seguido de uma issue): `
    + 'no merge, a mensagem fecharia essa issue; refaça a mensagem sem ela', 300);
}

/**
 * Arquivos que não casam nenhum padrão de caminhos.editaveis, na ordem em que vieram. Diferencia maiúsculas: no
 * Linux do runner, "Lib/x" é outro arquivo, e a lista branca fica do lado estrito. "docs/" vale pela pasta inteira.
 * Sem editáveis, tudo fica fora (fecha na dúvida).
 */
export function foraDaListaBranca(arquivos, editaveis) {
  const padroes = Array.isArray(editaveis) ? editaveis : [];
  return (arquivos ?? []).filter((arquivo) => !padroes.some((padrao) => casaGlob(padrao, arquivo)));
}

/** Motivo público quando <desde> não é ancestral do topo da branch (ou nem existe aqui). */
export function motivoDoDesde(branch, desde) {
  return truncar(`o topo que o portão conferiu (${String(desde).slice(0, 12)}) não está na história de `
    + `${nomeSeguro(branch)}; a branch foi reescrita durante a rodada`, 300);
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
 * Se a saída estruturada do Claude (env SAIDA: a do implementar ou a do ajustar) diz "nao_consegui", o motivo
 * público é o resumo dele (sem cara de segredo); senão ''. A frase é neutra ("terminar a obra"), porque vale para os
 * dois fluxos. Vai para comentário público: nunca a saída do git.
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
  if (!resumo || acharSegredos(resumo).length) return `o Claude disse que não conseguiu terminar a obra (${VER_RESUMO})`;
  return truncar(`o Claude não conseguiu terminar a obra: ${resumo}`, 300);
}

/** Motivo público quando a branch da obra não chegou ao GitHub. */
export function motivoBranchAusente(branch, saidaTexto) {
  return motivoNaoConseguiu(saidaTexto)
    || truncar(`a branch ${branch} não chegou ao GitHub, nem pelo envio automático do fim da obra (${VER_RESUMO})`, 300);
}

/** Até 3 nomes por nomeSeguro, e quantos mais. */
function listaCurta(nomes) {
  const primeiros = nomes.slice(0, 3).map(nomeSeguro).join(', ');
  return `${primeiros}${nomes.length > 3 ? ` (+${nomes.length - 3})` : ''}`;
}

/**
 * Decisão depois do diff: '' = pode seguir. Caminho protegido vence; depois, arquivo fora da lista branca; depois,
 * commit com palavra de fechamento (fechamentos: os shas); os três levam o resumo do Claude junto, se couber. Sem
 * nenhum deles, o "nao_consegui" do Claude. Os nomes vêm crus do git e vão para comentário público: passam por
 * nomeSeguro.
 */
export function motivoDaConferencia({ branch, proibidos = [], fora = [], fechamentos = [], saidaTexto }) {
  const naoConseguiu = motivoNaoConseguiu(saidaTexto);
  let motivo = '';
  if (proibidos.length) motivo = `a branch ${branch} mexeu em caminho protegido: ${listaCurta(proibidos)}`;
  else if (fora.length) motivo = `a branch ${branch} mexeu fora dos caminhos editáveis do config: ${listaCurta(fora)}`;
  else if (fechamentos.length) motivo = motivoDosFechamentos(branch, fechamentos);
  if (!motivo) return naoConseguiu;
  const junto = naoConseguiu ? `${motivo}; ${naoConseguiu}` : motivo;
  return Array.from(junto).length <= 300 ? junto : truncar(motivo, 300);
}

function git(args) {
  // execFile com lista de argumentos: nada passa por shell.
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

/** true só quando o git confirma que <desde> é ancestral do topo; qualquer outra resposta fecha. */
function ehAncestral(desde, branch) {
  try {
    git(['merge-base', '--is-ancestor', desde, `origin/${branch}`]);
    return true;
  } catch {
    return false;
  }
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
  const [base, branch, desde, ...resto] = process.argv.slice(2);
  if (!REGEX_REF.test(base ?? '') || !REGEX_REF.test(branch ?? '') || (desde !== undefined && !REGEX_SHA.test(desde))
    || resto.length) {
    throw new Error('uso: node caminhos.mjs <base> <branch> [<desde>] (nomes de branch válidos; desde = sha completo)');
  }
  // Os protegidos extras e a lista branca vêm do config que o decidir validou (ESTEIRA_CONFIG, nunca o arquivo da
  // branch): sem ele, falha antes do git.
  const { protegidos: extras, editaveis } = lerConfig().caminhos;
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
  if (desde !== undefined && !ehAncestral(desde, branch)) {
    const motivo = motivoDoDesde(branch, desde);
    escreverSaida('motivo', motivo);
    throw new Error(motivo);
  }
  const arquivos = lerListaDeArquivos(git(argumentosDoDiff(base, branch)));
  const proibidos = arquivosProibidos(arquivos, extras);
  const daRodada = desde === undefined ? arquivos : lerListaDeArquivos(git(argumentosDoDiffDesde(desde, branch)));
  const fora = foraDaListaBranca(daRodada, editaveis);
  // As mensagens dos commits da mesma rodada da lista branca: o PR inteiro, ou de <desde> até o topo.
  const commits = lerCommits(git(argumentosDoLog(desde === undefined ? `origin/${base}` : desde, branch)));
  const fechamentos = commitsComFechamento(commits);
  // nomeSeguro nunca deixa vírgula crua (vira \u002c): a lista continua separável.
  escreverSaida('proibidos', proibidos.map(nomeSeguro).join(','));
  escreverSaida('fora', fora.map(nomeSeguro).join(','));
  escreverSaida('fechamentos', fechamentos.map((sha) => sha.slice(0, 7)).join(','));
  const motivo = motivoDaConferencia({ branch, proibidos, fora, fechamentos, saidaTexto: process.env.SAIDA });
  if (motivo) {
    escreverSaida('motivo', motivo);
    throw new Error(motivo);
  }
  console.log(`${arquivos.length} arquivo(s) alterado(s) em ${branch}`
    + `${desde === undefined ? '' : ` (${daRodada.length} nesta rodada)`}; nenhum caminho protegido nem fora da lista, `
    + `e nenhum commit com palavra de fechamento (${commits.length} conferido(s))`);
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
