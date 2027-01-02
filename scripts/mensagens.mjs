// Montagem de comentários (GitHub, markdown) e avisos (texto puro, pelo canal do config) — contrato §4, §10 e §11.
// Tudo puro: recebe dados, devolve texto. Todo aviso de issue começa pela 1ª linha com o repositório (linhaAviso), e
// os dados trazem o repositorio (o GITHUB_REPOSITORY): sem ele, o aviso lança em vez de sair sem o repositório.
// Todo texto livre do Claude passa por uma limpeza antes de sair: livre, linhaLivre e emCodigo no GitHub (sem
// marcador forjado, sem palavra de fechamento e sem menção) e textoDoAviso no aviso (sem menção para o canal).

import {
  PROPOSTA_FIM,
  PROPOSTA_INICIO,
  REFERENCIA_DE_ISSUE,
  linhaAviso,
  limparTextoLivre,
  marcadorBot,
  neutralizarFechamentos,
  neutralizarMencoes,
  neutralizarMencoesNoAviso,
  separarProposta,
  truncar,
  umaLinha,
} from './lib.mjs';

/** O único limite do aviso (o canal corta de novo se precisar, com a mesma regra). */
export const MAX_AVISO = 3500;

/** Junta as linhas do aviso (sem vazias nas pontas) e corta em MAX_AVISO caracteres, uma vez só. */
export function finalizarAviso(linhas) {
  const texto = linhas
    .filter((l) => l !== null && l !== undefined)
    .map((l) => String(l))
    .join('\n')
    .trim();
  return truncar(texto, MAX_AVISO);
}

/**
 * Texto livre do Claude num trecho de várias linhas do GitHub (o resumo, o objetivo, o motivo...), no começo de uma
 * linha: sem comentários HTML, sem palavra de fechamento e sem menção (neutralizarMencoes).
 */
function livre(texto) {
  return neutralizarMencoes(neutralizarFechamentos(limparTextoLivre(texto)));
}

/**
 * O mesmo para um trecho de uma linha só no meio de uma linha do modelo (uma pergunta, um critério, uma parte, a
 * mensagem de um commit na guarda): neutralizarMencoes no modo emLinha.
 */
export function linhaLivre(texto) {
  return neutralizarMencoes(neutralizarFechamentos(limparTextoLivre(texto)), { emLinha: true });
}

/**
 * Texto livre que a esteira mostra como código (o onde, o caminho, o comando): uma linha, sem crase, entre crases;
 * dentro do código uma menção não marca ninguém. Vazio vira "(vazio)": um "``" juntaria as crases da linha num par
 * errado.
 */
function emCodigo(texto) {
  const codigo = semCrase(umaLinha(neutralizarFechamentos(limparTextoLivre(texto))));
  return codigo ? `\`${codigo}\`` : '(vazio)';
}

/**
 * Texto livre do Claude num aviso (texto puro): sem comentários HTML, aparado e sem menção para o canal
 * (neutralizarMencoesNoAviso); vazio vira null, para não deixar linha em branco.
 */
function textoDoAviso(texto) {
  return neutralizarMencoesNoAviso(limparTextoLivre(texto)) || null;
}

