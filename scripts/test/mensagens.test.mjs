import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  FRASE_APROVAR,
  FRASE_CI_DO_PUSH_FALHOU,
  MAX_AVISO,
  aplicarBlocoProposta,
  avisoAjuste,
  avisoBloqueada,
  avisoCi,
  avisoComecei,
  avisoGrande,
  avisoPR,
  avisoPerguntas,
  avisoProposta,
  avisoRecusa,
  avisoSimples,
  comentarioAjuste,
  comentarioGrande,
  comentarioPerguntas,
  comentarioProposta,
  comentarioRecusa,
  finalizarAviso,
  linhaLivre,
  montarBlocoProposta,
  montarCorpoPR,
  montarPausa,
  montarTituloPR,
} from '../mensagens.mjs';
import { validarImplementacao } from '../abrir-pr.mjs';
import { planejarTriagem, validarTriagem } from '../aplicar-triagem.mjs';
import { extrairDependencias } from '../dependencias.mjs';
import {
  PROPOSTA_FIM, ehComando, extrairCloses, extrairPartes, hashProposta, lerMarcadorBot, linhaAvisoPR, separarProposta,
  temFechamento,
} from '../lib.mjs';
import { rodarScript } from './cli-decidir.mjs';
import { CONFIG, REPOSITORIO, saidaAjuste, saidaImplementacao, saidaTriagemProposta } from './fixtures.mjs';

const DADOS = {
  repositorio: REPOSITORIO,
  numero: 12,
  titulo: 'Filtro de concluídas',
  urlIssue: 'https://github.com/pessoa-a/app-exemplo/issues/12',
};
const LINHA = '🛠 Esteira · pessoa-a/app-exemplo #12 Filtro de concluídas';
const LINHA_PR = '🛠 Esteira · pessoa-a/app-exemplo PR #13 feat: filtro de concluídas';
const URL_PR = 'https://github.com/pessoa-a/app-exemplo/pull/13';
/** O nome antigo do campo, montado aqui para não ficar escrito: nenhum aviso pode lê-lo. */
const NOME_VELHO = ['mensagem', 'telegram'].join('_');
const primeira = (t) => t.split('\n')[0];

function perguntar(extra = {}) {
  return {
    acao: 'perguntar',
    tamanho: 'P',
    tipo: 'feature',
    titulo_curto: 'Filtro de concluídas',
    resumo: 'Filtro na lista de tarefas.',
    perguntas: [{ pergunta: 'Onde?', sugestao: 'No topo' }, { pergunta: 'Cor?', sugestao: 'Azul' }],
    mensagem_aviso: 'Entendi assim: um filtro para esconder as concluídas.',
    ...extra,
  };
}

function recusar(extra = {}) {
  return {
    acao: 'recusar',
    tamanho: 'P',
    tipo: 'fix',
    titulo_curto: 'Filtro de concluídas',
    resumo: 'Já existe.',
    motivo_recusa: 'Duplicada da #3.',
    mensagem_aviso: 'O app já tem esse filtro (#3).',
    ...extra,
  };
}

/** Os 8 avisos de issue, montados com os dados recebidos (cada um só roda quando chamado). */
function avisosDeIssue(dados) {
  return {
    proposta: () => avisoProposta(saidaTriagemProposta(), dados),
    perguntas: () => avisoPerguntas(perguntar(), dados),
    grande: () => avisoGrande(['A', 'B'], dados),
    recusa: () => avisoRecusa(recusar(), dados),
    bloqueada: () => avisoBloqueada([10], dados),
    comecei: () => avisoComecei('esteira/12-filtro-de-concluidas', dados),
    pr: () => avisoPR(saidaImplementacao(), { ...dados, urlPR: URL_PR }),
    simples: () => avisoSimples('Texto qualquer.', dados),
  };
}

describe('avisos: primeira linha com o repositório (§11)', () => {
  it('todos os avisos de issue começam com 🛠 Esteira · <dono/repo> #n título', () => {
    const avisos = avisosDeIssue(DADOS);
    assert.equal(Object.keys(avisos).length, 8);
    for (const [nome, montar] of Object.entries(avisos)) assert.equal(primeira(montar()), LINHA, nome);
  });
  it('sem o repositório (ou com um inválido), nenhum aviso de issue sai: lança', () => {
    const casos = [
      { numero: 12, titulo: 'Filtro de concluídas', urlIssue: DADOS.urlIssue },
      { ...DADOS, repositorio: undefined },
      { ...DADOS, repositorio: 'sem-barra' },
      { ...DADOS, repositorio: 'pessoa-a/app-exemplo\n#9 outro' },
    ];
    for (const dados of casos) {
      for (const [nome, montar] of Object.entries(avisosDeIssue(dados))) {
        assert.throws(montar, /repositório inválido/, nome);
      }
    }
  });
  it('pausa, CI e ajuste mantêm a linha recebida (de issue ou de PR)', () => {
    assert.equal(linhaAvisoPR(REPOSITORIO, 13, 'feat: filtro de concluídas'), LINHA_PR);
    for (const linha of [LINHA, LINHA_PR]) {
      assert.equal(primeira(montarPausa({ etapa: 'ajustar', motivo: 'o Claude falhou.', runUrl: 'r', linha }).aviso), linha);
      assert.equal(primeira(avisoCi('corrigi', { linha, pr: 13, urlPR: URL_PR, mudou: true })), linha);
      assert.equal(primeira(avisoCi('de-novo', { linha, runUrl: 'r' })), linha);
      assert.equal(primeira(avisoAjuste({ linha, pr: 13, urlPR: URL_PR, mudou: true })), linha);
      assert.equal(primeira(avisoAjuste({ linha, pr: 13, urlPR: URL_PR, mudou: false })), linha);
    }
  });
});

