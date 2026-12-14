// Confere, pelo git (sem o teto de 300 arquivos da API de compare), se a branch de uma obra mexeu em caminho
// protegido (CAMINHOS_PROTEGIDOS em lib.mjs). Roda em job SEM Claude, a partir da main.
// Vale para as três obras: implementar (antes do PR), ajustar e corrigir-ci (depois do envio pelo gancho).
//
// CLI: node caminhos.mjs <base> <branch>   (env opcional SAIDA: saída estruturada do Claude, no implementar)
//   saídas: proibidos (lista separada por vírgula; vazia = ok), motivo (quando falha)
//   código de saída 1 quando há caminho protegido ou quando o Claude disse "nao_consegui" (fail-closed: o
//   workflow pausa e avisa). Ordem: caminho protegido primeiro (alerta de segurança nunca some), depois a
//   resposta do Claude. Em 12/12/2026 a conferência falhava antes de ler o que o Claude disse e isso se perdia.

import { execFileSync } from 'node:child_process';
import {
  acharSegredos,
  arquivosProibidos,
  ehExecucaoDireta,
  escreverSaida,
  rodarCli,
  truncar,
  umaLinha,
} from './lib.mjs';

/** Nome de branch aceito aqui: sem espaço, sem "..", sem começar com "-" (não vira opção do git). */
export const REGEX_REF = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;

/** Onde o gancho de envio registra o resultado: o log de repositório público esconde a saída do Claude. */
export const VER_RESUMO = 'veja o resumo da execução, na aba Summary';

/** Saída de `git diff --name-only` → lista de caminhos (sem linhas vazias). */
export function lerListaDeArquivos(texto) {
  return String(texto ?? '')
    .split(/\r?\n/)
    .map((linha) => linha.trim())
    .filter(Boolean);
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
 * senão, o "nao_consegui" do Claude.
 */
export function motivoDaConferencia({ branch, proibidos = [], saidaTexto }) {
  const naoConseguiu = motivoNaoConseguiu(saidaTexto);
  if (proibidos.length) {
    const lista = `${proibidos.slice(0, 3).join(', ')}${proibidos.length > 3 ? ` (+${proibidos.length - 3})` : ''}`;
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

async function main() {
  const [base, branch] = process.argv.slice(2);
  if (!REGEX_REF.test(base ?? '') || !REGEX_REF.test(branch ?? '')) {
    throw new Error('uso: node caminhos.mjs <base> <branch> (nomes de branch válidos)');
  }
  try {
    git(['fetch', '--no-tags', '--quiet', 'origin',
      `+refs/heads/${base}:refs/remotes/origin/${base}`,
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  } catch (erro) {
    // O motivo vai para comentário público: só o nome da branch (ou o resumo do Claude), nunca a saída do git.
    escreverSaida('motivo', motivoBranchAusente(branch, process.env.SAIDA));
    throw erro;
  }
  const arquivos = lerListaDeArquivos(git(['diff', '--name-only', '--no-renames', `origin/${base}...origin/${branch}`, '--']));
  const proibidos = arquivosProibidos(arquivos);
  escreverSaida('proibidos', proibidos.join(','));
  const motivo = motivoDaConferencia({ branch, proibidos, saidaTexto: process.env.SAIDA });
  if (motivo) {
    escreverSaida('motivo', motivo);
    throw new Error(motivo);
  }
  console.log(`${arquivos.length} arquivo(s) alterado(s) em ${branch}; nenhum caminho protegido`);
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
