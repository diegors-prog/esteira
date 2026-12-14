import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ESTADOS,
  LABELS,
  acharSegredos,
  comandoAnotacao,
  contarMarcadores,
  ehComando,
  ehComentarioDaEsteira,
  escreverSaida,
  estadoAtual,
  extrairCloses,
  extrairPartes,
  hashProposta,
  inteiroPositivo,
  lerConfig,
  lerConfigDoArquivo,
  lerMarcadorBot,
  linhaAviso,
  linhaAvisoPR,
  marcadorBot,
  neutralizarFechamentos,
  normalizarComando,
  planoTrocaEstado,
  pode,
  regrasFaltandoNaMain,
  separarProposta,
  slug,
  tamanhoAtual,
  tipoAtual,
  truncar,
  ultimaPausa,
  ultimoHashProposta,
  validarConfig,
} from '../lib.mjs';
import { BOT_ACTIONS, CONFIG, DIEGO, ESTRANHO, comentario } from './fixtures.mjs';

const APROVAR = CONFIG.comandos.aprovar;

describe('normalizarComando', () => {
  it('minúsculas, sem acento, espaços colapsados, sem pontuação nas pontas', () => {
    assert.equal(normalizarComando('  Aprovação   Concedida!!! '), 'aprovacao concedida');
    assert.equal(normalizarComando('"Pode   IMPLEMENTAR."'), 'pode implementar');
  });
  it('tira marcadores ocultos e linhas citadas', () => {
    assert.equal(normalizarComando('aprovado\n<!-- esteira:origem=ladino -->'), 'aprovado');
    assert.equal(normalizarComando('> não aprovado\naprovado'), 'aprovado');
  });
  it('texto vazio vira string vazia', () => {
    assert.equal(normalizarComando(null), '');
    assert.equal(normalizarComando('!!!'), '');
  });
});

describe('ehComando', () => {
  it('aceita acento, maiúscula e pontuação', () => {
    assert.equal(ehComando('Aprovado!', APROVAR), true);
    assert.equal(ehComando('APROVADA.', APROVAR), true);
    assert.equal(ehComando('aprovado, pode ir', APROVAR), true);
    assert.equal(ehComando('Pode implementar 🚀', APROVAR), true);
    assert.equal(ehComando('Tenta de nóvo', CONFIG.comandos.tentar_de_novo), true);
  });
  it('não aceita "não aprovado" nem palavra que só começa igual', () => {
    assert.equal(ehComando('não aprovado', APROVAR), false);
    assert.equal(ehComando('aprovadoria', APROVAR), false);
    assert.equal(ehComando('acho que está aprovado', APROVAR), false);
    assert.equal(ehComando('', APROVAR), false);
  });
  it('comentário do Ladino com marcador conta', () => {
    assert.equal(ehComando('aprovado\n\n<!-- esteira:origem=ladino -->', APROVAR), true);
  });
});

describe('slug', () => {
  it('ASCII, sem acento, até 40 caracteres, sem hífen nas pontas', () => {
    assert.equal(slug('Filtro de concluídas'), 'filtro-de-concluidas');
    assert.equal(slug('[Ideia] Ação & reação: modo escuro!'), 'acao-reacao-modo-escuro');
    const longo = slug('um título muito muito comprido que passa de quarenta caracteres com folga');
    assert.ok(longo.length <= 40);
    assert.ok(!longo.endsWith('-'));
    assert.match(longo, /^[a-z0-9-]+$/);
  });
  it('título sem letras vira "issue"', () => {
    assert.equal(slug('🚀🚀'), 'issue');
  });
});

