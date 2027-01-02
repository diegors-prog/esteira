// Aplica a saída estruturada da triagem (contrato §9.1) na issue: valida ANTES de escrever qualquer coisa.
// Saída inválida → escreve "motivo" e falha (o workflow pausa a issue com esse motivo).
// Issue que fechou enquanto o PO trabalhava → não escreve nada nela, sem aviso, e sai 0 com um notice.
// CLI (env): ESTEIRA_CONFIG, SAIDA, ISSUE, RODADA  → saídas: aviso (sucesso) | motivo (falha)

import { lerConfig } from './config.mjs';
import {
  ESTADOS,
  acharSegredos,
  aplicarPlanoLabels,
  caminhoRepo,
  comandoAnotacao,
  ehExecucaoDireta,
  escreverSaida,
  gh,
  hashProposta,
  inteiroPositivo,
  juntarPlanos,
  planoTrocaEstado,
  planoTrocaGrupo,
  repo,
  rodarCli,
  truncar,
} from './lib.mjs';
import {
  aplicarBlocoProposta,
  avisoGrande,
  avisoPerguntas,
  avisoProposta,
  avisoRecusa,
  comentarioGrande,
  comentarioPerguntas,
  comentarioProposta,
  comentarioRecusa,
} from './mensagens.mjs';
import { TRIAGEM_SCHEMA, lerSaidaEstruturada, validarSchema } from './schemas.mjs';

function vazio(texto) {
  return typeof texto !== 'string' || !texto.trim();
}

/**
 * Valida a saída da triagem: schema + regras do contrato.
 * Devolve { ok: true, valor } ou { ok: false, erros }.
 */
export function validarTriagem(saida, { rodada, max, numero = null } = {}) {
  const lida = lerSaidaEstruturada(saida);
  if (!lida.ok) return lida;
  const valor = lida.valor;
  const erros = validarSchema(valor, TRIAGEM_SCHEMA);
  if (erros.length) return { ok: false, erros };

  if (vazio(valor.titulo_curto)) erros.push('titulo_curto vazio');
  if (vazio(valor.resumo)) erros.push('resumo vazio');
  if (vazio(valor.mensagem_aviso)) erros.push('mensagem_aviso vazia');

  if (valor.acao === 'perguntar') {
    const n = valor.perguntas?.length ?? 0;
    if (n < 1 || n > 5) erros.push('perguntar exige de 1 a 5 perguntas');
    if ((valor.perguntas ?? []).some((p) => vazio(p.pergunta) || vazio(p.sugestao))) {
      erros.push('toda pergunta precisa de texto e sugestão');
    }
    if (Number.isInteger(rodada) && Number.isInteger(max) && rodada >= max) {
      erros.push(`rodada ${rodada} é a última (máximo ${max}): o PO não pode perguntar de novo, tem que propor`);
    }
  }
  if (valor.acao === 'propor') {
    if (!valor.proposta) erros.push('propor exige proposta');
    if (valor.tamanho === 'G' && (valor.proposta?.partes?.filter((p) => !vazio(p)).length ?? 0) < 2) {
      erros.push('tamanho G exige proposta.partes com 2 ou mais partes');
    }
  }
  if (valor.acao === 'recusar' && vazio(valor.motivo_recusa)) erros.push('recusar exige motivo_recusa');

  for (const n of valor.depende_de ?? []) {
    if (!Number.isInteger(n) || n < 1) erros.push(`depende_de tem número inválido: ${n}`);
    else if (numero !== null && n === numero) erros.push('depende_de não pode citar a própria issue');
  }
  return erros.length ? { ok: false, erros } : { ok: true, valor };
}

/**
 * Plano de efeitos da triagem (puro): o que escrever no corpo, labels e comentário, e o aviso.
 * corpoNovo = null quando o corpo não muda. repositorio (dono/repo) vai na 1ª linha do aviso; sem ele, lança.
 */
