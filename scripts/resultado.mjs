// "O Claude rodou de verdade?" O job concluir começa por aqui, num runner novo: não há arquivo de execução do
// action, só as saídas do job claude, que são códigos com formato fixo (o passo final as extrai com regex estrita).
// Devolve rodou=true só quando o job, o action e o modo de permissão estão certos (e, nas obras, a branch foi
// enviada); senão, a frase do motivo, que vai para a pausa.
//
// No implementar, o concluir roda também quando o decidir falhou depois de trocar o label (estado_mudou): DECIDIR é
// o resultado do job decidir (needs.decidir.result) e MOTIVO_DECIDIR, a saída motivo dele. Um decidir que não deu
// success vence tudo: o Claude nem rodou, e a pausa leva o motivo do decidir (ou a frase fixa).
//
// CLI (env): FLUXO, RESULTADO_JOB, CONCLUSAO, PREPARO, ENVIO, ERRO_API, SUBTIPO, LIBERA, MODO, SAIDA, DECIDIR,
//   MOTIVO_DECIDIR
//   saídas: rodou (true|false), motivo

import { appendFileSync } from 'node:fs';
import { ENVIOS, ERROS_DA_API } from './enviar-obra.mjs';
import { ehExecucaoDireta, escreverSaida, rodarCli, truncar, umaLinha } from './lib.mjs';

export const FUSO = 'America/Sao_Paulo';
export const MODOS_ACEITOS = Object.freeze(['dontAsk', 'default']);
export const FLUXOS_OBRA = Object.freeze(['implementar', 'ajustar', 'corrigir-ci']);
/** Fluxos em que o Claude devolve saída estruturada (--json-schema). */
export const FLUXOS_COM_SAIDA = Object.freeze(['triagem', 'implementar', 'ajustar']);
/** Motivos da pausa quando o decidir não deu success e não deixou motivo (falhou ou foi cancelado). */
export const MOTIVO_DECIDIR_FALHOU = 'a preparação da obra falhou depois de marcar a issue como em implementação';
export const MOTIVO_DECIDIR_CANCELADO = 'a preparação da obra foi cancelada depois de marcar a issue como em implementação';

/** Época (segundos ou milissegundos) → "18:40" no horário de Brasília, ou ''. */
export function horaDe(epoca, fuso = FUSO) {
  const n = Number(epoca);
  if (!Number.isFinite(n) || n <= 0) return '';
  const quando = new Date(n > 1e12 ? n : n * 1000);
  if (Number.isNaN(quando.getTime())) return '';
  return quando.toLocaleTimeString('pt-BR', { timeZone: fuso, hour: '2-digit', minute: '2-digit' });
}

const codigo = (valor) => (/^[a-z_]{1,40}$/.test(String(valor ?? '')) ? String(valor) : '');
/** Frase de um código, só pelas chaves próprias da tabela ("constructor" passa na regex e não é código). */
const frase = (tabela, chave, reserva) => (Object.hasOwn(tabela, chave) ? tabela[chave] : tabela[reserva]);

/**
 * Decisão pura. Entrada: { fluxo, job, conclusao, preparo, envio, erroApi, subtipo, libera, modo, temSaida, decidir,
 * motivoDecidir }. decidir vazio (os fluxos que não passam o DECIDIR) não conta. Saída: { rodou: boolean, motivo }.
 */
