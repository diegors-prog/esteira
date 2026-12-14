// Montagem de comentários (GitHub, markdown) e avisos (Telegram, texto puro) — contrato §4, §10 e §11.
// Tudo puro: recebe dados, devolve texto.

import {
  PROPOSTA_FIM,
  PROPOSTA_INICIO,
  linhaAviso,
  limparTextoLivre,
  marcadorBot,
  neutralizarFechamentos,
  truncar,
  umaLinha,
} from './lib.mjs';

export const MAX_AVISO = 3500;

/** Junta as linhas do aviso (sem vazias nas pontas) e corta em 3500 caracteres. */
export function finalizarAviso(linhas) {
  const texto = linhas
    .filter((l) => l !== null && l !== undefined)
    .map((l) => String(l))
    .join('\n')
    .trim();
  return truncar(texto, MAX_AVISO);
}

function livre(texto) {
  return neutralizarFechamentos(limparTextoLivre(texto));
}

function semCrase(texto) {
  return String(texto ?? '').replace(/`/g, "'");
}

function plural(n, singular, pluralTexto) {
  return n === 1 ? singular : pluralTexto;
}

function resumoEspecialistas(pareceres) {
  const lista = (pareceres ?? []).map((p) => `${umaLinha(p.especialista)} ${p.veredito}`);
  return lista.length ? `Especialistas: ${lista.join(', ')}` : null;
}

// ---------------------------------------------------------------------------
// Triagem
// ---------------------------------------------------------------------------

export function comentarioPerguntas(saida, { rodada, max }) {
  const perguntas = saida.perguntas ?? [];
  const linhas = [
    marcadorBot('perguntas'),
    `### O PO tem ${perguntas.length} ${plural(perguntas.length, 'pergunta', 'perguntas')} (rodada ${rodada} de ${max})`,
    '',
    livre(saida.resumo),
    '',
  ];
  perguntas.forEach((p, i) => {
    linhas.push(`${i + 1}. **${umaLinha(livre(p.pergunta))}**`);
    linhas.push(`   Sugestão: ${umaLinha(livre(p.sugestao))}`);
    if (p.porque) linhas.push(`   _Por quê: ${umaLinha(livre(p.porque))}_`);
  });
  linhas.push('', 'Responda aqui: "sim" aceita todas as sugestões, ou "2: sua resposta".');
  return linhas.join('\n');
}

export function avisoPerguntas(saida, { numero, titulo, urlIssue }) {
  const perguntas = saida.perguntas ?? [];
  return finalizarAviso([
    linhaAviso(numero, titulo),
    `O PO tem ${perguntas.length} ${plural(perguntas.length, 'pergunta', 'perguntas')}:`,
    ...perguntas.map((p, i) => `${i + 1}) ${umaLinha(limparTextoLivre(p.pergunta))} — sugestão: ${umaLinha(limparTextoLivre(p.sugestao))}`),
    'Responda aqui: "sim" aceita todas as sugestões, ou "2: <sua resposta>".',
    urlIssue,
  ]);
}

/** extras do marcador: { hash } da proposta gravada no corpo (o implementar confere antes da obra). */
export function comentarioProposta(saida, extras = {}) {
  const linhas = [
    marcadorBot('proposta', extras),
    `### Proposta pronta (tamanho ${saida.tamanho}, ${saida.tipo})`,
    '',
    livre(saida.resumo),
    '',
    'A proposta completa está no corpo desta issue.',
  ];
  const especialistas = resumoEspecialistas(saida.pareceres);
  if (especialistas) {
    linhas.push('', `**${especialistas}**`, '', '<details><summary>Pareceres</summary>', '');
    for (const p of saida.pareceres) {
      linhas.push(`- **${umaLinha(p.especialista)}** (${p.veredito}): ${umaLinha(livre(p.resumo))}`);
    }
    linhas.push('', '</details>');
  }
  linhas.push('', 'Responda "aprovado" para implementar, ou diga o que mudar.');
  return linhas.join('\n');
}