describe('truncar e linhaAviso', () => {
  it('corta com reticências sem quebrar emoji', () => {
    assert.equal(truncar('abcdef', 4), 'abc…');
    assert.equal(truncar('abc', 4), 'abc');
    assert.equal(truncar('😀😀😀', 2), '😀…');
  });
  it('primeira linha no formato do contrato', () => {
    assert.equal(linhaAviso(12, 'Filtro\nde concluídas'), '🛠 Esteira · #12 Filtro de concluídas');
    assert.equal(linhaAvisoPR(3, 'feat: x'), '🛠 Esteira · PR #3 feat: x');
  });
});

describe('marcadores', () => {
  it('monta e lê o marcador da esteira', () => {
    const m = marcadorBot('pausa', { etapa: 'triagem' });
    assert.equal(m, '<!-- esteira:bot tipo=pausa etapa=triagem -->');
    assert.deepEqual({ ...lerMarcadorBot(`${m}\nParei.`) }, { tipo: 'pausa', etapa: 'triagem' });
    assert.equal(lerMarcadorBot('texto\n<!-- esteira:bot tipo=pausa -->'), null);
  });
  it('recusa tipo desconhecido', () => {
    assert.throws(() => marcadorBot('qualquer'));
  });
  it('comentário da esteira exige autor Bot', () => {
    const corpo = marcadorBot('pausa', { etapa: 'implementar' });
    assert.equal(ehComentarioDaEsteira(comentario(BOT_ACTIONS, corpo)), true);
    assert.equal(ehComentarioDaEsteira(comentario(ESTRANHO, corpo)), false);
    // Outro bot (o app do Claude comenta no modo menção) não forja comentário da esteira.
    assert.equal(ehComentarioDaEsteira(comentario({ login: 'claude[bot]', type: 'Bot' }, corpo)), false);
    assert.equal(ehComentarioDaEsteira(comentario({ login: 'github-actions[bot]', type: 'User' }, corpo)), false);
  });
  it('ultimaPausa pega a mais recente e ignora marcador forjado por pessoa', () => {
    const comentarios = [
      comentario(BOT_ACTIONS, marcadorBot('pausa', { etapa: 'triagem' })),
      comentario(BOT_ACTIONS, marcadorBot('pausa', { etapa: 'implementar' })),
      comentario(ESTRANHO, marcadorBot('pausa', { etapa: 'triagem' })),
    ];
    assert.equal(ultimaPausa(comentarios).etapa, 'implementar');
    assert.equal(ultimaPausa([]), null);
  });
  it('contarMarcadores filtra por tipo e extra', () => {
    const comentarios = [
      comentario(BOT_ACTIONS, marcadorBot('perguntas')),
      comentario(BOT_ACTIONS, marcadorBot('ci', { acao: 'corrigi' })),
      comentario(BOT_ACTIONS, marcadorBot('ci', { acao: 'de-novo' })),
      comentario(DIEGO, marcadorBot('perguntas')),
    ];
    assert.equal(contarMarcadores(comentarios, 'perguntas'), 1);
    assert.equal(contarMarcadores(comentarios, 'ci', { acao: 'corrigi' }), 1);
  });
});

describe('labels', () => {
  it('tabela tem 8 estados e as cores do contrato', () => {
    assert.equal(ESTADOS.length, 8);
    assert.equal(LABELS.find((l) => l.nome === 'esteira:pausada').cor, 'D93F0B');
  });
  it('troca de estado remove o anterior e põe o novo', () => {
    const plano = planoTrocaEstado([{ name: 'esteira:proposta' }, { name: 'tamanho:M' }], 'esteira:implementando');
    assert.deepEqual(plano, { remover: ['esteira:proposta'], adicionar: ['esteira:implementando'] });
    assert.deepEqual(planoTrocaEstado(['esteira:pausada'], 'esteira:pausada'), { remover: [], adicionar: [] });
    assert.throws(() => planoTrocaEstado([], 'esteira:inventado'));
  });
  it('lê estado, tamanho e tipo', () => {
    const labels = ['tamanho:G', 'esteira:proposta', 'tipo:fix'];
    assert.equal(estadoAtual(labels), 'esteira:proposta');
    assert.equal(tamanhoAtual(labels), 'G');
    assert.equal(tipoAtual(labels), 'fix');
    assert.equal(tamanhoAtual([]), null);
  });
});

