import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validarTriagem } from '../aplicar-triagem.mjs';
import { REGEX_BRANCH, arquivosProibidos, ciDoPushJaFalhou, validarImplementacao } from '../abrir-pr.mjs';
import { IMPLEMENTACAO_SCHEMA, TRIAGEM_SCHEMA, lerSaidaEstruturada, validarSchema } from '../schemas.mjs';
import { saidaImplementacao, saidaTriagemProposta } from './fixtures.mjs';

const perguntar = (extra = {}) => ({
  acao: 'perguntar',
  tamanho: 'P',
  tipo: 'feature',
  titulo_curto: 'Contador',
  resumo: 'Mostrar quantas faltam.',
  perguntas: [{ pergunta: 'Onde mostrar?', sugestao: 'No título da lista' }],
  mensagem_telegram: 'Tenho uma pergunta.',
  ...extra,
});

describe('validarSchema', () => {
  it('pega tipo errado, enum fora da lista, obrigatório faltando e limites', () => {
    const erros = validarSchema({ acao: 'talvez', tamanho: 'P', tipo: 'feature', titulo_curto: 'x'.repeat(81), resumo: 1 }, TRIAGEM_SCHEMA);
    assert.ok(erros.some((e) => e.includes('$.acao')));
    assert.ok(erros.some((e) => e.includes('titulo_curto') && e.includes('80')));
    assert.ok(erros.some((e) => e.includes('$.resumo') && e.includes('string')));
    assert.ok(erros.some((e) => e.includes('mensagem_telegram') && e.includes('obrigatório')));
  });
  it('integer não aceita fração', () => {
    assert.equal(validarSchema(1.5, { type: 'integer' }).length, 1);
    assert.equal(validarSchema(2, { type: 'integer' }).length, 0);
  });
  it('schemas são JSON sem aspa simples (vão no claude_args)', () => {
    for (const schema of [TRIAGEM_SCHEMA, IMPLEMENTACAO_SCHEMA]) {
      const json = JSON.stringify(schema);
      assert.ok(!json.includes("'"));
      assert.deepEqual(JSON.parse(json), JSON.parse(JSON.stringify(schema)));
    }
  });
});

describe('lerSaidaEstruturada', () => {
  it('vazio, lixo e não-objeto viram erro legível', () => {
    assert.equal(lerSaidaEstruturada('').ok, false);
    assert.equal(lerSaidaEstruturada(undefined).ok, false);
    assert.equal(lerSaidaEstruturada('{quebrado').ok, false);
    assert.equal(lerSaidaEstruturada('[1,2]').ok, false);
    assert.equal(lerSaidaEstruturada('{"a":1}').ok, true);
  });
});

describe('validarTriagem', () => {
  it('proposta válida passa (string JSON, como vem do action)', () => {
    const r = validarTriagem(JSON.stringify(saidaTriagemProposta()), { rodada: 1, max: 2, numero: 7 });
    assert.equal(r.ok, true, JSON.stringify(r.erros));
    assert.equal(r.valor.acao, 'propor');
  });
  it('perguntar exige de 1 a 5 perguntas', () => {
    assert.equal(validarTriagem(perguntar({ perguntas: [] }), { rodada: 1, max: 2 }).ok, false);
    const seis = Array.from({ length: 6 }, () => ({ pergunta: 'p', sugestao: 's' }));
    assert.equal(validarTriagem(perguntar({ perguntas: seis }), { rodada: 1, max: 2 }).ok, false);
    assert.equal(validarTriagem(perguntar(), { rodada: 1, max: 2 }).ok, true);
  });
  it('na última rodada não pode perguntar', () => {
    const r = validarTriagem(perguntar(), { rodada: 2, max: 2 });
    assert.equal(r.ok, false);
    assert.match(r.erros.join(' '), /última/);
  });
  it('propor exige proposta; recusar exige motivo', () => {
    assert.equal(validarTriagem(saidaTriagemProposta({ proposta: undefined }), { rodada: 1, max: 2 }).ok, false);
    const recusa = { ...perguntar(), acao: 'recusar', perguntas: undefined };
    assert.equal(validarTriagem(recusa, { rodada: 1, max: 2 }).ok, false);
    assert.equal(validarTriagem({ ...recusa, motivo_recusa: 'Fora do escopo.' }, { rodada: 1, max: 2 }).ok, true);
  });
  it('tamanho G exige 2+ partes', () => {
    const g = saidaTriagemProposta({ tamanho: 'G' });
    assert.equal(validarTriagem(g, { rodada: 1, max: 2 }).ok, false);
    g.proposta.partes = ['Parte 1', 'Parte 2'];
    assert.equal(validarTriagem(g, { rodada: 1, max: 2 }).ok, true);
  });
  it('depende_de não pode citar a própria issue nem número inválido', () => {
    assert.equal(validarTriagem(saidaTriagemProposta({ depende_de: [7] }), { rodada: 1, max: 2, numero: 7 }).ok, false);
    assert.equal(validarTriagem(saidaTriagemProposta({ depende_de: [0] }), { rodada: 1, max: 2, numero: 7 }).ok, false);
    assert.equal(validarTriagem(saidaTriagemProposta({ depende_de: [3] }), { rodada: 1, max: 2, numero: 7 }).ok, true);
  });
  it('saída vazia (action pulou) é inválida', () => {
    assert.equal(validarTriagem('', { rodada: 1, max: 2 }).ok, false);
  });
});