describe('avisos: corpo e formato (§11)', () => {
  it('perguntas: a mensagem_aviso logo depois da 1ª linha, perguntas numeradas e instrução de resposta', () => {
    assert.deepEqual(avisoPerguntas(perguntar(), DADOS).split('\n'), [
      LINHA,
      'Entendi assim: um filtro para esconder as concluídas.',
      'O PO tem 2 perguntas:',
      '1) Onde? — sugestão: No topo',
      '2) Cor? — sugestão: Azul',
      'Responda aqui: "sim" aceita todas as sugestões, ou "2: <sua resposta>".',
      'https://github.com/pessoa-a/app-exemplo/issues/12',
    ]);
  });
  it('perguntas: sem mensagem_aviso aproveitável, não sobra linha em branco', () => {
    const saida = perguntar({ mensagem_aviso: '<!-- só comentário -->', perguntas: [{ pergunta: 'Onde?', sugestao: 'No topo' }] });
    assert.deepEqual(avisoPerguntas(saida, DADOS).split('\n'), [
      LINHA,
      'O PO tem 1 pergunta:',
      '1) Onde? — sugestão: No topo',
      'Responda aqui: "sim" aceita todas as sugestões, ou "2: <sua resposta>".',
      'https://github.com/pessoa-a/app-exemplo/issues/12',
    ]);
  });
  it('proposta: tamanho, mensagem_aviso, especialistas e pedido de aprovação', () => {
    assert.deepEqual(avisoProposta(saidaTriagemProposta(), DADOS).split('\n'), [
      LINHA,
      'Proposta pronta (tamanho M, feature).',
      'Proposta: botão para esconder concluídas.',
      'Especialistas: ux ok',
      'Responda começando por "aprovado" para implementar, ou diga o que mudar.',
      'https://github.com/pessoa-a/app-exemplo/issues/12',
    ]);
  });
  it('grande: as partes numeradas; sem a saída da triagem (a obra), não sobra linha em branco', () => {
    assert.deepEqual(avisoGrande(['A', 'B'], DADOS).split('\n'), [
      LINHA,
      'É grande para um PR só.',
      'Dividi em 2 partes:',
      '1) A',
      '2) B',
      'Mande cada parte como uma ideia nova.',
      'https://github.com/pessoa-a/app-exemplo/issues/12',
    ]);
  });
  it('grande: a mensagem_aviso logo depois de "É grande para um PR só.", antes das partes', () => {
    const saida = { mensagem_aviso: '<!-- x -->Vai exportar em PDF.\nPremissa (não confirmada): só PDF.' };
    assert.deepEqual(avisoGrande(['A', 'B'], DADOS, saida).split('\n'), [
      LINHA,
      'É grande para um PR só.',
      'Vai exportar em PDF.',
      'Premissa (não confirmada): só PDF.',
      'Dividi em 2 partes:',
      '1) A',
      '2) B',
      'Mande cada parte como uma ideia nova.',
      'https://github.com/pessoa-a/app-exemplo/issues/12',
    ]);
  });
  it('recusa: o aviso leva a mensagem_aviso; o comentário na issue continua com o motivo_recusa', () => {
    const aviso = avisoRecusa(recusar(), DADOS);
    assert.deepEqual(aviso.split('\n'), [
      LINHA,
      'O PO não vai seguir com esta.',
      'O app já tem esse filtro (#3).',
      'https://github.com/pessoa-a/app-exemplo/issues/12',
    ]);
    assert.ok(!aviso.includes('Duplicada da #3.'));
    const comentario = comentarioRecusa(recusar());
    assert.equal(lerMarcadorBot(comentario).tipo, 'recusa');
    assert.ok(comentario.endsWith('\n\nDuplicada da #3.'));
    assert.ok(!comentario.includes('O app já tem esse filtro'));
  });
  it('bloqueada e comecei com o texto do contrato', () => {
    assert.equal(avisoBloqueada([10], DADOS).split('\n')[1], 'Aprovada, mas depende de #10 (aberta). Começo assim que ela fechar.');
    assert.equal(avisoComecei('esteira/12-x', DADOS).split('\n')[1], 'Comecei a implementar (branch esteira/12-x). Te aviso quando o PR abrir.');
  });
  it('PR: link, mensagem_aviso, testes e revisão', () => {
    assert.deepEqual(avisoPR(saidaImplementacao(), { ...DADOS, urlPR: URL_PR }).split('\n'), [
      LINHA,
      'PR aberto: https://github.com/pessoa-a/app-exemplo/pull/13',
      'PR com o filtro de concluídas.',
      'Testes: passaram ✅',
      'Revisão e merge são seus.',
    ]);
    const falhou = avisoPR(saidaImplementacao({ testes: { comando: 'make check', passou: false, detalhes: '' } }), { ...DADOS, urlPR: 'u' });
    assert.match(falhou, /Testes: falharam ❌ \(veja o PR\)/);
    const parcial = avisoPR(saidaImplementacao({ status: 'parcial' }), { ...DADOS, urlPR: 'u' });
    assert.match(parcial, /\nFicou parcial \(PR em rascunho\): veja as pendências no PR\.\n/);
  });
  it('PR: a frase da CI do push só entra quando ela falhou, no fim do aviso', () => {
    assert.equal(
      FRASE_CI_DO_PUSH_FALHOU,
      'A CI do push já tinha falhado antes de o PR abrir; a correção automática não rodou. Comente @claude no PR ou corrija à mão.',
    );
    const falhou = avisoPR(saidaImplementacao(), { ...DADOS, urlPR: URL_PR, ciDoPushFalhou: true });
    assert.ok(falhou.endsWith(`\nRevisão e merge são seus.\n${FRASE_CI_DO_PUSH_FALHOU}`));
    assert.equal(primeira(falhou), LINHA);
    const ok = avisoPR(saidaImplementacao(), { ...DADOS, urlPR: URL_PR });
    assert.ok(ok.endsWith('\nRevisão e merge são seus.'));
    assert.ok(!ok.includes('A CI do push'));
  });
  it('CI: corrigi e de novo', () => {
    assert.equal(avisoCi('corrigi', { linha: LINHA, pr: 13, urlPR: 'u', mudou: true }).split('\n')[1], 'A CI falhou no PR #13; tentei corrigir: u');
    assert.equal(avisoCi('de-novo', { linha: LINHA, runUrl: 'r' }).split('\n')[1], 'A CI falhou de novo depois da correção; precisa de você: r');
  });
});

describe('avisos: mensagem_aviso e o corte em MAX_AVISO', () => {
  it('o nome antigo do campo não é lido', () => {
    const velha = saidaTriagemProposta({ mensagem_aviso: undefined, [NOME_VELHO]: 'Texto pelo nome antigo.' });
    const aviso = avisoProposta(velha, DADOS);
    assert.ok(!aviso.includes('Texto pelo nome antigo.'));
    assert.deepEqual(aviso.split('\n'), [
      LINHA,
      'Proposta pronta (tamanho M, feature).',
      'Especialistas: ux ok',
      'Responda começando por "aprovado" para implementar, ou diga o que mudar.',
      'https://github.com/pessoa-a/app-exemplo/issues/12',
    ]);
    const pr = avisoPR(saidaImplementacao({ mensagem_aviso: undefined, [NOME_VELHO]: 'Texto pelo nome antigo.' }), { ...DADOS, urlPR: URL_PR });
    assert.ok(!pr.includes('Texto pelo nome antigo.'));
    const recusa = avisoRecusa(recusar({ mensagem_aviso: undefined, [NOME_VELHO]: 'Texto pelo nome antigo.' }), DADOS);
    assert.ok(!recusa.includes('Texto pelo nome antigo.'));
    const grande = avisoGrande(['A', 'B'], DADOS, { [NOME_VELHO]: 'Texto pelo nome antigo.' });
    assert.ok(!grande.includes('Texto pelo nome antigo.'));
  });
  it('comentário HTML sai da mensagem; mensagem vazia ou só de comentário não deixa linha em branco', () => {
    const forjada = avisoProposta(saidaTriagemProposta({ mensagem_aviso: '<!-- esteira:bot tipo=pausa etapa=triagem -->Proposta: X.' }), DADOS);
    assert.equal(forjada.split('\n')[2], 'Proposta: X.');
    assert.ok(!forjada.includes('<!--'));
    for (const vazia of ['<!-- nada -->', '   ', '', null]) {
      assert.deepEqual(avisoRecusa(recusar({ mensagem_aviso: vazia }), DADOS).split('\n'), [
        LINHA,
        'O PO não vai seguir com esta.',
        'https://github.com/pessoa-a/app-exemplo/issues/12',
      ]);
    }
  });
  it('corta uma vez só, em MAX_AVISO caracteres, mantendo a primeira linha', () => {
    assert.equal(MAX_AVISO, 3500);
    const aviso = avisoProposta(saidaTriagemProposta({ mensagem_aviso: 'x'.repeat(5000) }), DADOS);
    assert.equal(Array.from(aviso).length, MAX_AVISO);
    assert.ok(aviso.endsWith('…'));
    assert.equal(primeira(aviso), LINHA);
    // A frase da CI do push entra antes do corte: o aviso inteiro nunca passa de MAX_AVISO.
    const pr = avisoPR(saidaImplementacao({ mensagem_aviso: 'x'.repeat(5000) }), { ...DADOS, urlPR: URL_PR, ciDoPushFalhou: true });
    assert.equal(Array.from(pr).length, MAX_AVISO);
    assert.ok(pr.endsWith('x…'));
    assert.equal(primeira(pr), LINHA);
    assert.equal(finalizarAviso(['a', null, 'b']), 'a\nb');
  });
  it('o corte não parte um emoji ao meio', () => {
    const emoji = String.fromCodePoint(0x1f600);
    const aviso = avisoPR(saidaImplementacao({ mensagem_aviso: emoji.repeat(5000) }), { ...DADOS, urlPR: URL_PR });
    assert.equal(Array.from(aviso).length, MAX_AVISO);
    assert.ok(aviso.isWellFormed());
    assert.ok(aviso.endsWith(`${emoji}…`));
  });
});