export function planejarTriagem({ saida, repositorio, numero, titulo, corpo, urlIssue, rodada, max, labelsAtuais }) {
  const dados = { repositorio, numero, titulo, urlIssue };
  let estado;
  let corpoNovo = null;
  let comentario;
  let aviso;

  if (saida.acao === 'perguntar') {
    estado = 'esteira:perguntas';
    comentario = comentarioPerguntas(saida, { rodada, max });
    aviso = avisoPerguntas(saida, dados);
  } else if (saida.acao === 'recusar') {
    estado = 'esteira:recusada';
    comentario = comentarioRecusa(saida);
    aviso = avisoRecusa(saida, dados);
  } else {
    estado = 'esteira:proposta';
    corpoNovo = aplicarBlocoProposta(corpo, saida);
    // O hash vai no marcador do comentário (só o bot edita): o implementar confere que o bloco no corpo
    // da issue (que o autor da issue pode editar) ainda é o que o PO escreveu e a pessoa aprovou.
    const extras = { hash: hashProposta(corpoNovo) };
    if (saida.tamanho === 'G') {
      const partes = saida.proposta.partes.filter((p) => !vazio(p));
      comentario = comentarioGrande(partes, extras);
      // A mensagem_aviso vai junto: em G ela leva a premissa ou o risco, como numa proposta.
      aviso = avisoGrande(partes, dados, saida);
    } else {
      comentario = comentarioProposta(saida, extras);
      aviso = avisoProposta(saida, dados);
    }
  }

  const labels = juntarPlanos(
    planoTrocaEstado(labelsAtuais, estado),
    planoTrocaGrupo(labelsAtuais, (n) => n.startsWith('tamanho:'), `tamanho:${saida.tamanho}`),
    planoTrocaGrupo(labelsAtuais, (n) => n.startsWith('tipo:'), `tipo:${saida.tipo}`),
  );
  if (!ESTADOS.includes(estado)) throw new Error(`estado inválido: ${estado}`);
  return { estado, corpoNovo, comentario, aviso, labels };
}

/** Confere na API que cada dependência existe e é issue (não PR). Número inventado = saída inválida. */
async function conferirDependencias(numeros) {
  const erros = [];
  const ids = new Map();
  for (const n of numeros) {
    try {
      const issue = await gh('GET', `${caminhoRepo()}/issues/${n}`);
      if (issue.pull_request) erros.push(`depende_de cita #${n}, que é um PR`);
      else ids.set(n, issue.id);
    } catch (erro) {
      if (erro.status !== 404 && erro.status !== 410) throw erro;
      erros.push(`depende_de cita #${n}, que não existe`);
    }
  }
  return { erros, ids };
}

/** Registro extra na API nativa de dependências (blocked_by). Não é fonte da verdade: falha vira aviso. */
async function registrarDependenciasNativas(numero, ids) {
  for (const [n, id] of ids) {
    try {
      await gh('POST', `${caminhoRepo()}/issues/${numero}/dependencies/blocked_by`, { issue_id: id });
    } catch (erro) {
      if (erro.status === 422) continue; // já registrada
      console.log(`::warning::não registrei #${n} como dependência nativa (${erro.status ?? erro.message}); vale a linha "Depende de"`);
    }
  }
}

function falhar(motivo) {
  escreverSaida('motivo', truncar(motivo, 300));
  throw new Error(motivo);
}

async function main() {
  const config = lerConfig();
  const numero = inteiroPositivo(process.env.ISSUE, 'ISSUE');
  const rodada = inteiroPositivo(process.env.RODADA, 'RODADA');
  const max = config.rodadas_perguntas;

  // Antes de qualquer escrita: texto do Claude vira comentário público e aviso. Segredo achado = não publica.
  const segredos = acharSegredos(process.env.SAIDA);
  if (segredos.length) falhar(`a saída do PO parece conter um segredo (${segredos.join(', ')}); não publiquei nada`);

  const validacao = validarTriagem(process.env.SAIDA, { rodada, max, numero });
  if (!validacao.ok) falhar(`saída do PO inválida: ${validacao.erros.slice(0, 3).join('; ')}`);
  const saida = validacao.valor;

  const deps = await conferirDependencias(saida.depende_de ?? []);
  if (deps.erros.length) falhar(`saída do PO inválida: ${deps.erros.join('; ')}`);

  const issue = await gh('GET', `${caminhoRepo()}/issues/${numero}`);
  // A triagem roda na fila esteira-conversa e pode terminar depois que a issue fechou (o fechamento tira o label de
  // estado): escrever agora devolveria um label à issue fechada. Sem a saída aviso, o workflow não avisa nem pausa.
  if (issue.state !== 'open') {
    console.log(comandoAnotacao('notice', `a #${numero} fechou enquanto o PO trabalhava: não escrevi nada nela`));
    return;
  }
  const plano = planejarTriagem({
    saida,
    repositorio: repo(),
    numero,
    titulo: issue.title,
    corpo: issue.body,
    urlIssue: issue.html_url,
    rodada,
    max,
    labelsAtuais: issue.labels,
  });

  if (plano.corpoNovo !== null && plano.corpoNovo !== issue.body) {
    await gh('PATCH', `${caminhoRepo()}/issues/${numero}`, { body: plano.corpoNovo });
  }
  await aplicarPlanoLabels(numero, plano.labels);
  await gh('POST', `${caminhoRepo()}/issues/${numero}/comments`, { body: plano.comentario });
  if (saida.acao === 'propor' && deps.ids.size) await registrarDependenciasNativas(numero, deps.ids);

  console.log(`triagem aplicada: ${saida.acao} → ${plano.estado}`);
  escreverSaida('aviso', plano.aviso);
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
