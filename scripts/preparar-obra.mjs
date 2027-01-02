// Primeira fase da obra (sem Claude): decide se implementa, e prepara estado, comentário e branch.
//   G → comentário "grande" e para | dependência aberta → esteira:bloqueada e para
//   sem proposta / proposta editada depois do PO / sem tamanho / tamanho fora da config → alerta e para
//   senão → esteira:implementando, comentário "comecei", branch esteira/<n>-<slug> (o tipo vai no título do PR)
// CLI: node preparar-obra.mjs <n>  (env ESTEIRA_CONFIG)
//   saídas: seguir, branch, base, acao, aviso, hash; estado_mudou=true logo antes de trocar o label para
//   esteira:implementando (daí em diante, o estado pode ter mudado, mesmo pela metade: o label novo entra antes de o
//   velho sair) e motivo, se o comentário "comecei" falhar depois. Com estado_mudou, o concluir roda mesmo com este
//   passo vermelho e pausa a issue com o motivo (sem ele, a issue ficaria parada em "implementando").

import { lerConfig } from './config.mjs';
import {
  PREFIXO_BRANCH,
  caminhoRepo,
  ehBranchDaEsteira,
  ehExecucaoDireta,
  escreverSaida,
  extrairPartes,
  gh,
  hashProposta,
  inteiroPositivo,
  paginar,
  repo,
  rodarCli,
  separarProposta,
  slug,
  tamanhoAtual,
  trocarEstado,
  ultimoHashProposta,
  urlRun,
} from './lib.mjs';
import { dependenciasAbertas, estadosDasDependencias, extrairDependencias } from './dependencias.mjs';
import {
  avisoBloqueada,
  avisoComecei,
  avisoGrande,
  avisoSimples,
  comentarioAlerta,
  comentarioBloqueada,
  comentarioComecei,
  comentarioGrande,
} from './mensagens.mjs';

/**
 * Branch da obra: esteira/<n>-<slug>, sempre com o prefixo fixo (o tipo fica no título do PR e nos labels). Um nome
 * fora da regra (número inválido) lança, em vez de sair uma branch que o resto da esteira recusaria depois.
 */
export function nomeBranch(numero, titulo) {
  const nome = `${PREFIXO_BRANCH}${numero}-${slug(titulo)}`;
  if (!ehBranchDaEsteira(nome)) {
    throw new Error(`número de issue inválido para a branch: ${String(numero).slice(0, 20)}`);
  }
  return nome;
}

/** Nome livre: se o nome já existe (tentativa anterior), usa -t2, -t3... (a branch nova nasce da base do config). */
export function escolherBranch(base, existentes) {
  const nomes = new Set(existentes ?? []);
  if (!nomes.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const candidato = `${base}-t${i}`;
    if (!nomes.has(candidato)) return candidato;
  }
  throw new Error(`branches demais para ${base}`);
}

/** Motivo da pausa quando o comentário "comecei" falha depois da troca do label (vai para o concluir). */
export const MOTIVO_SEM_COMECEI = 'a issue foi marcada como em implementação, mas o comentário de início da obra falhou';

export const MENSAGEM_PROPOSTA_EDITADA = 'A proposta no corpo da issue foi editada depois que o PO a escreveu (ou não tem a marca do PO). '
  + 'Não implemento texto que ninguém aprovou. Comente pedindo para o PO refazer a proposta e aprove de novo.';

/**
 * A recusa de um tamanho que a config não implementa sozinha (implementar_tamanhos), com o que fazer. A config é
 * relida da branch padrão a cada "aprovado", e numa issue em esteira:proposta um comentário que não começa com
 * "aprovado" vira pedido de mudança ao PO. Por isso há dois caminhos: pedir outra proposta ou mudar a config, e nos
 * dois responder "aprovado" de novo. Pedir uma proposta menor só aparece quando a config implementa um tamanho menor
 * (o G tem fluxo próprio e nunca chega aqui). O texto vai no comentário e no aviso: "na issue", nunca "aqui". Sem o
 * caminho do arquivo: só os scripts que leem o config o citam (config.test).
 */
export function mensagemTamanhoNaoPermitido(tamanho, permitidos) {
  const mudarConfig = `ponha "${tamanho}" em implementar_tamanhos na config (num PR seu) e responda "aprovado" de novo`;
  const caminhos = tamanho === 'M' && permitidos.includes('P')
    ? `comente na issue pedindo ao PO uma proposta menor e responda "aprovado" à nova, ou ${mudarConfig}`
    : mudarConfig;
  return `Esta proposta é ${tamanho}, e a config da esteira só implementa sozinha ${permitidos.join(' e ')}. `
    + `Para seguir, ${caminhos}.`;
}

