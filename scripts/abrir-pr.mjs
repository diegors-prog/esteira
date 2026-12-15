// Fecha a obra: valida a saída do Claude (§9.2), confere que os commits chegaram ao GitHub,
// abre o PR (§10), põe labels e leva a issue a esteira:pr-aberto.
//
// Envio da branch: quem envia é o gancho Stop (enviar-obra.mjs), com o token do app do Claude, ainda dentro do
// passo do action (o action revoga o token no fim do passo). Esse push dispara a CI do repositório (push em
// esteira/**). Este script NÃO faz push: só confere pela API e abre o PR com o GITHUB_TOKEN. Até 12/12/2026 o envio
// era do próprio Claude, e duas obras terminaram "com sucesso" sem a branch no GitHub.
//
// Roda num job SEM Claude, a partir da base (cópia confiável): a checagem de caminhos daqui não pode ter sido
// trocada por um commit da obra.
//
// CLI (env): ESTEIRA_CONFIG, SAIDA, ISSUE, BRANCH  → saídas: aviso, pr (sucesso) | motivo (falha)

import { lerConfig } from './config.mjs';
import {
  REGEX_BRANCH_ESTEIRA,
  acharSegredos,
  arquivosProibidos,
  caminhoRepo,
  ehBranchDaEsteira,
  ehExecucaoDireta,
  escreverSaida,
  gh,
  inteiroPositivo,
  nomeSeguro,
  nomesLabels,
  repo,
  rodarCli,
  tipoAtual,
  trocarEstado,
  truncar,
  umaLinha,
  urlServidor,
} from './lib.mjs';
import { avisoPR, comentarioPR, montarCorpoPR, montarTituloPR } from './mensagens.mjs';
import { IMPLEMENTACAO_SCHEMA, lerSaidaEstruturada, validarSchema } from './schemas.mjs';

/** A branch da obra (esteira/<n>-<slug>): a regra única do lib, com o nome que este arquivo sempre exportou. */
export { REGEX_BRANCH_ESTEIRA as REGEX_BRANCH };

/**
 * A CI de push do topo da branch já terminou com falha? (corrida: o workflow_run pode ter chegado antes do PR
 * existir, e aí o corrigir-ci não achou PR e não fez nada). runs = workflow_runs da API; nomeWorkflow = o name: da CI
 * do repositório (ci.workflow do config), obrigatório: sem ele, lança.
 */
export function ciDoPushJaFalhou(runs, nomeWorkflow) {
  if (typeof nomeWorkflow !== 'string' || !nomeWorkflow) {
    throw new Error('ciDoPushJaFalhou: falta o nome da CI (ci.workflow do config)');
  }
  return (runs ?? []).some((r) => r?.name === nomeWorkflow && r?.event === 'push'
    && r?.status === 'completed' && r?.conclusion === 'failure');
}

/** Falha da API vira aviso (o PR já abriu); a conferência em si fica fora do try, para nunca ser engolida. */
async function conferirCiDoPush(sha, nomeWorkflow) {
  let resposta;
  try {
    resposta = await gh('GET', `${caminhoRepo()}/actions/runs?head_sha=${encodeURIComponent(sha)}&event=push&per_page=20`);
  } catch (erro) {
    console.log(`::warning::não consegui consultar a CI do push (${erro.status ?? erro.message})`);
    return false;
  }
  return ciDoPushJaFalhou(resposta?.workflow_runs, nomeWorkflow);
}

export function validarImplementacao(saida) {
  const lida = lerSaidaEstruturada(saida);
  if (!lida.ok) return lida;
  const valor = lida.valor;
  const erros = validarSchema(valor, IMPLEMENTACAO_SCHEMA);
  if (erros.length) return { ok: false, erros };
  if (!valor.titulo_pr.trim()) erros.push('titulo_pr vazio');
  if (!valor.resumo.trim()) erros.push('resumo vazio');
  if (!valor.mensagem_telegram.trim()) erros.push('mensagem_telegram vazia');
  if (valor.status !== 'nao_consegui' && valor.arquivos.length === 0) erros.push('status pronto/parcial exige arquivos');
  return erros.length ? { ok: false, erros } : { ok: true, valor };
}

/**
 * Nomes que a API de compare lista para a obra (files): o de cada arquivo e, numa renomeação, também o de antes (tirar
 * um protegido do lugar também é mexer nele). Entrada sem nome entra como está e a conferência a conta como protegida.
 */
export function nomesDaComparacao(arquivos) {
  return (arquivos ?? []).flatMap((f) => (f?.previous_filename == null
    ? [f?.filename]
    : [f?.filename, f.previous_filename]));
}

function caminhoComparacao(base, branch) {
  const codificar = (ref) => ref.split('/').map(encodeURIComponent).join('/');
  return `${caminhoRepo()}/compare/${codificar(base)}...${codificar(branch)}`;
}