describe('validarImplementacao', () => {
  it('saída boa passa', () => {
    assert.equal(validarImplementacao(JSON.stringify(saidaImplementacao())).ok, true);
  });
  it('quebradas não passam', () => {
    assert.equal(validarImplementacao(saidaImplementacao({ status: 'quase' })).ok, false);
    assert.equal(validarImplementacao(saidaImplementacao({ titulo_pr: 'x'.repeat(73) })).ok, false);
    assert.equal(validarImplementacao(saidaImplementacao({ testes: { comando: 'npm test', passou: 'sim', detalhes: '' } })).ok, false);
    assert.equal(validarImplementacao(saidaImplementacao({ arquivos: [] })).ok, false);
    assert.equal(validarImplementacao('null').ok, false);
  });
  it('nao_consegui sem arquivos é válido (o workflow pausa)', () => {
    const r = validarImplementacao(saidaImplementacao({ status: 'nao_consegui', arquivos: [] }));
    assert.equal(r.ok, true);
  });
});

describe('guardas da obra', () => {
  it('arquivos proibidos: a esteira, a config do Claude, as regras e o que roda na CI', () => {
    assert.deepEqual(
      arquivosProibidos([
        'src/a.js', '.github/workflows/ci.yml', '.esteira/config.json', '.claude/settings.json', '.esteira/contexto.md',
        '.claude/skills/esteira-implementar/SKILL.md', 'CLAUDE.md', 'package.json', '.gitignore', '.mcp.json',
        'test/a.test.js', 'public/app.js', 'README.md', 'docs/CLAUDE.md', 'src/package.json',
      ]),
      [
        '.github/workflows/ci.yml', '.esteira/config.json', '.claude/settings.json', '.esteira/contexto.md',
        '.claude/skills/esteira-implementar/SKILL.md', 'CLAUDE.md', 'package.json', '.gitignore', '.mcp.json',
      ],
    );
  });
  it('arquivos proibidos: "./" na frente não escapa', () => {
    assert.deepEqual(arquivosProibidos(['./.github/x.yml', './src/a.js']), ['./.github/x.yml']);
  });
  it('CI do push que já falhou antes do PR', () => {
    const run = (extra) => ({ name: 'CI', event: 'push', status: 'completed', conclusion: 'failure', ...extra });
    assert.equal(ciDoPushJaFalhou([run()]), true);
    assert.equal(ciDoPushJaFalhou([run({ conclusion: 'success' })]), false);
    assert.equal(ciDoPushJaFalhou([run({ status: 'in_progress', conclusion: null })]), false);
    assert.equal(ciDoPushJaFalhou([run({ name: 'Outro' })]), false);
    assert.equal(ciDoPushJaFalhou(undefined), false);
  });
  it('branch da obra', () => {
    assert.match('feature/12-filtro-de-concluidas', REGEX_BRANCH);
    assert.match('fix/3-erro-t2', REGEX_BRANCH);
    assert.doesNotMatch('main', REGEX_BRANCH);
    assert.doesNotMatch('feature/12-x; rm -rf', REGEX_BRANCH);
  });
});