/**
 * Decisão pura da obra.
 * hashAprovado: hash que a esteira gravou no comentário da última proposta (ultimoHashProposta).
 */
export function planejarObra({ numero, titulo, corpo, labels, abertas, config, hashAprovado }) {
  if (!separarProposta(corpo).proposta) {
    return { acao: 'sem_proposta', mensagem: 'Não achei a proposta no corpo da issue. Rode a triagem antes de aprovar.' };
  }
  // O corpo da issue é editável pelo autor (inclusive um estranho): fail-closed se o bloco não é o do PO.
  if (!hashAprovado || hashProposta(corpo) !== hashAprovado) {
    return { acao: 'proposta_editada', mensagem: MENSAGEM_PROPOSTA_EDITADA };
  }
  const tamanho = tamanhoAtual(labels);
  if (!tamanho) return { acao: 'sem_tamanho', mensagem: 'A issue está sem label tamanho:P/M/G. Rode a triagem antes de aprovar.' };
  if (tamanho === 'G') return { acao: 'grande', partes: extrairPartes(corpo) };
  if (!config.implementar_tamanhos.includes(tamanho)) {
    const mensagem = mensagemTamanhoNaoPermitido(tamanho, config.implementar_tamanhos);
    return { acao: 'tamanho_nao_permitido', mensagem };
  }
  if (abertas.length) return { acao: 'bloqueada', abertas };
  return { acao: 'implementar', branch: nomeBranch(numero, titulo) };
}

async function branchesExistentes(prefixo) {
  const caminho = prefixo.split('/').map(encodeURIComponent).join('/');
  const refs = await gh('GET', `${caminhoRepo()}/git/matching-refs/heads/${caminho}`);
  return (refs ?? []).map((r) => String(r.ref).replace(/^refs\/heads\//, ''));
}

async function comentar(numero, corpo) {
  await gh('POST', `${caminhoRepo()}/issues/${numero}/comments`, { body: corpo });
}

async function main() {
  const numero = inteiroPositivo(process.argv[2], 'issue');
  const config = lerConfig();
  const issue = await gh('GET', `${caminhoRepo()}/issues/${numero}`);
  const dados = { repositorio: repo(), numero, titulo: issue.title, urlIssue: issue.html_url };
  const comentarios = await paginar(`${caminhoRepo()}/issues/${numero}/comments`);
  const hashAprovado = ultimoHashProposta(comentarios);
  // Dependências lidas do MESMO corpo cujo hash é conferido (sem segunda leitura da issue).
  const deps = extrairDependencias(issue.body, numero);
  const abertas = dependenciasAbertas(deps, await estadosDasDependencias(deps, { config }));
  const plano = planejarObra({
    numero, titulo: issue.title, corpo: issue.body, labels: issue.labels, abertas, config, hashAprovado,
  });

  let seguir = false;
  let branch = '';
  let aviso = '';
  if (plano.acao === 'grande') {
    const partes = plano.partes.length ? plano.partes : ['(veja a proposta na issue)'];
    await comentar(numero, comentarioGrande(partes, { hash: hashAprovado }));
    aviso = avisoGrande(partes, dados);
  } else if (plano.acao === 'bloqueada') {
    await trocarEstado(numero, 'esteira:bloqueada', { labelsAtuais: issue.labels });
    await comentar(numero, comentarioBloqueada(plano.abertas));
    aviso = avisoBloqueada(plano.abertas, dados);
  } else if (plano.acao === 'implementar') {
    branch = escolherBranch(plano.branch, await branchesExistentes(plano.branch));
    // Antes da troca: se ela falhar pela metade (o label novo entrou, o velho não saiu), o concluir ainda pausa.
    escreverSaida('estado_mudou', 'true');
    await trocarEstado(numero, 'esteira:implementando', { labelsAtuais: issue.labels });
    try {
      await comentar(numero, comentarioComecei(branch, urlRun()));
    } catch (erro) {
      escreverSaida('motivo', MOTIVO_SEM_COMECEI);
      throw erro;
    }
    aviso = avisoComecei(branch, dados);
    seguir = true;
  } else {
    await comentar(numero, comentarioAlerta(plano.mensagem));
    aviso = avisoSimples(plano.mensagem, dados);
  }

  console.log(`obra #${numero}: ${plano.acao}${branch ? ` (${branch})` : ''}`);
  escreverSaida('acao', plano.acao);
  escreverSaida('seguir', seguir ? 'true' : 'false');
  escreverSaida('branch', branch);
  escreverSaida('base', config.branches.base);
  escreverSaida('aviso', aviso);
  // O contexto do Claude confere de novo este hash (a issue pode ser editada entre um passo e outro).
  escreverSaida('hash', seguir ? hashAprovado : '');
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