function falhar(motivo) {
  escreverSaida('motivo', truncar(umaLinha(motivo), 300));
  throw new Error(motivo);
}

async function main() {
  const config = lerConfig();
  const numero = inteiroPositivo(process.env.ISSUE, 'ISSUE');
  const branch = String(process.env.BRANCH ?? '');
  if (!ehBranchDaEsteira(branch)) {
    falhar(`branch inválida (não é uma branch da esteira): ${nomeSeguro(branch.slice(0, 80))}`);
  }
  const base = config.branches.base;

  // Texto do Claude vira PR público, comentário e aviso: segredo achado = não publica (fail-closed).
  const segredos = acharSegredos(process.env.SAIDA);
  if (segredos.length) falhar(`a saída da implementação parece conter um segredo (${segredos.join(', ')}); não publiquei nada`);

  const validacao = validarImplementacao(process.env.SAIDA);
  if (!validacao.ok) falhar(`saída da implementação inválida: ${validacao.erros.slice(0, 3).join('; ')}`);
  const saida = validacao.valor;
  if (saida.status === 'nao_consegui') falhar(`o Claude não conseguiu implementar: ${truncar(umaLinha(saida.resumo), 200)}`);

  let comparacao;
  try {
    comparacao = await gh('GET', caminhoComparacao(base, branch));
  } catch (erro) {
    if (erro.status === 404) falhar(`a branch ${branch} não chegou ao GitHub (o push não aconteceu)`);
    throw erro;
  }
  if (!comparacao.ahead_by) falhar(`a branch ${branch} não tem commits além da ${base}`);
  // Segunda linha de defesa (a primeira é o git diff do caminhos.mjs no passo anterior, que não tem o teto de
  // 300 arquivos da API de compare). Com 300 ou mais arquivos a lista da API vem cortada: falha fechada.
  if ((comparacao.files ?? []).length >= 300) falhar(`a obra mexeu em 300 arquivos ou mais; confira à mão a branch ${branch}`);
  const proibidos = arquivosProibidos(nomesDaComparacao(comparacao.files), config.caminhos.protegidos);
  // O nome vem cru da API e vai para comentário público: nomeSeguro.
  if (proibidos.length) falhar(`a obra mexeu em arquivo proibido: ${proibidos.slice(0, 3).map(nomeSeguro).join(', ')}`);

  const issue = await gh('GET', `${caminhoRepo()}/issues/${numero}`);
  const titulo = montarTituloPR(saida.titulo_pr, tipoAtual(issue.labels), numero);
  const corpo = montarCorpoPR(saida, numero);
  const dono = repo().split('/')[0];
  const abertos = await gh('GET', `${caminhoRepo()}/pulls?state=open&head=${encodeURIComponent(`${dono}:${branch}`)}`);

  let pr = Array.isArray(abertos) && abertos[0] ? abertos[0] : null;
  if (!pr) {
    try {
      pr = await gh('POST', `${caminhoRepo()}/pulls`, {
        title: titulo,
        head: branch,
        base,
        body: corpo,
        draft: saida.status === 'parcial',
        maintainer_can_modify: true,
      });
    } catch (erro) {
      const link = `${urlServidor()}/${repo()}/compare/${base}...${branch}?expand=1`;
      falhar(`os commits estão em ${branch}, mas o GitHub não deixou abrir o PR (${erro.status ?? 'erro'}). Abra à mão: ${link}`);
    }
  }

  const labelsPR = nomesLabels(issue.labels).filter((n) => /^tamanho:[PMG]$/.test(n) || n === 'tipo:feature' || n === 'tipo:fix');
  if (labelsPR.length) await gh('POST', `${caminhoRepo()}/issues/${pr.number}/labels`, { labels: labelsPR });
  await trocarEstado(numero, 'esteira:pr-aberto', { labelsAtuais: issue.labels });
  await gh('POST', `${caminhoRepo()}/issues/${numero}/comments`, { body: comentarioPR(pr.html_url, saida.status === 'parcial') });

  const ciFalhou = pr.head?.sha ? await conferirCiDoPush(pr.head.sha, config.ci.workflow) : false;
  const avisoBase = avisoPR(saida, { numero, titulo: issue.title, urlPR: pr.html_url });
  const aviso = ciFalhou
    ? `${avisoBase}\nA CI do push já tinha falhado antes de o PR abrir; a correção automática não rodou. Comente @claude no PR ou corrija à mão.`
    : avisoBase;

  console.log(`PR #${pr.number} aberto para a issue #${numero}${ciFalhou ? ' (CI do push já falhou)' : ''}`);
  escreverSaida('pr', pr.number);
  escreverSaida('aviso', truncar(aviso, 3500));
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