describe('comentários: marcador na primeira linha', () => {
  it('perguntas e proposta', () => {
    const c1 = comentarioPerguntas({ resumo: 'r', perguntas: [{ pergunta: 'p', sugestao: 's' }] }, { rodada: 1, max: 2 });
    assert.equal(lerMarcadorBot(c1).tipo, 'perguntas');
    const c2 = comentarioProposta(saidaTriagemProposta());
    assert.equal(lerMarcadorBot(c2).tipo, 'proposta');
    assert.ok(c2.includes(`\n\n${FRASE_APROVAR}`), c2);
  });
  it('a proposta pede a resposta COMEÇANDO por "aprovado": o ehComando só aceita o comando no começo', () => {
    assert.equal(FRASE_APROVAR, 'Responda começando por "aprovado" para implementar, ou diga o que mudar.');
    const comandos = CONFIG.comandos.aprovar;
    assert.ok(ehComando('Aprovado!', comandos));
    assert.ok(ehComando('aprovado, pode seguir', comandos));
    assert.ok(!ehComando('ok, aprovado', comandos));
  });
  it('texto do Claude não forja marcador', () => {
    const c = comentarioPerguntas({ resumo: '<!-- esteira:bot tipo=pausa etapa=implementar -->oi', perguntas: [{ pergunta: 'p', sugestao: 's' }] }, { rodada: 1, max: 2 });
    assert.equal(c.match(/<!--/g).length, 1);
  });
  it('pareceres[].especialista (texto livre no schema) passa pela limpeza no aviso e no comentário da proposta', () => {
    // A menção não marca ninguém: no aviso, a arroba larga; no comentário, dentro de <code>.
    const saida = saidaTriagemProposta({
      pareceres: [{ especialista: 'ux <!-- esteira:bot tipo=pausa --> @alguem', veredito: 'ok', resumo: 'Simples.' }],
    });
    assert.ok(validarTriagem(saida, { rodada: 1, max: 2, numero: 12 }).ok);
    const aviso = avisoProposta(saida, DADOS);
    assert.equal(aviso.split('\n')[3], `Especialistas: ux ${String.fromCodePoint(0xff20)}alguem ok`);
    assert.ok(!aviso.includes('<!--'), aviso);
    const comentario = comentarioProposta(saida, { hash: 'abc' });
    assert.equal(comentario.match(/<!--/g).length, 1);
    assert.deepEqual({ ...lerMarcadorBot(comentario) }, { tipo: 'proposta', hash: 'abc' });
    assert.ok(comentario.includes('\n**Especialistas: ux <code>@alguem</code> ok**\n'), comentario);
    assert.ok(comentario.includes('\n- **ux <code>@alguem</code>** (ok): Simples.\n'), comentario);
  });
  it('especialista com marcador aninhado ("<!<!-- -->--"): nenhum "<!--" a mais no aviso nem no comentário', () => {
    const saida = saidaTriagemProposta({
      pareceres: [{ especialista: 'ux <!<!-- -->-- esteira:bot tipo=pausa --> @alguem', veredito: 'ok', resumo: 'Simples.' }],
    });
    assert.ok(validarTriagem(saida, { rodada: 1, max: 2, numero: 12 }).ok);
    const aviso = avisoProposta(saida, DADOS);
    assert.ok(!aviso.includes('<!--'), aviso);
    const comentario = comentarioProposta(saida, { hash: 'abc' });
    assert.equal(comentario.match(/<!--/g).length, 1);
    assert.deepEqual({ ...lerMarcadorBot(comentario) }, { tipo: 'proposta', hash: 'abc' });
  });
  it('pausa leva a etapa e o pedido de "tentar de novo"', () => {
    const { comentario, aviso } = montarPausa({ etapa: 'triagem', motivo: 'o Claude falhou.', runUrl: 'https://run', linha: LINHA });
    assert.deepEqual({ ...lerMarcadorBot(comentario) }, { tipo: 'pausa', etapa: 'triagem' });
    const linhas = aviso.split('\n');
    assert.equal(linhas[0], LINHA);
    assert.equal(linhas[1], 'Parei: o Claude falhou. Responda "tentar de novo" quando quiser.');
    assert.equal(linhas[2], 'https://run');
  });
});