describe('config e permissões', () => {
  it('pode() não diferencia maiúsculas no login', () => {
    assert.equal(pode(CONFIG, 'DiegoRS-Prog', 'aprovar'), true);
    assert.equal(pode(CONFIG, 'so-responde', 'aprovar'), false);
    assert.equal(pode(CONFIG, 'alguem-de-fora', 'pedir'), false);
    assert.equal(pode(CONFIG, undefined, 'pedir'), false);
  });
  it('validarConfig recusa config quebrada', () => {
    assert.doesNotThrow(() => validarConfig(structuredClone(CONFIG)));
    assert.throws(() => validarConfig({ versao: 2 }), /config inválida/);
    assert.throws(() => validarConfig(null));
  });
  it('inteiroPositivo só aceita número de verdade', () => {
    assert.equal(inteiroPositivo('12'), 12);
    assert.throws(() => inteiroPositivo('12; rm -rf /'));
    assert.throws(() => inteiroPositivo('0'));
    assert.throws(() => inteiroPositivo(''));
  });
});

describe('texto de PR e proposta', () => {
  it('extrairCloses acha a issue do PR', () => {
    assert.equal(extrairCloses('bla\n\nCloses #12\n'), 12);
    assert.equal(extrairCloses('fixes: #3'), 3);
    assert.equal(extrairCloses('sem referência'), null);
  });
  it('neutralizarFechamentos impede fechar issue sem querer', () => {
    const t = neutralizarFechamentos('isso fixes #3 e closes owner/repo#4');
    assert.equal(extrairCloses(t), null);
    assert.match(t, /#3/);
  });
  it('separarProposta e extrairPartes', () => {
    const corpo = [
      'Quero um modo escuro.',
      '',
      '<!-- esteira:proposta:inicio -->',
      '## Proposta da esteira',
      '### Partes',
      '1. Tema base',
      '2. Alternar',
      '',
      'Depende de: #4',
      '<!-- esteira:proposta:fim -->',
    ].join('\n');
    const { original, proposta } = separarProposta(corpo);
    assert.equal(original, 'Quero um modo escuro.');
    assert.match(proposta, /^## Proposta da esteira/);
    assert.deepEqual(extrairPartes(corpo), ['Tema base', 'Alternar']);
    assert.deepEqual(separarProposta('só texto'), { original: 'só texto', proposta: null });
  });
});

describe('escreverSaida', () => {
  it('usa delimitador único e suporta multilinha', () => {
    const dir = mkdtempSync(join(tmpdir(), 'esteira-'));
    const arquivo = join(dir, 'output');
    const anterior = process.env.GITHUB_OUTPUT;
    process.env.GITHUB_OUTPUT = arquivo;
    try {
      escreverSaida('aviso', 'linha 1\nlinha 2');
      const conteudo = readFileSync(arquivo, 'utf8');
      const m = /^aviso<<(ESTEIRA_[0-9a-f-]+)\nlinha 1\nlinha 2\n\1\n$/.exec(conteudo);
      assert.ok(m, conteudo);
      assert.throws(() => escreverSaida('nome inválido', 'x'));
    } finally {
      if (anterior === undefined) delete process.env.GITHUB_OUTPUT;
      else process.env.GITHUB_OUTPUT = anterior;
    }
  });
});

describe('comandoAnotacao', () => {
  it('escapa %, CR e LF, e o texto fica numa linha só', () => {
    assert.equal(comandoAnotacao('notice', 'a%b\r\nc'), '::notice::a%25b%0D%0Ac');
    assert.equal(comandoAnotacao('warning', ''), '::warning::');
    assert.equal(comandoAnotacao('error', undefined), '::error::');
  });
  it('recusa nível desconhecido', () => {
    assert.throws(() => comandoAnotacao('debug', 'x'), /nível de anotação inválido/);
  });
});

describe('pausa e contagem só valem com o autor da esteira', () => {
  it('claude[bot] não forja pausa nem perguntas', () => {
    const claude = { login: 'claude[bot]', type: 'Bot' };
    const comentarios = [
      comentario(BOT_ACTIONS, marcadorBot('pausa', { etapa: 'triagem' })),
      comentario(claude, marcadorBot('pausa', { etapa: 'implementar' })),
      comentario(claude, marcadorBot('perguntas')),
    ];
    assert.equal(ultimaPausa(comentarios).etapa, 'triagem');
    assert.equal(contarMarcadores(comentarios, 'perguntas'), 0);
  });
});

describe('hash da proposta', () => {
  const corpo = (texto) => `Pedido\n\n<!-- esteira:proposta:inicio -->\n${texto}\n<!-- esteira:proposta:fim -->\n`;
  it('sha256 em hex do bloco; sem bloco = null', () => {
    assert.match(hashProposta(corpo('## Proposta\nFaz X')), /^[0-9a-f]{64}$/);
    assert.equal(hashProposta('só o pedido'), null);
  });
  it('muda com qualquer edição do bloco, não com o texto de fora nem com fim de linha', () => {
    const h = hashProposta(corpo('## Proposta\nFaz X'));
    assert.notEqual(hashProposta(corpo('## Proposta\nFaz X e Y')), h);
    assert.equal(hashProposta(`Outro pedido\n${corpo('## Proposta\nFaz X')}`), h);
    assert.equal(hashProposta(corpo('## Proposta   \r\nFaz X')), h);
  });
  it('ultimoHashProposta: o da última proposta (ou grande) da esteira; marca de outro autor não vale', () => {
    const h1 = 'a'.repeat(64);
    const h2 = 'b'.repeat(64);
    const comentarios = [
      comentario(BOT_ACTIONS, `${marcadorBot('proposta', { hash: h1 })}\nProposta`),
      comentario(BOT_ACTIONS, `${marcadorBot('grande', { hash: h2 })}\nGrande`),
      comentario(DIEGO, `${marcadorBot('proposta', { hash: h1 })}\nforjado`),
      comentario({ login: 'claude[bot]', type: 'Bot' }, `${marcadorBot('proposta', { hash: h1 })}\nforjado`),
    ];
    assert.equal(ultimoHashProposta(comentarios), h2);
    assert.equal(ultimoHashProposta([comentario(BOT_ACTIONS, marcadorBot('proposta'))]), null);
    assert.equal(ultimoHashProposta([]), null);
  });
});

describe('acharSegredos', () => {
  // Montados em tempo de execução: o arquivo de teste não carrega nada com cara de token de verdade.
  const repetir = (c, n) => c.repeat(n);
  it('acha os formatos conhecidos e devolve só o nome', () => {
    const casos = [
      ['chave da Anthropic', `sk-${'ant'}-oat01-${repetir('x', 30)}`],
      ['token do GitHub', `gh${'s'}_${repetir('A', 36)}`],
      ['token fino do GitHub', `github${'_pat'}_${repetir('B', 40)}`],
      ['JWT', `ey${'J'}${repetir('h', 20)}.ey${'J'}${repetir('p', 20)}.sig`],
      ['token de bot do Telegram', `123456789:${repetir('C', 34)}-`],
    ];
    for (const [nome, valor] of casos) {
      const achados = acharSegredos(`texto antes ${valor} texto depois`);
      assert.deepEqual(achados, [nome], nome);
      assert.ok(!achados.join(' ').includes(valor));
    }
  });
  it('texto comum passa', () => {
    assert.deepEqual(acharSegredos('Adiciona filtro de concluídas em src/tarefas.js (#12). Testes: 42 ok.'), []);
    assert.deepEqual(acharSegredos(undefined), []);
  });
});

describe('regrasFaltandoNaMain', () => {
  // Resposta real de GET /rules/branches/main do esteira-ladino em 12/12/2026 (ruleset final).
  const COMPLETO = [
    { type: 'deletion' },
    { type: 'non_fast_forward' },
    { type: 'pull_request', parameters: { required_approving_review_count: 1, require_code_owner_review: true,
      dismiss_stale_reviews_on_push: true, require_last_push_approval: false } },
    { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: false,
      required_status_checks: [{ context: 'actionlint', integration_id: 15368 }, { context: 'testes', integration_id: 15368 }] } },
  ];
  const trocar = (tipo, parametros) => COMPLETO.map((r) => (r.type === tipo ? { ...r, parameters: { ...r.parameters, ...parametros } } : r));

  it('o ruleset final passa', () => {
    assert.deepEqual(regrasFaltandoNaMain(COMPLETO), []);
  });
  it('sem PR obrigatório ou sem bloqueio de force push, não passa', () => {
    assert.deepEqual(regrasFaltandoNaMain(COMPLETO.filter((r) => r.type !== 'non_fast_forward')), ['non_fast_forward']);
    assert.ok(regrasFaltandoNaMain(COMPLETO.filter((r) => r.type !== 'pull_request')).includes('pull_request'));
  });
  it('0 aprovações, sem Code Owners ou sem descartar aprovação velha, não passa', () => {
    assert.deepEqual(regrasFaltandoNaMain(trocar('pull_request', { required_approving_review_count: 0 })), ['pelo menos 1 aprovação no PR']);
    assert.deepEqual(regrasFaltandoNaMain(trocar('pull_request', { require_code_owner_review: false })), ['revisão de Code Owners']);
    assert.deepEqual(regrasFaltandoNaMain(trocar('pull_request', { dismiss_stale_reviews_on_push: false })), ['descartar aprovação velha a cada push']);
  });
  it('sem os checks testes e actionlint, não passa', () => {
    assert.deepEqual(regrasFaltandoNaMain(COMPLETO.filter((r) => r.type !== 'required_status_checks')),
      ['check obrigatório testes', 'check obrigatório actionlint']);
    assert.deepEqual(regrasFaltandoNaMain(trocar('required_status_checks', { required_status_checks: [{ context: 'testes' }] })),
      ['check obrigatório actionlint']);
  });
  it('resposta vazia ou estranha falha fechado', () => {
    assert.ok(regrasFaltandoNaMain(null).length >= 4);
    assert.ok(regrasFaltandoNaMain([null, 'x', { type: 'pull_request' }]).includes('pelo menos 1 aprovação no PR'));
  });
});

describe('lerConfig', () => {
  it('lê o JSON validado de ESTEIRA_CONFIG (a saída config do decidir)', () => {
    assert.deepEqual(lerConfig({ ESTEIRA_CONFIG: JSON.stringify(CONFIG) }), JSON.parse(JSON.stringify(CONFIG)));
  });

  it('ESTEIRA_CONFIG que não é JSON, ou config inválida: erro', () => {
    assert.throws(() => lerConfig({ ESTEIRA_CONFIG: '{nao' }), /ESTEIRA_CONFIG não é JSON válido/);
    assert.throws(() => lerConfig({ ESTEIRA_CONFIG: JSON.stringify({ ...CONFIG, versao: 9 }) }), /config inválida/);
  });

  it('sem ESTEIRA_CONFIG, lê o arquivo (só o decidir e a guarda fazem isso)', () => {
    const pasta = mkdtempSync(join(tmpdir(), 'config-'));
    const arquivo = join(pasta, 'config.json');
    writeFileSync(arquivo, JSON.stringify(CONFIG));
    assert.deepEqual(lerConfigDoArquivo(arquivo), JSON.parse(JSON.stringify(CONFIG)));
  });
});
