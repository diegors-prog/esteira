// Fim do ajuste (job concluir, SEM Claude, a partir da base): comenta o resultado onde o pedido foi feito (no PR ou
// na issue) e monta o aviso. Compara o topo da branch do PR antes e depois do Claude: só diz "Ajustei" se houve commit
// novo. O resumo e os testes vêm da saída estruturada do Claude (SAIDA), publicados com as limpezas do texto livre;
// com cara de segredo, ou fora do formato, nada é publicado e o passo falha com o motivo (o concluir pausa).
// CLI (env): ONDE (pr ou issue), PR, ISSUE (só pela issue), SHA_ANTES, SAIDA
//   → saídas: mudou, aviso (sucesso) | motivo (falha)
//   SHA_ANTES vazio (não deu para gravar antes) → fail-closed: trata como "sem commit novo".

import {
  acharSegredos,
  caminhoRepo,
  ehExecucaoDireta,
  escreverSaida,
  gh,
  inteiroPositivo,
  linhaDoPR,
  repo,
  rodarCli,
  truncar,
  umaLinha,
  urlRun,
  urlServidor,
} from './lib.mjs';
import { avisoAjuste, comentarioAjuste } from './mensagens.mjs';
import { AJUSTE_SCHEMA, lerSaidaEstruturada, validarSchema } from './schemas.mjs';

/** Houve commit novo? Só com os dois sha conhecidos e diferentes. */
export function topoMudou(antes, depois) {
  const a = String(antes ?? '').trim();
  const d = String(depois ?? '').trim();
  return /^[0-9a-f]{40}$/.test(a) && /^[0-9a-f]{40}$/.test(d) && a !== d;
}

/** A saída do ajuste no schema, com resumo. { ok: true, valor } ou { ok: false, erros }. */
export function validarAjuste(saida) {
  const lida = lerSaidaEstruturada(saida);
  if (!lida.ok) return lida;
  const valor = lida.valor;
  const erros = validarSchema(valor, AJUSTE_SCHEMA);
  if (erros.length) return { ok: false, erros };
  if (!valor.resumo.trim()) erros.push('resumo vazio');
  return erros.length ? { ok: false, erros } : { ok: true, valor };
}

function falhar(motivo) {
  escreverSaida('motivo', truncar(umaLinha(motivo), 300));
  throw new Error(motivo);
}

async function main() {
  const onde = process.env.ONDE;
  if (onde !== 'pr' && onde !== 'issue') throw new Error('ONDE precisa ser pr ou issue');
  const pr = inteiroPositivo(process.env.PR, 'PR');
  // Pela issue, o resultado é comentado na issue (onde o pedido foi feito) e cita o PR.
  const issue = onde === 'issue' ? inteiroPositivo(process.env.ISSUE, 'ISSUE') : null;

  // Texto do Claude vira comentário público e aviso: segredo achado = não publica (fail-closed).
  const segredos = acharSegredos(process.env.SAIDA);
  if (segredos.length) falhar(`a saída do ajuste parece conter um segredo (${segredos.join(', ')}); não publiquei nada`);
  const validacao = validarAjuste(process.env.SAIDA);
  if (!validacao.ok) falhar(`saída do ajuste inválida: ${validacao.erros.slice(0, 3).join('; ')}`);
  const saida = validacao.valor;
  // O caminhos.mjs, antes deste passo, já pausa no "nao_consegui"; aqui é a segunda trava.
  if (saida.status === 'nao_consegui') falhar(`o Claude não conseguiu ajustar: ${truncar(umaLinha(saida.resumo), 200)}`);

  const { linha, pr: dados } = await linhaDoPR(pr);
  const mudou = topoMudou(process.env.SHA_ANTES, dados.head?.sha);
  const runUrl = urlRun();
  const corpo = comentarioAjuste(saida, { mudou, runUrl, citarPr: issue ? pr : null });
  await gh('POST', `${caminhoRepo()}/issues/${issue ?? pr}/comments`, { body: corpo });
  console.log(`PR #${pr}: ${mudou ? 'commit novo' : 'sem commit novo'}${issue ? ` (pedido na issue #${issue})` : ''}`);
  escreverSaida('mudou', mudou ? 'true' : 'false');
  const urlIssue = issue ? `${urlServidor()}/${repo()}/issues/${issue}` : '';
  escreverSaida('aviso', avisoAjuste({ linha, pr, urlPR: dados.html_url, mudou, runUrl, saida, issue, urlIssue }));
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
