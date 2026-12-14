// Aviso do fim do ajuste de PR (modo menção). Roda em job SEM Claude, a partir da main.
// Compara o topo da branch do PR antes e depois do Claude: só diz "Ajustei" se houve commit novo.
// CLI (env PR, SHA_ANTES): node ajuste.mjs  → saídas: aviso, mudou
//   SHA_ANTES vazio (não deu para gravar antes) → fail-closed: trata como "sem commit novo".

import {
  ehExecucaoDireta,
  escreverSaida,
  inteiroPositivo,
  linhaDoPR,
  rodarCli,
  urlRun,
} from './lib.mjs';
import { avisoAjuste } from './mensagens.mjs';

/** Houve commit novo? Só com os dois sha conhecidos e diferentes. */
export function topoMudou(antes, depois) {
  const a = String(antes ?? '').trim();
  const d = String(depois ?? '').trim();
  return /^[0-9a-f]{40}$/.test(a) && /^[0-9a-f]{40}$/.test(d) && a !== d;
}

async function main() {
  const pr = inteiroPositivo(process.env.PR, 'PR');
  const { linha, pr: dados } = await linhaDoPR(pr);
  const mudou = topoMudou(process.env.SHA_ANTES, dados.head?.sha);
  console.log(`PR #${pr}: ${mudou ? 'commit novo' : 'sem commit novo'}`);
  escreverSaida('mudou', mudou ? 'true' : 'false');
  escreverSaida('aviso', avisoAjuste({ linha, pr, urlPR: dados.html_url, mudou, runUrl: urlRun() }));
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