export function avisoProposta(saida, { numero, titulo, urlIssue }) {
  return finalizarAviso([
    linhaAviso(numero, titulo),
    `Proposta pronta (tamanho ${saida.tamanho}, ${saida.tipo}).`,
    limparTextoLivre(saida.mensagem_telegram),
    resumoEspecialistas(saida.pareceres),
    'Responda "aprovado" para implementar, ou diga o que mudar.',
    urlIssue,
  ]);
}

export function comentarioGrande(partes, extras = {}) {
  return [
    marcadorBot('grande', extras),
    '### É grande para um PR só',
    '',
    `Dividi em ${partes.length} ${plural(partes.length, 'parte', 'partes')}:`,
    '',
    ...partes.map((p, i) => `${i + 1}. ${umaLinha(livre(p))}`),
    '',
    'Mande cada parte como uma ideia nova.',
  ].join('\n');
}

export function avisoGrande(partes, { numero, titulo, urlIssue }) {
  return finalizarAviso([
    linhaAviso(numero, titulo),
    `É grande para um PR só. Dividi em ${partes.length} ${plural(partes.length, 'parte', 'partes')}:`,
    ...partes.map((p, i) => `${i + 1}) ${umaLinha(limparTextoLivre(p))}`),
    'Mande cada parte como uma ideia nova.',
    urlIssue,
  ]);
}

export function comentarioRecusa(saida) {
  return [
    marcadorBot('recusa'),
    '### O PO não vai seguir com esta',
    '',
    livre(saida.motivo_recusa),
  ].join('\n');
}

export function avisoRecusa(saida, { numero, titulo, urlIssue }) {
  return finalizarAviso([
    linhaAviso(numero, titulo),
    `O PO não vai seguir com esta: ${umaLinha(limparTextoLivre(saida.motivo_recusa))}`,
    urlIssue,
  ]);
}

// ---------------------------------------------------------------------------
// Bloco da proposta (corpo da issue)
// ---------------------------------------------------------------------------

