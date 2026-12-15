import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validarTriagem } from '../aplicar-triagem.mjs';
import * as abrirPr from '../abrir-pr.mjs';
import { REGEX_BRANCH, ciDoPushJaFalhou, nomesDaComparacao, validarImplementacao } from '../abrir-pr.mjs';
import * as lib from '../lib.mjs';
import { REGEX_BRANCH_ESTEIRA, arquivosProibidos } from '../lib.mjs';
import { IMPLEMENTACAO_SCHEMA, TRIAGEM_SCHEMA, lerSaidaEstruturada, validarSchema } from '../schemas.mjs';
import { CONFIG, saidaImplementacao, saidaTriagemProposta } from './fixtures.mjs';

const perguntar = (extra = {}) => ({
  acao: 'perguntar',
  tamanho: 'P',
  tipo: 'feature',
  titulo_curto: 'Contador',
  resumo: 'Mostrar quantas faltam.',
  perguntas: [{ pergunta: 'Onde mostrar?', sugestao: 'No título da lista' }],
  mensagem_aviso: 'Tenho uma pergunta.',
  ...extra,
});

describe('validarSchema', () => {
  it('pega tipo errado, enum fora da lista, obrigatório faltando e limites', () => {
    const erros = validarSchema({ acao: 'talvez', tamanho: 'P', tipo: 'feature', titulo_curto: 'x'.repeat(81), resumo: 1 }, TRIAGEM_SCHEMA);
    assert.ok(erros.some((e) => e.includes('$.acao')));
    assert.ok(erros.some((e) => e.includes('titulo_curto') && e.includes('80')));
    assert.ok(erros.some((e) => e.includes('$.resumo') && e.includes('string')));
    assert.ok(erros.some((e) => e.includes('mensagem_aviso') && e.includes('obrigatório')));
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

describe('mensagem_aviso: o corpo do aviso, nas duas saídas', () => {
  /** O nome antigo do campo, montado aqui para não ficar escrito. */
  const NOME_VELHO = ['mensagem', 'telegram'].join('_');

  it('os dois schemas exigem mensagem_aviso, cada um com o seu limite, e não citam o nome antigo', () => {
    assert.ok(TRIAGEM_SCHEMA.required.includes('mensagem_aviso'));
    assert.deepEqual(TRIAGEM_SCHEMA.properties.mensagem_aviso, { type: 'string', maxLength: 1200 });
    assert.ok(IMPLEMENTACAO_SCHEMA.required.includes('mensagem_aviso'));
    assert.deepEqual(IMPLEMENTACAO_SCHEMA.properties.mensagem_aviso, { type: 'string', maxLength: 1500 });
    for (const schema of [TRIAGEM_SCHEMA, IMPLEMENTACAO_SCHEMA]) assert.ok(!JSON.stringify(schema).includes(NOME_VELHO));
  });
  it('saída só com o nome antigo é inválida', () => {
    const triagem = JSON.stringify(perguntar({ mensagem_aviso: undefined, [NOME_VELHO]: 'Tenho uma pergunta.' }));
    assert.deepEqual(validarTriagem(triagem, { rodada: 1, max: 2 }), { ok: false, erros: ['$.mensagem_aviso: obrigatório'] });
    const implementacao = JSON.stringify(saidaImplementacao({ mensagem_aviso: undefined, [NOME_VELHO]: 'PR aberto.' }));
    assert.deepEqual(validarImplementacao(implementacao), { ok: false, erros: ['$.mensagem_aviso: obrigatório'] });
  });
  it('só espaços não vale', () => {
    assert.deepEqual(validarTriagem(perguntar({ mensagem_aviso: '   \n ' }), { rodada: 1, max: 2 }).erros, ['mensagem_aviso vazia']);
    assert.deepEqual(validarImplementacao(saidaImplementacao({ mensagem_aviso: '  ' })).erros, ['mensagem_aviso vazia']);
  });
  it('limites: 1200 caracteres na triagem e 1500 na implementação', () => {
    assert.equal(validarTriagem(perguntar({ mensagem_aviso: 'x'.repeat(1200) }), { rodada: 1, max: 2 }).ok, true);
    assert.deepEqual(validarTriagem(perguntar({ mensagem_aviso: 'x'.repeat(1201) }), { rodada: 1, max: 2 }).erros,
      ['$.mensagem_aviso: passa de 1200 caracteres']);
    assert.equal(validarImplementacao(saidaImplementacao({ mensagem_aviso: 'x'.repeat(1500) })).ok, true);
    assert.deepEqual(validarImplementacao(saidaImplementacao({ mensagem_aviso: 'x'.repeat(1501) })).erros,
      ['$.mensagem_aviso: passa de 1500 caracteres']);
  });
});

describe('guardas da obra', () => {
  it('uma lista só: o lib não tem outra lista de protegidos e o abrir-pr não reexporta a conferência', () => {
    assert.equal('CAMINHOS_PROTEGIDOS' in lib, false);
    assert.equal('arquivosProibidos' in abrirPr, false);
  });
  it('sem extras, valem os fixos: a esteira, a config do Claude, o que roda na CI e quem revisa', () => {
    assert.deepEqual(
      arquivosProibidos([
        'src/a.js', '.github/workflows/ci.yml', '.esteira/config.json', '.claude/settings.json', '.esteira/contexto.md',
        '.claude/skills/esteira-implementar/SKILL.md', 'CLAUDE.md', 'package.json', '.gitignore', '.mcp.json',
        'test/a.test.js', 'public/app.js', 'README.md', 'docs/CLAUDE.md', 'src/package.json', 'CODEOWNERS',
        'docs/CODEOWNERS', 'src/CODEOWNERS', 'app/.claude/agents/x.md', 'src/AGENTS.md', '.husky/pre-commit', '.claude',
      ], []),
      [
        '.github/workflows/ci.yml', '.esteira/config.json', '.claude/settings.json', '.esteira/contexto.md',
        '.claude/skills/esteira-implementar/SKILL.md', 'CLAUDE.md', '.gitignore', '.mcp.json', 'docs/CLAUDE.md',
        'CODEOWNERS', 'docs/CODEOWNERS', 'app/.claude/agents/x.md', 'src/AGENTS.md', '.husky/pre-commit', '.claude',
      ],
    );
  });
  it('o extra do config entra na lista, ancorado na raiz; "**/" vale em qualquer pasta', () => {
    const nomes = ['package.json', 'src/package.json', 'lib/a.js', 'Package.JSON'];
    assert.deepEqual(arquivosProibidos(nomes, []), []);
    assert.deepEqual(arquivosProibidos(nomes, ['package.json']), ['package.json', 'Package.JSON']);
    assert.deepEqual(arquivosProibidos(nomes, ['**/package.json']), ['package.json', 'src/package.json', 'Package.JSON']);
  });
  it('"./" na frente e maiúsculas trocadas não escapam', () => {
    assert.deepEqual(
      arquivosProibidos(['./.github/x.yml', './src/a.js', 'Claude.md', '.GitHub/x', 'codeowners', 'Docs/CodeOwners'], []),
      ['./.github/x.yml', 'Claude.md', '.GitHub/x', 'codeowners', 'Docs/CodeOwners'],
    );
  });
  it('na API de compare, a renomeação conta o nome de antes e o de depois', () => {
    const arquivos = [
      { filename: 'src/a.js', status: 'modified' },
      { filename: 'src/b.js', previous_filename: '.github/workflows/ci.yml', status: 'renamed' },
      { filename: 'docs/CLAUDE.md', previous_filename: 'docs/x.md', status: 'renamed' },
    ];
    assert.deepEqual(nomesDaComparacao(arquivos),
      ['src/a.js', 'src/b.js', '.github/workflows/ci.yml', 'docs/CLAUDE.md', 'docs/x.md']);
    assert.deepEqual(arquivosProibidos(nomesDaComparacao(arquivos), CONFIG.caminhos.protegidos),
      ['.github/workflows/ci.yml', 'docs/CLAUDE.md']);
    assert.deepEqual(nomesDaComparacao(undefined), []);
  });
  it('na API de compare vale a mesma dobra do disco: s longo, ligadura e ignorável não escapam', () => {
    // Montados na hora: o arquivo de teste não carrega letra que se confunde com ASCII nem invisível.
    const sLongo = String.fromCodePoint(0x17F);
    const arquivos = [
      { filename: `.hu${sLongo}ky/pre-commit`, status: 'added' },
      { filename: 'src/b.js', previous_filename: `src/AGENT${sLongo}.md`, status: 'renamed' },
      { filename: `.e${String.fromCodePoint(0xFB06)}eira/config.json`, status: 'added' },
      { filename: `CLAUDE${String.fromCodePoint(0x200B)}.md`, status: 'added' },
      { filename: `package.j${sLongo}on`, status: 'modified' },
      { filename: 'src/ação.js', status: 'added' },
    ];
    assert.deepEqual(arquivosProibidos(nomesDaComparacao(arquivos), CONFIG.caminhos.protegidos), [
      `.hu${sLongo}ky/pre-commit`, `src/AGENT${sLongo}.md`, `.e${String.fromCodePoint(0xFB06)}eira/config.json`,
      `CLAUDE${String.fromCodePoint(0x200B)}.md`, `package.j${sLongo}on`,
    ]);
  });
  it('entrada sem nome na API conta como protegida (fecha na dúvida)', () => {
    assert.deepEqual(nomesDaComparacao([{}, null, { filename: 'a.js', previous_filename: '' }]), [undefined, undefined, 'a.js', '']);
    assert.deepEqual(arquivosProibidos(nomesDaComparacao([{}, null, { filename: 'a.js', previous_filename: '' }]), []),
      [undefined, undefined, '']);
  });
  it('CI do push que já falhou antes do PR, pelo nome da CI do config', () => {
    const nome = CONFIG.ci.workflow;
    const run = (extra) => ({ name: nome, event: 'push', status: 'completed', conclusion: 'failure', ...extra });
    assert.equal(nome, 'Checagem');
    assert.equal(ciDoPushJaFalhou([run()], nome), true);
    assert.equal(ciDoPushJaFalhou([null, run()], nome), true);
    assert.equal(ciDoPushJaFalhou([run({ conclusion: 'success' })], nome), false);
    assert.equal(ciDoPushJaFalhou([run({ status: 'in_progress', conclusion: null })], nome), false);
    assert.equal(ciDoPushJaFalhou([run({ event: 'pull_request' })], nome), false);
    assert.equal(ciDoPushJaFalhou([run({ name: 'Outro' })], nome), false);
    assert.equal(ciDoPushJaFalhou([run({ name: 'CI' })], nome), false);
    assert.equal(ciDoPushJaFalhou(undefined, nome), false);
  });
  it('sem o nome da CI, lança: nenhum nome vem fixo do código', () => {
    const falhou = [{ name: 'CI', event: 'push', status: 'completed', conclusion: 'failure' }];
    for (const nome of [undefined, '', null, 7]) {
      assert.throws(() => ciDoPushJaFalhou(falhou, nome), /^Error: ciDoPushJaFalhou: falta o nome da CI \(ci\.workflow do config\)$/,
        String(nome));
    }
  });
  it('branch da obra: a regra única do lib (esteira/<n>-<slug>)', () => {
    assert.equal(REGEX_BRANCH, REGEX_BRANCH_ESTEIRA);
    assert.match('esteira/12-filtro-de-concluidas', REGEX_BRANCH);
    assert.match('esteira/3-erro-t2', REGEX_BRANCH);
    for (const branch of ['feature/12-filtro-de-concluidas', 'fix/3-erro-t2', 'main', 'trunk', 'esteira/x', 'esteira/12-x; rm -rf']) {
      assert.doesNotMatch(branch, REGEX_BRANCH);
    }
  });
});