export function avaliar(e) {
  const decidir = String(e.decidir ?? '');
  if (decidir && decidir !== 'success') {
    const motivo = umaLinha(e.motivoDecidir);
    return { rodou: false, motivo: motivo || (decidir === 'cancelled' ? MOTIVO_DECIDIR_CANCELADO : MOTIVO_DECIDIR_FALHOU) };
  }
  const fluxo = e.fluxo;
  const job = String(e.job ?? '');
  const conclusao = String(e.conclusao ?? '');
  const modo = String(e.modo ?? '');
  const envio = codigo(e.envio);
  const erroApi = codigo(e.erroApi);
  const subtipo = codigo(e.subtipo);
  const obra = FLUXOS_OBRA.includes(fluxo);
  const exigeSaida = FLUXOS_COM_SAIDA.includes(fluxo);

  const modoOk = MODOS_ACEITOS.includes(modo);
  const tudoCerto = job === 'success' && conclusao === 'success' && modoOk
    && (!exigeSaida || e.temSaida) && (!obra || envio === 'enviado');
  if (tudoCerto) return { rodou: true, motivo: '' };

  const nao = (motivo) => ({ rodou: false, motivo });
  const preparo = String(e.preparo ?? '').trim();
  if (preparo) return nao(preparo);
  if (job === 'cancelled') return nao('passou do tempo ou foi cancelado');
  if (job === 'skipped') return nao('o job do Claude não rodou');
  if (!conclusao && job === 'success') {
    return nao('o action não rodou o Claude (validação do workflow ou gatilho não reconhecido)');
  }
  if (conclusao === 'success' && job !== 'success') {
    return nao('o passo final falhou (.git ou processo do isolamento); nada foi publicado');
  }
  if (!modoOk && (modo || conclusao === 'success')) {
    return nao('não publiquei: o Claude rodou com um modo de permissão inesperado');
  }
  const libera = String(e.libera ?? '');
  if (/^\d{1,13}$/.test(libera)) {
    const hora = horaDe(libera);
    return nao(`a assinatura do Claude atingiu o limite de uso${hora ? ` (libera às ${hora}, horário de Brasília)` : ''}`);
  }
  if (erroApi) return nao(frase(ERROS_DA_API, erroApi, 'unknown'));
  if (subtipo === 'error_max_turns') return nao('o Claude esgotou o limite de rodadas');
  if (subtipo === 'error_max_structured_output_retries' || (exigeSaida && conclusao === 'success' && !e.temSaida)) {
    return nao('o Claude terminou sem a resposta no formato pedido');
  }
  if (conclusao === 'failure' || job === 'failure') return nao('o Claude falhou (veja o resumo da execução)');
  if (obra && envio !== 'enviado') {
    return nao(envio ? frase(ENVIOS, envio, 'falhou') : 'o envio da branch não foi registrado');
  }
  return nao('erro inesperado no job do Claude');
}

async function main() {
  const env = process.env;
  const r = avaliar({
    fluxo: env.FLUXO,
    job: env.RESULTADO_JOB,
    conclusao: env.CONCLUSAO,
    preparo: env.PREPARO,
    envio: env.ENVIO,
    erroApi: env.ERRO_API,
    subtipo: env.SUBTIPO,
    libera: env.LIBERA,
    modo: env.MODO,
    temSaida: String(env.SAIDA ?? '').trim() !== '',
    decidir: env.DECIDIR,
    motivoDecidir: env.MOTIVO_DECIDIR,
  });
  console.log(`Claude rodou: ${r.rodou ? 'sim' : `não (${r.motivo})`}`);
  escreverSaida('rodou', r.rodou ? 'true' : 'false');
  escreverSaida('motivo', truncar(r.motivo, 300));
  escreverResumo(resumoDaExecucao({ ...env, RODOU: r.rodou ? 'sim' : 'não', MOTIVO: r.motivo }));
}

/** Linhas do resumo da execução: fluxo, issue, núcleo, conclusão, envio e motivo. Só códigos e o motivo fixo. */
export function resumoDaExecucao(env) {
  const sha = /^[0-9a-f]{40}$/.test(String(env.NUCLEO_SHA ?? '')) ? env.NUCLEO_SHA.slice(0, 7) : '?';
  const versao = /^v\d+\.\d+\.\d+$/.test(String(env.NUCLEO_VERSAO ?? '')) ? env.NUCLEO_VERSAO : '?';
  const issue = /^\d{1,10}$/.test(String(env.ISSUE ?? '')) ? `#${env.ISSUE}` : '?';
  const linhas = [
    `### Esteira · ${/^[a-z-]{1,20}$/.test(String(env.FLUXO ?? '')) ? env.FLUXO : '?'} ${issue}`,
    '',
    `- núcleo ${versao} @ ${sha}`,
  ];
  if (String(env.DECIDIR ?? '') !== '') linhas.push(`- job decidir: ${codigo(env.DECIDIR) || '?'}`);
  linhas.push(`- job do Claude: ${codigo(env.RESULTADO_JOB) || '?'}; conclusão do action: ${codigo(env.CONCLUSAO) || '—'}`);
  if (FLUXOS_OBRA.includes(env.FLUXO)) linhas.push(`- envio da branch: ${codigo(env.ENVIO) || '—'}`);
  linhas.push(`- Claude rodou: ${env.RODOU}${env.MOTIVO ? ` (${truncar(env.MOTIVO, 300)})` : ''}`);
  return `${linhas.join('\n')}\n`;
}

function escreverResumo(texto) {
  const arquivo = process.env.GITHUB_STEP_SUMMARY;
  if (arquivo) appendFileSync(arquivo, texto, 'utf8');
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