export function montarBlocoProposta(saida) {
  const p = saida.proposta;
  const linhas = [
    PROPOSTA_INICIO,
    '## Proposta da esteira',
    '',
    `**Tamanho:** ${saida.tamanho} · **Tipo:** ${saida.tipo}`,
    '',
    livre(saida.resumo),
    '',
    '### Objetivo',
    livre(p.objetivo),
    '',
    '### O que muda',
    livre(p.o_que_muda),
    '',
    '### Como',
    livre(p.como),
    '',
    '### Arquitetura e padrões',
    ...(p.arquitetura_padroes?.length
      ? p.arquitetura_padroes.map((a) => `- **${umaLinha(livre(a.padrao))}** em \`${semCrase(umaLinha(a.onde))}\` — ${umaLinha(livre(a.porque))}`)
      : ['- nenhum padrão novo']),
    '',
    '### Fora do escopo',
    livre(p.fora_do_escopo),
    '',
    '### Riscos',
    livre(p.riscos),
    '',
    '### Como testar',
    livre(p.como_testar),
    '',
    '### Critérios de aceite',
    ...(p.criterios_aceite?.length ? p.criterios_aceite.map((c) => `- [ ] ${umaLinha(livre(c))}`) : ['- [ ] (nenhum)']),
  ];
  if (p.partes?.length) {
    linhas.push('', '### Partes', ...p.partes.map((parte, i) => `${i + 1}. ${umaLinha(livre(parte))}`));
  }
  if (saida.depende_de?.length) {
    linhas.push('', `Depende de: ${saida.depende_de.map((n) => `#${n}`).join(', ')}`);
  }
  linhas.push(PROPOSTA_FIM);
  return linhas.join('\n');
}

/** Insere (no fim) ou substitui o bloco da proposta; o texto de quem pediu fica acima, intocado. */
export function aplicarBlocoProposta(corpo, bloco) {
  const texto = String(corpo ?? '');
  const inicio = texto.indexOf(PROPOSTA_INICIO);
  if (inicio === -1) {
    const original = texto.trimEnd();
    return original ? `${original}\n\n${bloco}\n` : `${bloco}\n`;
  }
  const fim = texto.indexOf(PROPOSTA_FIM, inicio);
  const depois = fim === -1 ? '' : texto.slice(fim + PROPOSTA_FIM.length);
  return `${texto.slice(0, inicio)}${bloco}${depois}`;
}

// ---------------------------------------------------------------------------
// Implementação
// ---------------------------------------------------------------------------

export function comentarioBloqueada(abertas) {
  const refs = abertas.map((n) => `#${n}`).join(', ');
  return [
    marcadorBot('bloqueada'),
    `Aprovada, mas depende de ${refs} (${plural(abertas.length, 'aberta', 'abertas')}). Começo assim que ${plural(abertas.length, 'ela fechar', 'elas fecharem')}.`,
  ].join('\n');
}

export function avisoBloqueada(abertas, { numero, titulo, urlIssue }) {
  const refs = abertas.map((n) => `#${n}`).join(', ');
  return finalizarAviso([
    linhaAviso(numero, titulo),
    `Aprovada, mas depende de ${refs} (${plural(abertas.length, 'aberta', 'abertas')}). Começo assim que ${plural(abertas.length, 'ela fechar', 'elas fecharem')}.`,
    urlIssue,
  ]);
}

export function comentarioComecei(branch, runUrl) {
  return [
    marcadorBot('comecei'),
    `Comecei a implementar na branch \`${semCrase(branch)}\`.${runUrl ? ` [Execução](${runUrl})` : ''}`,
    '',
    'Aviso aqui quando o PR abrir.',
  ].join('\n');
}

export function avisoComecei(branch, { numero, titulo }) {
  return finalizarAviso([
    linhaAviso(numero, titulo),
    `Comecei a implementar (branch ${branch}). Te aviso quando o PR abrir.`,
  ]);
}

export function comentarioAlerta(texto) {
  return [marcadorBot('alerta'), texto].join('\n');
}

export function avisoSimples(texto, { numero, titulo, urlIssue }) {
  return finalizarAviso([linhaAviso(numero, titulo), texto, urlIssue]);
}

/** Título do PR em Conventional Commits, terminando com (#n), até 72 caracteres. */
export function montarTituloPR(titulo, tipo, numero) {
  const conventional = /^(feat|fix|refactor|perf|docs|test|chore|style|build|ci)(\([^)]+\))?!?: \S/;
  let t = umaLinha(limparTextoLivre(titulo)).replace(/\s*\(#\d+\)\s*$/, '');
  if (!t) t = 'implementa a issue';
  if (!conventional.test(t)) t = `${tipo === 'fix' ? 'fix' : 'feat'}: ${t}`;
  const sufixo = ` (#${numero})`;
  return `${truncar(t, 72 - sufixo.length)}${sufixo}`;
}

/** Corpo do PR (contrato §10). */
export function montarCorpoPR(saida, numero) {
  const padroes = saida.arquitetura_padroes?.length
    ? saida.arquitetura_padroes.map((a) => `- **${umaLinha(livre(a.padrao))}** em \`${semCrase(umaLinha(a.onde))}\` — ${umaLinha(livre(a.porque))}`)
    : ['- nenhum padrão novo'];
  const arquivos = saida.arquivos?.length
    ? saida.arquivos.map((a) => `- \`${semCrase(umaLinha(a.caminho))}\` — ${umaLinha(livre(a.mudanca))}`)
    : ['- (nenhum listado)'];
  const pendencias = livre(saida.pendencias);
  return [
    marcadorBot('pr'),
    '## O que mudou',
    livre(saida.resumo),
    '',
    '## Como foi feito',
    livre(saida.como),
    '',
    '## Arquitetura e padrões',
    ...padroes,
    '',
    '## Arquivos',
    ...arquivos,
    '',
    '## Testes',
    `\`${semCrase(umaLinha(saida.testes.comando))}\` → ${saida.testes.passou ? 'passou ✅' : 'falhou ❌'}`,
    livre(saida.testes.detalhes),
    '',
    '## Como testar',
    livre(saida.como_testar),
    '',
    '## Riscos',
    livre(saida.riscos),
    '',
    '## Pendências',
    pendencias || 'nenhuma',
    '',
    `Closes #${numero}`,
    '',
    '---',
    `_Aberto pela esteira a partir da issue #${numero}. Revisão e merge são humanos._`,
  ].join('\n');
}

export function comentarioPR(urlPR, parcial) {
  return [
    marcadorBot('pr'),
    `PR aberto: ${urlPR}${parcial ? ' (rascunho: ficou parcial, veja as pendências)' : ''}`,
    '',
    'Revisão e merge são humanos.',
  ].join('\n');
}

export function avisoPR(saida, { numero, titulo, urlPR }) {
  return finalizarAviso([
    linhaAviso(numero, titulo),
    `PR aberto: ${urlPR}`,
    limparTextoLivre(saida.mensagem_telegram),
    saida.status === 'parcial' ? 'Ficou parcial (PR em rascunho): veja as pendências no PR.' : null,
    saida.testes.passou ? 'Testes: passaram ✅' : 'Testes: falharam ❌ (veja o PR)',
    'Revisão e merge são seus.',
  ]);
}

// ---------------------------------------------------------------------------
// Pausa e CI
// ---------------------------------------------------------------------------

export const ETAPAS_ISSUE = Object.freeze(['triagem', 'implementar']);
export const ETAPAS_PR = Object.freeze(['ajustar', 'corrigir-ci']);

export function montarPausa({ etapa, motivo, runUrl, linha }) {
  const curto = umaLinha(truncar(umaLinha(motivo) || 'erro inesperado', 300)).replace(/[.\s]+$/, '');
  const ehIssue = ETAPAS_ISSUE.includes(etapa);
  const instrucao = ehIssue
    ? 'Responda "tentar de novo" quando quiser.'
    : 'Comente @claude no PR com uma orientação quando quiser.';
  const comentario = [
    marcadorBot('pausa', { etapa }),
    `Parei: ${curto}.`,
    '',
    instrucao.replace('@claude', '`@claude`'),
    runUrl ? `\n[Execução](${runUrl})` : '',
  ].join('\n').trimEnd();
  const aviso = finalizarAviso([linha, `Parei: ${curto}. ${instrucao}`, runUrl || null]);
  return { comentario, aviso };
}

export function comentarioCi(acao, { runUrl, mudou }) {
  if (acao === 'corrigi') {
    return [
      marcadorBot('ci', { acao: 'corrigi' }),
      `A CI falhou ([log](${runUrl})). ${mudou ? 'Tentei corrigir com um commit nesta branch.' : 'Olhei, mas não enviei commit novo: precisa de você.'}`,
    ].join('\n');
  }
  return [
    marcadorBot('ci', { acao: 'de-novo' }),
    `A CI falhou de novo depois da correção ([log](${runUrl})). Precisa de você: comente \`@claude\` com uma orientação ou corrija à mão.`,
  ].join('\n');
}

export function avisoCi(acao, { linha, pr, urlPR, runUrl, mudou }) {
  if (acao === 'corrigi') {
    return finalizarAviso([
      linha,
      `A CI falhou no PR #${pr}; tentei corrigir: ${urlPR}`,
      mudou ? null : 'Não enviei commit novo; precisa de você.',
    ]);
  }
  return finalizarAviso([linha, `A CI falhou de novo depois da correção; precisa de você: ${runUrl}`]);
}

/**
 * mudou = o topo da branch do PR mudou durante o ajuste (fail-closed: sem commit novo, não diz "ajustei").
 * Sem commit novo, aponta para o resumo da execução: se o ajuste devia ter mudado algo, o gancho de envio diz lá
 * se a branch foi enviada e por quê.
 */
export function avisoAjuste({ linha, pr, urlPR, mudou, runUrl }) {
  if (mudou) return finalizarAviso([linha, `Ajustei o PR #${pr}: ${urlPR}`]);
  const resumo = runUrl ? ` Se eu devia ter mudado algo, o resumo da execução diz se o envio falhou: ${runUrl}` : '';
  return finalizarAviso([linha, `Respondi no PR #${pr}, sem commit novo: ${urlPR}.${resumo}`]);
}