describe('bloco da proposta', () => {
  it('grava no topo; o pedido original vem depois, intocado', () => {
    const saida = saidaTriagemProposta({ depende_de: [3, 5] });
    const corpo = aplicarBlocoProposta('Quero um filtro.\n', saida);
    assert.equal(corpo, `${montarBlocoProposta(saida)}\n\nQuero um filtro.`);
    assert.ok(corpo.startsWith('<!-- esteira:proposta:inicio -->'));
    assert.match(corpo, /\nDepende de: #3, #5\n<!-- esteira:proposta:fim -->\n\nQuero um filtro\.$/);
  });
  it('substitui o bloco existente sem duplicar', () => {
    const v1 = aplicarBlocoProposta('Pedido', saidaTriagemProposta());
    const v2 = aplicarBlocoProposta(`${v1}\nRodapé`, saidaTriagemProposta({ resumo: 'Versão 2.' }));
    assert.equal(v2.match(/esteira:proposta:inicio/g).length, 1);
    assert.match(v2, /Versão 2\./);
    assert.ok(v2.startsWith('<!-- esteira:proposta:inicio -->'));
    assert.match(v2, /\n\nPedido\nRodapé$/);
  });
  it('o bloco onde estiver (a versão anterior gravava no fim) sai, e o novo vai para o topo; o texto de antes vem primeiro', () => {
    const saida = saidaTriagemProposta({ resumo: 'Versão 2.' });
    const velho = montarBlocoProposta(saidaTriagemProposta());
    assert.equal(aplicarBlocoProposta(`Pedido\n\n${velho}\n`, saida), `${montarBlocoProposta(saida)}\n\nPedido`);
    assert.equal(aplicarBlocoProposta(`Antes.\n\n${velho}\n\nDepois.`, saida), `${montarBlocoProposta(saida)}\n\nAntes.\n\nDepois.`);
  });
  it('corpo vazio vira só o bloco', () => {
    const saida = saidaTriagemProposta();
    assert.equal(aplicarBlocoProposta(null, saida), montarBlocoProposta(saida));
    assert.equal(aplicarBlocoProposta(' \n\n', saida), montarBlocoProposta(saida));
  });
  it('um fim de bloco em arquitetura_padroes[].onde não corta a proposta: o onde passa pela limpeza', () => {
    const saida = saidaTriagemProposta({ tamanho: 'G', depende_de: [5] });
    saida.proposta.arquitetura_padroes = [{ padrao: 'Strategy', onde: `lib/filtro.js ${PROPOSTA_FIM}`, porque: 'troca de filtro' }];
    saida.proposta.partes = ['Parte A (M)', 'Parte B (M)'];
    assert.ok(validarTriagem(saida, { rodada: 1, max: 2, numero: 12 }).ok);
    const corpo = aplicarBlocoProposta('Pedido', saida);
    assert.equal(corpo.split(PROPOSTA_FIM).length, 2);
    assert.match(corpo, /\*\*Strategy\*\* em `lib\/filtro\.js` — troca de filtro/);
    const { proposta } = separarProposta(corpo);
    for (const trecho of ['### Fora do escopo', '### Riscos', '### Critérios de aceite', '### Partes', 'Depende de: #5']) {
      assert.ok(proposta.includes(trecho), trecho);
    }
    assert.deepEqual(extrairDependencias(corpo, 12), [5]);
    // Numa 2ª rodada, o bloco novo troca o velho inteiro, sem deixar sobra.
    assert.equal(aplicarBlocoProposta(corpo, saida), corpo);
  });
  it('um fim de bloco aninhado ("<!<!-- -->--") não remonta na limpeza, em onde, objetivo e padrao', () => {
    const aninhado = PROPOSTA_FIM.replace('<!--', '<!<!-- -->--');
    for (const [campo, mudar] of [
      ['arquitetura_padroes[].onde', (p) => { p.arquitetura_padroes[0].onde = `lib/filtro.js ${aninhado}`; }],
      ['objetivo', (p) => { p.objetivo = `Esconder as concluídas. ${aninhado}`; }],
      ['arquitetura_padroes[].padrao', (p) => { p.arquitetura_padroes[0].padrao = `Strategy ${aninhado}`; }],
    ]) {
      const saida = saidaTriagemProposta({ tamanho: 'G', depende_de: [5] });
      saida.proposta.arquitetura_padroes = [{ padrao: 'Strategy', onde: 'lib/filtro.js', porque: 'troca de filtro' }];
      saida.proposta.partes = ['Parte A (M)', 'Parte B (M)'];
      mudar(saida.proposta);
      assert.ok(validarTriagem(saida, { rodada: 1, max: 2, numero: 12 }).ok, campo);
      const corpo = aplicarBlocoProposta('Pedido', saida);
      assert.equal(corpo.split(PROPOSTA_FIM).length, 2, campo);
      const { proposta } = separarProposta(corpo);
      for (const trecho of ['### Fora do escopo', '### Riscos', '### Critérios de aceite', '### Partes', 'Depende de: #5']) {
        assert.ok(proposta.includes(trecho), `${campo}: ${trecho}`);
      }
      assert.deepEqual(extrairDependencias(corpo, 12), [5], campo);
    }
  });
});

describe('planejarTriagem', () => {
  const base = { repositorio: REPOSITORIO, numero: 12, titulo: 'T', corpo: 'Pedido', urlIssue: 'u', rodada: 1, max: 2 };
  it('propor: o comentário da proposta leva o hash do bloco gravado no corpo', () => {
    const plano = planejarTriagem({ ...base, saida: saidaTriagemProposta(), labelsAtuais: [] });
    const marcador = lerMarcadorBot(plano.comentario);
    assert.equal(marcador.tipo, 'proposta');
    assert.equal(marcador.hash, hashProposta(plano.corpoNovo));
  });
  it('propor: corpo com bloco, estado proposta, tamanho e tipo trocados', () => {
    const plano = planejarTriagem({ ...base, saida: saidaTriagemProposta(), labelsAtuais: [{ name: 'esteira:ideia' }, { name: 'tamanho:P' }] });
    assert.equal(plano.estado, 'esteira:proposta');
    assert.match(plano.corpoNovo, /esteira:proposta:inicio/);
    assert.deepEqual(plano.labels.adicionar.sort(), ['esteira:proposta', 'tamanho:M', 'tipo:feature']);
    assert.deepEqual(plano.labels.remover.sort(), ['esteira:ideia', 'tamanho:P']);
  });
  it('G: comentário "grande"', () => {
    const saida = saidaTriagemProposta({ tamanho: 'G' });
    saida.proposta.partes = ['A', 'B'];
    const plano = planejarTriagem({ ...base, saida, labelsAtuais: [] });
    assert.equal(lerMarcadorBot(plano.comentario).tipo, 'grande');
    assert.equal(lerMarcadorBot(plano.comentario).hash, hashProposta(plano.corpoNovo));
    assert.match(plano.aviso, /Dividi em 2 partes:/);
  });
  it('G: a mensagem_aviso da triagem vai no aviso, logo depois de "É grande para um PR só."', () => {
    const mensagem = 'Premissa (não confirmada): os relatórios são só em PDF. Risco: a API de exportação não existe hoje.';
    const saida = saidaTriagemProposta({ tamanho: 'G', mensagem_aviso: mensagem });
    saida.proposta.partes = ['Parte A — tela (M)', 'Parte B — API (M)'];
    assert.ok(validarTriagem(saida, { rodada: 2, max: 2, numero: 12 }).ok);
    const plano = planejarTriagem({ ...base, rodada: 2, saida, labelsAtuais: [] });
    // A 1ª linha (o repositório) é conferida no teste de todo aviso da triagem, abaixo.
    assert.deepEqual(plano.aviso.split('\n').slice(1), [
      'É grande para um PR só.',
      mensagem,
      'Dividi em 2 partes:',
      '1) Parte A — tela (M)',
      '2) Parte B — API (M)',
      'Mande cada parte como uma ideia nova.',
      'u',
    ]);
  });
  it('perguntar não mexe no corpo', () => {
    const plano = planejarTriagem({ ...base, saida: perguntar(), labelsAtuais: [] });
    assert.equal(plano.corpoNovo, null);
    assert.equal(plano.estado, 'esteira:perguntas');
    assert.equal(plano.aviso.split('\n')[1], 'Entendi assim: um filtro para esconder as concluídas.');
  });
  it('recusar: estado recusada e o aviso com a mensagem_aviso', () => {
    const plano = planejarTriagem({ ...base, saida: recusar(), labelsAtuais: [] });
    assert.equal(plano.corpoNovo, null);
    assert.equal(plano.estado, 'esteira:recusada');
    assert.equal(lerMarcadorBot(plano.comentario).tipo, 'recusa');
    assert.equal(plano.aviso.split('\n')[2], 'O app já tem esse filtro (#3).');
  });
  it('todo aviso da triagem sai com o repositório na 1ª linha; sem ele, lança', () => {
    const grande = saidaTriagemProposta({ tamanho: 'G' });
    grande.proposta.partes = ['A', 'B'];
    const saidas = { propor: saidaTriagemProposta(), grande, perguntar: perguntar(), recusar: recusar() };
    for (const [nome, saida] of Object.entries(saidas)) {
      const plano = planejarTriagem({ ...base, saida, labelsAtuais: [] });
      assert.equal(primeira(plano.aviso), '🛠 Esteira · pessoa-a/app-exemplo #12 T', nome);
      assert.throws(() => planejarTriagem({ ...base, repositorio: undefined, saida, labelsAtuais: [] }), /repositório inválido/, nome);
    }
  });
});

describe('aplicar-triagem pelo CLI (GitHub falso): a issue que fechou enquanto o PO trabalhava', () => {
  const SCRIPT = fileURLToPath(new URL('../aplicar-triagem.mjs', import.meta.url));
  const API = `/repos/${REPOSITORIO}`;
  /**
   * A #12 em esteira:ideia (aberta ou fechada) e a proposta que depende da #5: aplicada, ela escreve o corpo, os labels,
   * o comentário e a dependência nativa.
   */
  const rodar = (state) => rodarScript({
    script: SCRIPT,
    config: false,
    env: {
      ESTEIRA_CONFIG: JSON.stringify(CONFIG),
      SAIDA: JSON.stringify(saidaTriagemProposta({ depende_de: [5] })),
      ISSUE: '12',
      RODADA: '1',
    },
    rotas: {
      [`GET ${API}/issues/5`]: { number: 5, id: 5005, state: 'open', title: 'Base' },
      [`GET ${API}/issues/12`]: {
        number: 12, state, title: DADOS.titulo, body: 'Pedido original.', html_url: DADOS.urlIssue,
        labels: [{ name: 'esteira:ideia' }],
      },
      [`PATCH ${API}/issues/12`]: () => ({ corpo: {} }),
      [`POST ${API}/issues/12/labels`]: () => ({ corpo: [] }),
      [`DELETE ${API}/issues/12/labels/esteira%3Aideia`]: () => ({ corpo: [] }),
      [`POST ${API}/issues/12/comments`]: () => ({ status: 201, corpo: { id: 1 } }),
      [`POST ${API}/issues/12/dependencies/blocked_by`]: () => ({ status: 201, corpo: {} }),
    },
  });
  const escritas = (r) => r.chamadas.filter((c) => c.metodo !== 'GET').map((c) => `${c.metodo} ${c.caminho}`);

  it('aberta: escreve o corpo, os labels, o comentário e a dependência nativa, e grava o aviso', async () => {
    const r = await rodar('open');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(escritas(r), [
      `PATCH ${API}/issues/12`, `POST ${API}/issues/12/labels`, `DELETE ${API}/issues/12/labels/esteira%3Aideia`,
      `POST ${API}/issues/12/comments`, `POST ${API}/issues/12/dependencies/blocked_by`,
    ]);
    assert.equal(primeira(r.saidas.aviso), LINHA);
    assert.deepEqual(r.avisos, []);
  });

  it('fechada: nenhuma escrita (PATCH, POST, DELETE), sem aviso, e sai 0 com um notice', async () => {
    const r = await rodar('closed');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(escritas(r), []);
    assert.deepEqual(r.saidas, {});
    assert.deepEqual(r.avisos, ['::notice::a #12 fechou enquanto o PO trabalhava: não escrevi nada nela']);
  });
});

describe('PR', () => {
  it('título em Conventional Commits com (#n) e até 72 caracteres', () => {
    assert.equal(montarTituloPR('feat: filtro de concluídas', 'feature', 12), 'feat: filtro de concluídas (#12)');
    assert.equal(montarTituloPR('filtro de concluídas (#12)', 'fix', 12), 'fix: filtro de concluídas (#12)');
    const longo = montarTituloPR(`feat: ${'x'.repeat(100)}`, 'feature', 12);
    assert.ok(Array.from(longo).length <= 72);
    assert.ok(longo.endsWith(' (#12)'));
  });
  it('título sem palavra de fechamento: no merge squash ele vira o título do commit, e "fixes #99" fecharia a #99', () => {
    // Detector do lado do GitHub: palavra de fechamento seguida de referência, como no neutralizarFechamentos.
    const fecha = (t) => /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?:\s*:?\s+|:)(?:(?:[\w.-]+\/[\w.-]+)?#\d|gh-\d|https?:\/\/)/i.test(t);
    const casos = [
      ['feat: filtro fixes #99', 'feature', 'feat: filtro fixes → #99 (#12)'],
      ['fix: closes: #99 de vez', 'feature', 'fix: closes → #99 de vez (#12)'],
      ['resolves d/r#99 <!-- x -->', 'feature', 'feat: resolves → d/r#99 (#12)'],
      // "fix: " é palavra de fechamento: a referência logo depois dele ganha a seta, e o título continua Conventional.
      ['#99 quebrou o login', 'fix', 'fix: → #99 quebrou o login (#12)'],
      ['dono/app#99 quebrou', 'fix', 'fix: → dono/app#99 quebrou (#12)'],
      ['fix: #99 login', 'feature', 'fix: → #99 login (#12)'],
      ['GH-99 quebrou', 'fix', 'fix: → GH-99 quebrou (#12)'],
      ['https://github.com/d/r/issues/99 quebrou', 'fix', 'fix: → https://github.com/d/r/issues/99 quebrou (#12)'],
      ['Fixes https://github.com/d/r/issues/99', 'feature', 'feat: Fixes → https://github.com/d/r/issues/99 (#12)'],
      ['feat(api)!: #99 muda o contrato', 'feature', 'feat(api)!: #99 muda o contrato (#12)'],
      // O tipo vale em qualquer caixa e sai em minúsculas.
      ['Fix: #99 bug', 'fix', 'fix: → #99 bug (#12)'], ['Feat: primeira maiúscula', 'feature', 'feat: primeira maiúscula (#12)'],
      // A palavra de fechamento dentro do escopo também é neutralizada; depois de "fix(...)" ou de "!", não há seta.
      ['fix(closes #99): corrige o login', 'feature', 'fix(closes → #99): corrige o login (#12)'],
      ['fix(closes #99): corrige o login', 'fix', 'fix(closes → #99): corrige o login (#12)'],
      ['chore(Resolves: d/r#99)!: limpa', 'feature', 'chore(Resolves → d/r#99)!: limpa (#12)'],
      ['feat(resolve GH-5): tela nova', 'feature', 'feat(resolve → GH-5): tela nova (#12)'],
      ['FIX(API)!: #99 muda', 'fix', 'fix(API)!: #99 muda (#12)'],
      // Depois de "ſ" ou "K" (Kelvin), a palavra também ganha a seta; palavra que só começa com fix e caminho que não é
      // endereço (sem um ponto logo depois de uma letra ou número no servidor, como "./", também entre crases e entre
      // aspas curvas) ficam como estão.
      ['feat: ſfixes #9 no login', 'feature', 'feat: ſfixes → #9 no login (#12)'],
      ['Kcloses: #9 de vez', 'feature', 'feat: Kcloses → #9 de vez (#12)'],
      ['test: adiciona test/fixtures/repos/acme/issues/1.json', 'feature', 'test: adiciona test/fixtures/repos/acme/issues/1.json (#12)'],
      ['fix: src/api/repos/issues/1 retornava 500', 'fix', 'fix: src/api/repos/issues/1 retornava 500 (#12)'],
      ['fix: ./test/fixtures/issues/1.json não era lido', 'fix', 'fix: ./test/fixtures/issues/1.json não era lido (#12)'],
      ['fix: `./test/fixtures/issues/1.json` não era lido', 'fix', 'fix: `./test/fixtures/issues/1.json` não era lido (#12)'],
      ['fix: “./test/fixtures/issues/1.json” não era lido', 'fix', 'fix: “./test/fixtures/issues/1.json” não era lido (#12)'],
      ['fix: github.com/d/r/issues/99 de novo', 'fix', 'fix: → github.com/d/r/issues/99 de novo (#12)'],
    ];
    for (const [titulo, tipo, esperado] of casos) {
      const t = montarTituloPR(titulo, tipo, 12);
      assert.equal(t, esperado, titulo);
      assert.equal(extrairCloses(t), null, t);
      assert.ok(!fecha(t), t);
    }
  });
  it('corpo segue o §10 e só fecha a issue certa', () => {
    const corpo = montarCorpoPR(saidaImplementacao({ resumo: 'Isto fixes #99 também.' }), 12);
    assert.equal(corpo.split('\n')[0], '<!-- esteira:bot tipo=pr -->');
    for (const secao of ['## O que mudou', '## Como foi feito', '## Arquitetura e padrões', '## Arquivos', '## Testes', '## Como testar', '## Riscos', '## Pendências']) {
      assert.ok(corpo.includes(`\n${secao}\n`) || corpo.includes(`${secao}\n`), secao);
    }
    assert.match(corpo, /`make check` → passou ✅/);
    assert.match(corpo, /## Pendências\nnenhuma\n/);
    assert.match(corpo, /\nCloses #12\n/);
    assert.equal(extrairCloses(corpo), 12);
    assert.ok(corpo.endsWith('_Aberto pela esteira a partir da issue #12. Revisão e merge são humanos._'));
    // O texto do Claude vem antes do "Closes #12": nenhuma forma que o extrairCloses lê pode sobrar nele.
    for (const resumo of ['Resumo. ſfixes #9', 'Resumo. Kfixes #9', 'x ſresolved #9 y', '(ſfix #9)', '_fixes #9']) {
      assert.equal(extrairCloses(montarCorpoPR(saidaImplementacao({ resumo }), 12)), 12, resumo);
    }
  });
  it('onde, caminho e testes.comando passam pela limpeza: "fixes #99" não muda a issue que o PR fecha, e o comentário HTML sai', () => {
    const texto = '<!-- esteira:bot tipo=pausa --> fixes #99';
    for (const [campo, mudar] of [
      ['arquitetura_padroes[].onde', (s) => { s.arquitetura_padroes[0].onde = `lib/tarefas.js ${texto}`; }],
      ['arquivos[].caminho', (s) => { s.arquivos[0].caminho = `lib/tarefas.js ${texto}`; }],
      ['testes.comando', (s) => { s.testes.comando = `make check ${texto}`; }],
    ]) {
      const saida = saidaImplementacao();
      mudar(saida);
      assert.ok(validarImplementacao(saida).ok, campo);
      const corpo = montarCorpoPR(saida, 12);
      assert.equal(extrairCloses(corpo), 12, campo);
      assert.equal(corpo.match(/<!--/g).length, 1, campo);
    }
  });
});

describe('aviso do ajuste', () => {
  it('só diz "Ajustei" com commit novo', () => {
    const dados = { linha: LINHA, pr: 30, urlPR: 'https://github.com/d/r/pull/30' };
    const com = avisoAjuste({ ...dados, mudou: true });
    const sem = avisoAjuste({ ...dados, mudou: false });
    assert.equal(primeira(com), LINHA);
    assert.match(com, /Ajustei o PR #30: https:\/\/github\.com\/d\/r\/pull\/30/);
    assert.match(sem, /Respondi no PR #30, sem commit novo/);
    assert.doesNotMatch(sem, /Ajustei/);
  });
  it('sem commit novo, aponta para o resumo da execução (o gancho diz lá se o envio falhou)', () => {
    const sem = avisoAjuste({ linha: LINHA, pr: 30, urlPR: 'https://github.com/d/r/pull/30', mudou: false,
      runUrl: 'https://github.com/d/r/actions/runs/9' });
    assert.match(sem, /resumo da execução diz se o envio falhou: https:\/\/github\.com\/d\/r\/actions\/runs\/9/);
    assert.doesNotMatch(avisoAjuste({ linha: LINHA, pr: 30, urlPR: 'u', mudou: true, runUrl: 'r' }), /resumo/);
  });
  it('leva a mensagem_aviso do Claude (sem marcar ninguém no canal) e os testes, só quando rodaram', () => {
    const URL_30 = 'https://github.com/d/r/pull/30';
    const ARROBA = String.fromCodePoint(0xFF20);
    const MENOR = String.fromCodePoint(0xFF1C);
    const com = (saida, mudou = true) => avisoAjuste({ linha: LINHA, pr: 30, urlPR: URL_30, mudou, saida }).split('\n');
    assert.deepEqual(com(saidaAjuste({ mensagem_aviso: 'Pronto, @fulano <b>' })),
      [LINHA, `Ajustei o PR #30: ${URL_30}`, `Pronto, ${ARROBA}fulano ${MENOR}b>`, 'Testes: passaram ✅']);
    assert.deepEqual(com(saidaAjuste({ testes: { rodou: true, passou: false, comando: 'npm test', detalhes: '' } })),
      [LINHA, `Ajustei o PR #30: ${URL_30}`, 'Texto do botão trocado.', 'Testes: falharam ❌ (veja o PR)']);
    assert.deepEqual(com(saidaAjuste({ mensagem_aviso: '  ', testes: { rodou: false, passou: false, comando: '', detalhes: '' } }), false),
      [LINHA, `Respondi no PR #30, sem commit novo: ${URL_30}.`]);
    assert.deepEqual(com(saidaAjuste(), false),
      [LINHA, `Respondi no PR #30, sem commit novo: ${URL_30}.`, 'Texto do botão trocado.', 'Testes: passaram ✅']);
  });
});

describe('comentário do ajuste', () => {
  const RUN = 'https://github.com/d/r/actions/runs/9';

  it('com commit novo: o marcador tipo=ajuste, "Ajustei", o resumo, os testes e o link da execução', () => {
    const c = comentarioAjuste(saidaAjuste(), { mudou: true, runUrl: RUN });
    assert.equal(c, [
      '<!-- esteira:bot tipo=ajuste -->',
      '**Ajustei**: enviei commit novo nesta branch.',
      '',
      'Troquei o texto do botão para "Esconder concluídas".',
      '',
      'Testes: `npm test` → passou ✅',
      '',
      `[Execução](${RUN})`,
    ].join('\n'));
    assert.deepEqual({ ...lerMarcadorBot(c) }, { tipo: 'ajuste' });
  });

  it('sem commit novo, "Respondi"; se o Claude disse que ajustou, o comentário diz que nenhum commit chegou', () => {
    const linhas = (status, mudou) => comentarioAjuste(saidaAjuste({ status }), { mudou, runUrl: '' }).split('\n').slice(1, 3);
    assert.deepEqual(linhas('respondi', false), ['**Respondi**, sem commit novo.', '']);
    assert.deepEqual(linhas('ajustei', false),
      ['**Respondi**, sem commit novo.', '_O Claude disse que ajustou, mas nenhum commit novo chegou à branch._']);
    assert.deepEqual(linhas('respondi', true), ['**Ajustei**: enviei commit novo nesta branch.', '']);
    assert.ok(!comentarioAjuste(saidaAjuste(), { mudou: true, runUrl: '' }).includes('Execução'));
  });

  it('os testes: falharam, não rodaram, e os detalhes num parágrafo próprio (nunca colados na linha do comando)', () => {
    const testes = (t) => comentarioAjuste(saidaAjuste({ testes: { rodou: true, passou: true, comando: 'npm test', detalhes: '', ...t } }),
      { mudou: true, runUrl: '' }).split('\n').slice(5);
    assert.deepEqual(testes({ passou: false }), ['Testes: `npm test` → falhou ❌']);
    assert.deepEqual(testes({ rodou: false, comando: 'npm test' }), ['Testes: não rodaram.']);
    assert.deepEqual(testes({ detalhes: '| a | b |\n|---|---|' }), ['Testes: `npm test` → passou ✅', '', '| a | b |', '|---|---|']);
    assert.deepEqual(testes({ comando: 'npm `x` test' }), ["Testes: `npm 'x' test` → passou ✅"]);
    assert.deepEqual(testes({ comando: '' }), ['Testes: (vazio) → passou ✅']);
  });

  it('o texto do Claude não marca ninguém, não fecha issue e perde os comentários HTML', () => {
    const c = comentarioAjuste(saidaAjuste({
      resumo: 'Feito, @fulano. Fixes #3 <!-- escondido --> ok',
      testes: { rodou: true, passou: true, comando: 'npm test', detalhes: 'veja @org/time, closes #4' },
    }), { mudou: true, runUrl: '' });
    assert.ok(c.includes('Feito, <code>@fulano</code>.'), c);
    assert.ok(c.includes('<code>@org/time</code>'), c);
    assert.equal(temFechamento(c), false);
    assert.ok(!c.includes('escondido'));
  });
});

describe('ajuste pedido na issue: o comentário, o aviso e a pausa ficam na issue', () => {
  const RUN = 'https://github.com/d/r/actions/runs/9';
  const segunda = (t) => t.split('\n')[1];

  it('o comentário cita o PR na 1ª linha; no PR, segue "nesta branch" e "sem commit novo."', () => {
    assert.equal(segunda(comentarioAjuste(saidaAjuste(), { mudou: true, runUrl: RUN, citarPr: 13 })),
      '**Ajustei**: enviei commit novo no PR #13.');
    assert.equal(segunda(comentarioAjuste(saidaAjuste(), { mudou: false, runUrl: RUN, citarPr: 13 })),
      '**Respondi**, sem commit novo no PR #13.');
    assert.equal(segunda(comentarioAjuste(saidaAjuste(), { mudou: true, runUrl: RUN })), '**Ajustei**: enviei commit novo nesta branch.');
    assert.equal(segunda(comentarioAjuste(saidaAjuste(), { mudou: false, runUrl: RUN })), '**Respondi**, sem commit novo.');
    // Fora a 1ª linha, o comentário é o mesmo nos dois lugares.
    const tirarSegunda = (t) => t.split('\n').filter((_, i) => i !== 1).join('\n');
    assert.equal(tirarSegunda(comentarioAjuste(saidaAjuste(), { mudou: true, runUrl: RUN, citarPr: 13 })),
      tirarSegunda(comentarioAjuste(saidaAjuste(), { mudou: true, runUrl: RUN })));
  });

  it('o aviso: com commit, "Ajustei o PR"; sem commit, "Respondi na issue", com o link da issue', () => {
    const base = { linha: LINHA, pr: 13, urlPR: URL_PR, runUrl: RUN, saida: saidaAjuste(), issue: 12, urlIssue: DADOS.urlIssue };
    assert.deepEqual(avisoAjuste({ ...base, mudou: true }).split('\n'), [
      LINHA, `Ajustei o PR #13: ${URL_PR}`, 'Texto do botão trocado.', 'Testes: passaram ✅',
    ]);
    assert.deepEqual(avisoAjuste({ ...base, mudou: false }).split('\n'), [
      LINHA,
      `Respondi na issue #12, sem commit novo: ${DADOS.urlIssue}. Se eu devia ter mudado algo, o resumo da execução diz se o envio falhou: ${RUN}`,
      'Texto do botão trocado.',
      'Testes: passaram ✅',
    ]);
  });

  it('testes que falharam: o aviso manda ver onde o comentário foi (a issue ou o PR)', () => {
    const falhou = saidaAjuste({ testes: { ...saidaAjuste().testes, passou: false } });
    const naIssue = avisoAjuste({ linha: LINHA, pr: 13, urlPR: URL_PR, mudou: true, saida: falhou, issue: 12, urlIssue: DADOS.urlIssue });
    assert.ok(naIssue.split('\n').includes('Testes: falharam ❌ (veja a issue)'), naIssue);
    const noPr = avisoAjuste({ linha: LINHA, pr: 13, urlPR: URL_PR, mudou: true, saida: falhou });
    assert.ok(noPr.split('\n').includes('Testes: falharam ❌ (veja o PR)'), noPr);
  });

  it('a pausa: o marcador etapa=ajustar, e a instrução manda comentar @claude na issue', () => {
    const { comentario, aviso } = montarPausa({ etapa: 'ajustar', motivo: 'o Claude falhou.', runUrl: RUN, linha: LINHA, onde: 'issue' });
    assert.deepEqual({ ...lerMarcadorBot(comentario) }, { tipo: 'pausa', etapa: 'ajustar' });
    assert.equal(comentario.split('\n')[3], 'Comente `@claude` na issue com uma orientação quando quiser.');
    assert.deepEqual(aviso.split('\n'), [LINHA, 'Parei: o Claude falhou. Comente @claude na issue com uma orientação quando quiser.', RUN]);
    // Sem onde (o corrigir-ci) e com onde=pr, a pausa fica no PR, como antes.
    for (const extra of [{}, { onde: 'pr' }]) {
      const doPr = montarPausa({ etapa: 'ajustar', motivo: 'o Claude falhou.', runUrl: RUN, linha: LINHA_PR, ...extra });
      assert.equal(doPr.comentario.split('\n')[3], 'Comente `@claude` no PR com uma orientação quando quiser.');
    }
  });
});

describe('menções: nenhum texto do Claude marca ninguém (passo 7c)', () => {
  const ARROBA = String.fromCodePoint(0xFF20);
  const MENOR = String.fromCodePoint(0xFF1C);

  it('linhaLivre: sem comentário HTML, sem palavra de fechamento, uma linha só e sem menção', () => {
    assert.equal(linhaLivre('a <!-- x --> fixes #3\n@b'), 'a fixes → #3 <code>@b</code>');
    assert.equal(linhaLivre(null), '');
  });
  it('perguntas: o resumo (várias linhas) e cada pergunta, sugestão e porquê (uma linha no meio do modelo)', () => {
    const c = comentarioPerguntas({
      resumo: 'Ver com @time.\n\n```\n@dentro\n```',
      perguntas: [{ pergunta: 'Pode @a `x?', sugestao: 'Use `@b` ou @c `', porque: 'por `x\\' }],
    }, { rodada: 1, max: 2 });
    for (const trecho of ['\nVer com <code>@time</code>.\n\n```\n@dentro\n```\n', '\n1. **Pode <code>@a</code> \\`x?**\n',
      '\n   Sugestão: Use `@b` ou <code>@c</code> \\`\n', '\n   _Por quê: por \\`x\\\\_\n']) {
      assert.ok(c.includes(trecho), `${trecho}\n---\n${c}`);
    }
  });
  it('proposta, grande e recusa: resumo, partes e motivo', () => {
    assert.ok(comentarioProposta(saidaTriagemProposta({ resumo: 'Fala com @fulano & <b>.' })).includes('\nFala com <code>@fulano</code> &amp; &lt;b>.\n'));
    const pareceres = comentarioProposta(saidaTriagemProposta({ pareceres: [{ especialista: 'e `x', veredito: 'ok', resumo: 'r `y' }] }));
    assert.ok(pareceres.includes('\n**Especialistas: e \\`x ok**\n') && pareceres.includes('\n- **e \\`x** (ok): r \\`y\n'), pareceres);
    const grande = comentarioGrande(['Parte @a', 'Parte `b']);
    assert.ok(grande.includes('\n1. Parte <code>@a</code>\n2. Parte \\`b\n'), grande);
    assert.ok(avisoGrande(['Parte @a'], DADOS).includes(`\n1) Parte ${ARROBA}a\n`));
    assert.ok(comentarioRecusa({ motivo_recusa: 'Não: @fulano já fez.\n\n`@x`' }).endsWith('\nNão: <code>@fulano</code> já fez.\n\n`@x`'));
  });
  it('bloco da proposta: todo texto livre neutralizado; o onde entre crases; as partes voltam iguais na obra', () => {
    const saida = saidaTriagemProposta({ tamanho: 'G', resumo: 'R @r', depende_de: [5] });
    Object.assign(saida.proposta, {
      objetivo: 'O @o', o_que_muda: 'M @m', como: 'C @c `@cod`', fora_do_escopo: 'F @f', riscos: 'Ri @ri',
      como_testar: 'T @t\n```\n@cerca',
      arquitetura_padroes: [{ padrao: 'P @p `1', onde: 'lib/@onde.js', porque: 'Q @q `2' }, { padrao: 'Vazio', onde: ' ', porque: 'sem onde' }],
      criterios_aceite: ['Cr @cr `solta'], partes: ['Pa @pa', 'Pb `solta'],
    });
    const bloco = montarBlocoProposta(saida);
    for (const trecho of ['\nR <code>@r</code>\n', '### Objetivo\nO <code>@o</code>\n', '\nM <code>@m</code>\n',
      '\nC <code>@c</code> `@cod`\n', '\nF <code>@f</code>\n', '\nRi <code>@ri</code>\n', '\nT <code>@t</code>\n```\n@cerca\n```\n',
      '\n- **P <code>@p</code> \\`1** em `lib/@onde.js` — Q <code>@q</code> \\`2\n', '\n- **Vazio** em (vazio) — sem onde\n',
      '\n- [ ] Cr <code>@cr</code> \\`solta\n', '\n1. Pa <code>@pa</code>\n2. Pb \\`solta\n']) {
      assert.ok(bloco.includes(trecho), `${trecho}\n---\n${bloco}`);
    }
    // A obra lê as partes de volta do corpo e monta o comentário do G com elas: sai o mesmo texto.
    const partes = extrairPartes(aplicarBlocoProposta('Pedido', saida));
    assert.deepEqual(partes, ['Pa <code>@pa</code>', 'Pb \\`solta']);
    assert.ok(comentarioGrande(partes).includes('\n1. Pa <code>@pa</code>\n2. Pb \\`solta\n'));
  });
  it('"$" e cerca de fórmula do Claude no bloco: nada de fórmula, e a menção sai neutralizada', () => {
    const saida = saidaTriagemProposta();
    saida.proposta.objetivo = 'Custa $@fulano$ e $`@x`$.';
    saida.proposta.como_testar = '```math\n@y\n```';
    const bloco = montarBlocoProposta(saida);
    for (const trecho of ['### Objetivo\nCusta <span>$</span><code>@fulano</code><span>$</span> e <span>$</span>`@x`<span>$</span>.\n',
      '### Como testar\n\\```math\n<code>@y</code>\n\\```\n']) {
      assert.ok(bloco.includes(trecho), `${trecho}\n---\n${bloco}`);
    }
  });
  it('bloco no topo: nada do pedido que vem depois (HTML, aspa, cerca ou fórmula sem fim) muda o bloco', () => {
    const saida = saidaTriagemProposta({ resumo: "It's for @fulano." });
    saida.proposta.objetivo = '```\n@Override\n```';
    const bloco = montarBlocoProposta(saida);
    assert.ok(bloco.includes('\nIt\'s for <code>@fulano</code>.\n') && bloco.includes('### Objetivo\n```\n@Override\n```\n'), bloco);
    for (const pedido of [
      '<details>\n<summary>stack\n```\ntrace\n</details>\n\nMais contexto.', '<div>\n```\n\nx', "<div title='\n\nPedido.",
      '<!--\n```\n-->\nx', '<pre>\ncódigo', 'Pedido:\n```js\nconst a = 1;', 'fórmula $$x', '<select>', '<svg>\n<![CDATA[',
    ]) {
      const corpo = aplicarBlocoProposta(pedido, saida);
      assert.equal(corpo, `${bloco}\n\n${pedido}`, pedido);
      assert.equal(aplicarBlocoProposta(corpo, saida), corpo, pedido);
    }
  });
  it('o pedido depois do bloco fica intocado: recuo da 1ª linha, \\r\\n e uma 2ª triagem depois de o autor editar', () => {
    const saida = saidaTriagemProposta();
    const bloco = montarBlocoProposta(saida);
    assert.equal(aplicarBlocoProposta('\n\n    código recuado\n', saida), `${bloco}\n\n    código recuado`);
    assert.equal(aplicarBlocoProposta(' \r\n\t\r\n    código recuado', saida), `${bloco}\n\n    código recuado`);
    assert.equal(aplicarBlocoProposta('Pedido\r\n```\r\nx', saida), `${bloco}\n\nPedido\r\n\`\`\`\r\nx`);
    const corpo = aplicarBlocoProposta('Pedido', saida);
    const editado = corpo.replace('\n\nPedido', '\n\nPedido editado\n~~~~\naberta');
    assert.equal(aplicarBlocoProposta(editado, saida), `${bloco}\n\nPedido editado\n~~~~\naberta`);
    assert.equal(aplicarBlocoProposta(editado, saida).split(PROPOSTA_FIM).length, 2);
  });
  it('corpo do PR: padrões, arquivos, comando, detalhes (parágrafo próprio) e pendências', () => {
    const corpo = montarCorpoPR(saidaImplementacao({
      resumo: 'Fala com @fulano.',
      arquitetura_padroes: [{ padrao: 'P @p `1', onde: 'src/@x.js', porque: 'Q @q `2' }],
      arquivos: [{ caminho: 'a`b/@c.js', mudanca: 'M @m `3' }, { caminho: ' ', mudanca: 'sem caminho' }, { caminho: 'x\n  y.js', mudanca: 'z' }],
      testes: { comando: 'npm test | tee @log', passou: false, detalhes: '|---|\n@y' },
      pendencias: 'Revisar com @time',
    }), 12);
    for (const trecho of ['## O que mudou\nFala com <code>@fulano</code>.\n', '\n- **P <code>@p</code> \\`1** em `src/@x.js` — Q <code>@q</code> \\`2\n',
      "\n- `a'b/@c.js` — M <code>@m</code> \\`3\n", '\n- (vazio) — sem caminho\n', '\n- `x y.js` — z\n',
      '## Testes\n`npm test | tee @log` → falhou ❌\n\n|---|\n<code>@y</code>\n\n## Como testar', '## Pendências\nRevisar com <code>@time</code>\n']) {
      assert.ok(corpo.includes(trecho), `${trecho}\n---\n${corpo}`);
    }
    assert.equal(extrairCloses(corpo), 12);
    // Sem detalhes, como antes: a linha do comando, duas em branco e a próxima seção.
    assert.ok(montarCorpoPR(saidaImplementacao({ testes: { comando: 'make check', passou: true, detalhes: '' } }), 12)
      .includes('\n`make check` → passou ✅\n\n\n## Como testar\n'));
  });
  it('pausa: o motivo não marca ninguém no comentário nem no aviso; o "@claude" da instrução fica', () => {
    const { comentario, aviso } = montarPausa({ etapa: 'ajustar', motivo: 'erro de @fulano <b> \\', runUrl: '', linha: LINHA_PR });
    assert.equal(comentario.split('\n')[1], 'Parei: erro de <code>@fulano</code> &lt;b> \\\\.');
    assert.ok(comentario.includes('Comente `@claude` no PR'), comentario);
    assert.equal(aviso.split('\n')[1], `Parei: erro de ${ARROBA}fulano ${MENOR}b> \\. Comente @claude no PR com uma orientação quando quiser.`);
  });
  it('avisos: o título, a mensagem_aviso, as perguntas, os especialistas e o resumo do PR não marcam ninguém no canal', () => {
    const dados = { ...DADOS, titulo: 'Título @t' };
    const inicio = `${String.fromCodePoint(0x1F6E0)} Esteira · pessoa-a/app-exemplo #12 Título ${ARROBA}t`;
    const proposta = avisoProposta(saidaTriagemProposta({
      mensagem_aviso: 'Fala com @fulano <!channel>', pareceres: [{ especialista: '@ux', veredito: 'ok', resumo: 'r' }],
    }), dados);
    assert.equal(primeira(proposta), inicio);
    assert.ok(proposta.includes(`\nFala com ${ARROBA}fulano ${MENOR}!channel>\n`), proposta);
    assert.ok(proposta.includes(`\nEspecialistas: ${ARROBA}ux ok\n`), proposta);
    const perguntas = avisoPerguntas({ mensagem_aviso: 'm', perguntas: [{ pergunta: '@a?', sugestao: '@b' }] }, dados);
    assert.ok(perguntas.includes(`\n1) ${ARROBA}a? — sugestão: ${ARROBA}b\n`), perguntas);
    assert.ok(avisoRecusa({ mensagem_aviso: 'Não, @x.' }, dados).includes(`\nNão, ${ARROBA}x.\n`));
    assert.ok(avisoPR(saidaImplementacao({ mensagem_aviso: 'PR para @x' }), { ...dados, urlPR: URL_PR }).includes(`\nPR para ${ARROBA}x\n`));
  });
});