function semCrase(texto) {
  return String(texto ?? '').replace(/`/g, "'");
}

function plural(n, singular, pluralTexto) {
  return n === 1 ? singular : pluralTexto;
}

/**
 * "Especialistas: ux ok, ...", ou null. O nome do especialista é texto livre do Claude (o schema não o fecha): limpar
 * é a limpeza do destino, textoDoAviso no aviso e linhaLivre no comentário.
 */
function resumoEspecialistas(pareceres, limpar) {
  const lista = (pareceres ?? []).map((p) => `${umaLinha(limpar(p.especialista))} ${p.veredito}`);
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
    linhas.push(`${i + 1}. **${linhaLivre(p.pergunta)}**`);
    linhas.push(`   Sugestão: ${linhaLivre(p.sugestao)}`);
    if (p.porque) linhas.push(`   _Por quê: ${linhaLivre(p.porque)}_`);
  });
  linhas.push('', 'Responda aqui: "sim" aceita todas as sugestões, ou "2: sua resposta".');
  return linhas.join('\n');
}

/** A mensagem_aviso ("entendi assim: …") logo depois da 1ª linha: dá para corrigir um mal-entendido pelo celular. */
export function avisoPerguntas(saida, { repositorio, numero, titulo, urlIssue }) {
  const perguntas = saida.perguntas ?? [];
  return finalizarAviso([
    linhaAviso(repositorio, numero, titulo),
    textoDoAviso(saida.mensagem_aviso),
    `O PO tem ${perguntas.length} ${plural(perguntas.length, 'pergunta', 'perguntas')}:`,
    ...perguntas.map((p, i) => `${i + 1}) ${umaLinha(textoDoAviso(p.pergunta))} — sugestão: ${umaLinha(textoDoAviso(p.sugestao))}`),
    'Responda aqui: "sim" aceita todas as sugestões, ou "2: <sua resposta>".',
    urlIssue,
  ]);
}

/**
 * O pedido de aprovação, no comentário e no aviso da proposta. A aprovação precisa COMEÇAR com o comando (ehComando,
 * do lib): "Aprovado!" e "aprovado, pode seguir" servem, mas "ok, aprovado" vira pedido de mudança ao PO.
 */
export const FRASE_APROVAR = 'Responda começando por "aprovado" para implementar, ou diga o que mudar.';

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
  const especialistas = resumoEspecialistas(saida.pareceres, linhaLivre);
  if (especialistas) {
    linhas.push('', `**${especialistas}**`, '', '<details><summary>Pareceres</summary>', '');
    for (const p of saida.pareceres) {
      linhas.push(`- **${linhaLivre(p.especialista)}** (${p.veredito}): ${linhaLivre(p.resumo)}`);
    }
    linhas.push('', '</details>');
  }
  linhas.push('', FRASE_APROVAR);
  return linhas.join('\n');
}

export function avisoProposta(saida, { repositorio, numero, titulo, urlIssue }) {
  return finalizarAviso([
    linhaAviso(repositorio, numero, titulo),
    `Proposta pronta (tamanho ${saida.tamanho}, ${saida.tipo}).`,
    textoDoAviso(saida.mensagem_aviso),
    resumoEspecialistas(saida.pareceres, textoDoAviso),
    FRASE_APROVAR,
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
    ...partes.map((p, i) => `${i + 1}. ${linhaLivre(p)}`),
    '',
    'Mande cada parte como uma ideia nova.',
  ].join('\n');
}

/**
 * saida (opcional) é a da triagem: a mensagem_aviso (o que muda e o principal risco ou premissa) vai logo depois de
 * "É grande para um PR só.", antes das partes. A obra (preparar-obra) chama sem ela, só com as partes do corpo.
 */
export function avisoGrande(partes, { repositorio, numero, titulo, urlIssue }, saida = null) {
  return finalizarAviso([
    linhaAviso(repositorio, numero, titulo),
    'É grande para um PR só.',
    textoDoAviso(saida?.mensagem_aviso),
    `Dividi em ${partes.length} ${plural(partes.length, 'parte', 'partes')}:`,
    ...partes.map((p, i) => `${i + 1}) ${umaLinha(textoDoAviso(p))}`),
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

/** O aviso leva a mensagem_aviso (o motivo, em outras palavras); o comentário na issue continua com o motivo_recusa. */
export function avisoRecusa(saida, { repositorio, numero, titulo, urlIssue }) {
  return finalizarAviso([
    linhaAviso(repositorio, numero, titulo),
    'O PO não vai seguir com esta.',
    textoDoAviso(saida.mensagem_aviso),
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
      ? p.arquitetura_padroes.map((a) => `- **${linhaLivre(a.padrao)}** em ${emCodigo(a.onde)} — ${linhaLivre(a.porque)}`)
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
    ...(p.criterios_aceite?.length ? p.criterios_aceite.map((c) => `- [ ] ${linhaLivre(c)}`) : ['- [ ] (nenhum)']),
  ];
  if (p.partes?.length) {
    linhas.push('', '### Partes', ...p.partes.map((parte, i) => `${i + 1}. ${linhaLivre(parte)}`));
  }
  if (saida.depende_de?.length) {
    linhas.push('', `Depende de: ${saida.depende_de.map((n) => `#${n}`).join(', ')}`);
  }
  linhas.push(PROPOSTA_FIM);
  return linhas.join('\n');
}

/**
 * Grava o bloco da proposta, montado aqui a partir da saída da triagem, no topo do corpo da issue, no lugar do bloco
 * anterior (onde ele estiver). O pedido vem depois, intocado: só perde as linhas em branco das pontas. No topo, o
 * GitHub lê o bloco do começo, num lugar limpo: nada do pedido muda como ele aparece. Embaixo do pedido, um HTML ou
 * uma cerca que o pedido deixasse aberta (um <details> sem linha em branco, uma aspa sem fim num atributo) engoliria
 * o código do bloco, e a menção de dentro valeria.
 */
export function aplicarBlocoProposta(corpo, saida) {
  const pedido = separarProposta(corpo).original.replace(/^(?:[ \t]*\r?\n)*/, '').trimEnd();
  const bloco = montarBlocoProposta(saida);
  return pedido ? `${bloco}\n\n${pedido}` : bloco;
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

export function avisoBloqueada(abertas, { repositorio, numero, titulo, urlIssue }) {
  const refs = abertas.map((n) => `#${n}`).join(', ');
  return finalizarAviso([
    linhaAviso(repositorio, numero, titulo),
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

export function avisoComecei(branch, { repositorio, numero, titulo }) {
  return finalizarAviso([
    linhaAviso(repositorio, numero, titulo),
    `Comecei a implementar (branch ${branch}). Te aviso quando o PR abrir.`,
  ]);
}

export function comentarioAlerta(texto) {
  return [marcadorBot('alerta'), texto].join('\n');
}

export function avisoSimples(texto, { repositorio, numero, titulo, urlIssue }) {
  return finalizarAviso([linhaAviso(repositorio, numero, titulo), texto, urlIssue]);
}

/** O prefixo Conventional Commits do título, em qualquer caixa (tipo, escopo e "!"): "feat: ", "Fix(api)!: "... */
const PREFIXO_CONVENTIONAL = /^(feat|fix|refactor|perf|docs|test|chore|style|build|ci)(\([^)]+\))?(!?): (?=\S)/i;

/**
 * Título do PR em Conventional Commits, terminando com (#n), até 72 caracteres. O título vira o do commit no merge
 * squash, e "fixes #99" ali fecharia a #99. O prefixo sai com o tipo em minúsculas e o escopo neutralizado
 * ("fix(closes #99): " fecharia); o resto passa pelo neutralizarFechamentos. Como o próprio "fix: " é palavra de
 * fechamento, uma referência logo depois dele ganha a seta: "fix: → #99 quebrou", que continua Conventional.
 */
export function montarTituloPR(titulo, tipo, numero) {
  const t = umaLinha(limparTextoLivre(titulo)).replace(/\s*\(#\d+\)\s*$/, '');
  const achado = PREFIXO_CONVENTIONAL.exec(t);
  const prefixo = achado
    ? `${achado[1].toLowerCase()}${neutralizarFechamentos(achado[2] ?? '')}${achado[3]}: `
    : `${tipo === 'fix' ? 'fix' : 'feat'}: `;
  let resto = neutralizarFechamentos(achado ? t.slice(achado[0].length) : t) || 'implementa a issue';
  if (prefixo === 'fix: ' && REFERENCIA_DE_ISSUE.test(resto)) resto = `→ ${resto}`;
  const sufixo = ` (#${numero})`;
  return `${truncar(`${prefixo}${resto}`, 72 - sufixo.length)}${sufixo}`;
}

/** Corpo do PR (contrato §10). */
export function montarCorpoPR(saida, numero) {
  const padroes = saida.arquitetura_padroes?.length
    ? saida.arquitetura_padroes.map((a) => `- **${linhaLivre(a.padrao)}** em ${emCodigo(a.onde)} — ${linhaLivre(a.porque)}`)
    : ['- nenhum padrão novo'];
  const arquivos = saida.arquivos?.length
    ? saida.arquivos.map((a) => `- ${emCodigo(a.caminho)} — ${linhaLivre(a.mudanca)}`)
    : ['- (nenhum listado)'];
  const pendencias = livre(saida.pendencias);
  // Os detalhes começam um parágrafo próprio: colados na linha do comando, uma linha "|---|" faria dela o cabeçalho
  // de uma tabela, que corta o código do comando no "|".
  const detalhes = livre(saida.testes.detalhes);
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
    `${emCodigo(saida.testes.comando)} → ${saida.testes.passou ? 'passou ✅' : 'falhou ❌'}`,
    ...(detalhes ? ['', detalhes] : ['']),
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

/** Frase do aviso do PR quando a CI do push falhou antes de o PR existir (o corrigir-ci não achou PR e não rodou). */
export const FRASE_CI_DO_PUSH_FALHOU = 'A CI do push já tinha falhado antes de o PR abrir; a correção automática não rodou. '
  + 'Comente @claude no PR ou corrija à mão.';

/** ciDoPushFalhou entra no mesmo aviso, antes do corte: o texto é cortado uma vez só, em MAX_AVISO. */
export function avisoPR(saida, { repositorio, numero, titulo, urlPR, ciDoPushFalhou = false }) {
  return finalizarAviso([
    linhaAviso(repositorio, numero, titulo),
    `PR aberto: ${urlPR}`,
    textoDoAviso(saida.mensagem_aviso),
    saida.status === 'parcial' ? 'Ficou parcial (PR em rascunho): veja as pendências no PR.' : null,
    saida.testes.passou ? 'Testes: passaram ✅' : 'Testes: falharam ❌ (veja o PR)',
    'Revisão e merge são seus.',
    ciDoPushFalhou ? FRASE_CI_DO_PUSH_FALHOU : null,
  ]);
}

// ---------------------------------------------------------------------------
// Pausa e CI
// ---------------------------------------------------------------------------

export const ETAPAS_ISSUE = Object.freeze(['triagem', 'implementar']);
export const ETAPAS_PR = Object.freeze(['ajustar', 'corrigir-ci']);

/**
 * O comentário e o aviso da pausa. onde (só no ajustar): pr ou issue, onde o pedido foi feito e onde a pausa fica; a
 * instrução diz onde comentar o próximo @claude.
 */
export function montarPausa({ etapa, motivo, runUrl, linha, onde = 'pr' }) {
  const curto = umaLinha(truncar(umaLinha(motivo) || 'erro inesperado', 300)).replace(/[.\s]+$/, '');
  const ehIssue = ETAPAS_ISSUE.includes(etapa);
  const instrucao = ehIssue
    ? 'Responda "tentar de novo" quando quiser.'
    : `Comente @claude ${onde === 'issue' ? 'na issue' : 'no PR'} com uma orientação quando quiser.`;
  // O motivo pode trazer texto de fora (um erro, a saída do Claude): no comentário e no aviso, sem marcar ninguém.
  // O "@claude" da instrução é da esteira e fica.
  const comentario = [
    marcadorBot('pausa', { etapa }),
    `Parei: ${neutralizarMencoes(curto, { emLinha: true })}.`,
    '',
    instrucao.replace('@claude', '`@claude`'),
    runUrl ? `\n[Execução](${runUrl})` : '',
  ].join('\n').trimEnd();
  const aviso = finalizarAviso([linha, `Parei: ${neutralizarMencoesNoAviso(curto)}. ${instrucao}`, runUrl || null]);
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

// ---------------------------------------------------------------------------
// Ajuste
// ---------------------------------------------------------------------------

/**
 * Comentário do fim do ajuste, onde o pedido foi feito. A 1ª linha diz o que aconteceu de fato: "Ajustei" só com
 * commit novo na branch (mudou); sem commit novo, "Respondi". Depois, o resumo e os testes da saída do Claude, com as
 * limpezas do texto livre. Se o Claude disse "ajustei" e nenhum commit novo chegou, o comentário diz isso também.
 * citarPr: o número do PR quando o comentário vai na issue (o pedido feito na issue); no PR, null.
 */
export function comentarioAjuste(saida, { mudou, runUrl, citarPr = null }) {
  const testes = saida.testes;
  // Os detalhes começam um parágrafo próprio (como no corpo do PR): colados na linha do comando, uma linha "|---|"
  // faria dela o cabeçalho de uma tabela.
  const detalhes = livre(testes.detalhes);
  return [
    marcadorBot('ajuste'),
    mudou
      ? `**Ajustei**: enviei commit novo ${citarPr ? `no PR #${citarPr}` : 'nesta branch'}.`
      : `**Respondi**, sem commit novo${citarPr ? ` no PR #${citarPr}` : ''}.`,
    !mudou && saida.status === 'ajustei' ? '_O Claude disse que ajustou, mas nenhum commit novo chegou à branch._' : null,
    '',
    livre(saida.resumo),
    '',
    testes.rodou ? `Testes: ${emCodigo(testes.comando)} → ${testes.passou ? 'passou ✅' : 'falhou ❌'}` : 'Testes: não rodaram.',
    ...(detalhes ? ['', detalhes] : []),
    runUrl ? `\n[Execução](${runUrl})` : '',
  ].filter((l) => l !== null).join('\n').trimEnd();
}

/**
 * mudou = o topo da branch do PR mudou durante o ajuste (fail-closed: sem commit novo, não diz "ajustei").
 * Sem commit novo, aponta para o resumo da execução: se o ajuste devia ter mudado algo, o gancho de envio diz lá
 * se a branch foi enviada e por quê. saida (a do Claude, já conferida): a mensagem_aviso e os testes, quando rodaram.
 * issue e urlIssue: o pedido feito na issue, onde a resposta foi comentada; no PR, null.
 */
export function avisoAjuste({ linha, pr, urlPR, mudou, runUrl, saida = null, issue = null, urlIssue = '' }) {
  const onde = issue ? 'a issue' : 'o PR';
  const extras = [
    textoDoAviso(saida?.mensagem_aviso),
    saida?.testes?.rodou ? `Testes: ${saida.testes.passou ? 'passaram ✅' : `falharam ❌ (veja ${onde})`}` : null,
  ];
  if (mudou) return finalizarAviso([linha, `Ajustei o PR #${pr}: ${urlPR}`, ...extras]);
  const resumo = runUrl ? ` Se eu devia ter mudado algo, o resumo da execução diz se o envio falhou: ${runUrl}` : '';
  const respondi = issue ? `Respondi na issue #${issue}, sem commit novo: ${urlIssue}.` : `Respondi no PR #${pr}, sem commit novo: ${urlPR}.`;
  return finalizarAviso([linha, `${respondi}${resumo}`, ...extras]);
}
