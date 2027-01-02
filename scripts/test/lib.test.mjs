import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ESTADOS,
  ESTADOS_VIVOS,
  ESTADO_FINAL,
  LABELS,
  LABEL_ALERTA,
  PREFIXO_BRANCH,
  PROTEGIDOS_EM_QUALQUER_PASTA,
  PROTEGIDOS_RAIZ,
  REGEX_BASE,
  REGEX_BRANCH_ESTEIRA,
  REGEX_CHAVE_ORIGEM,
  REGEX_REPO,
  REGRAS_EXIGIDAS_BASE,
  acharSegredos,
  anexarResumo,
  arquivosProibidos,
  casaGlob,
  comandoAnotacao,
  contarMarcadores,
  dobrar,
  ehBranchDaEsteira,
  ehComando,
  ehComentarioDaEsteira,
  ehProtegido,
  escreverSaida,
  estadoAtual,
  extrairCloses,
  extrairPartes,
  hashProposta,
  inteiroPositivo,
  lerMarcadorBot,
  linhaAviso,
  linhaAvisoGuarda,
  linhaAvisoPR,
  linhaDoPR,
  marcadorBot,
  neutralizarFechamentos,
  neutralizarMencoes,
  neutralizarMencoesNoAviso,
  nomeSeguro,
  normalizarComando,
  numeroDaBranch,
  origemDoComentario,
  planoTrocaEstado,
  pode,
  regrasFaltandoNaBase,
  repo,
  rodarCli,
  separarProposta,
  slug,
  tamanhoAtual,
  temFechamento,
  tipoAtual,
  truncar,
  ultimaPausa,
  ultimoHashProposta,
} from '../lib.mjs';
import * as lib from '../lib.mjs';
import * as segredos from '../segredos.mjs';
import { REGEX_BASE as REGEX_BASE_DO_CONFIG } from '../config.mjs';
import { BOT_ACTIONS, CONFIG, CONFIG_SO_RESPONDE, ESTRANHO, REPOSITORIO, TITULAR, comentario } from './fixtures.mjs';

const APROVAR = CONFIG.comandos.aprovar;

describe('normalizarComando', () => {
  it('minúsculas, sem acento, espaços colapsados, sem pontuação nas pontas', () => {
    assert.equal(normalizarComando('  Aprovação   Concedida!!! '), 'aprovacao concedida');
    assert.equal(normalizarComando('"Pode   IMPLEMENTAR."'), 'pode implementar');
  });
  it('tira marcadores ocultos e linhas citadas', () => {
    assert.equal(normalizarComando('aprovado\n<!-- esteira:origem=chat -->'), 'aprovado');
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
  it('comentário de adaptador com marcador conta', () => {
    assert.equal(ehComando('aprovado\n\n<!-- esteira:origem=chat -->', APROVAR), true);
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

describe('truncar e 1ª linha dos avisos', () => {
  // Pontos de código que algum leitor trata como quebra de linha (ou que são controle): nenhum fica no título.
  const QUEBRAS = [0x0a, 0x0d, 0x09, 0x0b, 0x0c, 0x1c, 0x1d, 0x1e, 0x85, 0x2028, 0x2029, 0x00, 0x7f];
  const ERRO_REPOSITORIO = '1ª linha do aviso: repositório inválido (use o GITHUB_REPOSITORY, no formato <dono>/<repo>)';

  it('corta com reticências sem quebrar emoji', () => {
    assert.equal(truncar('abcdef', 4), 'abc…');
    assert.equal(truncar('abc', 4), 'abc');
    assert.equal(truncar('😀😀😀', 2), '😀…');
  });
  it('issue, PR e guarda no formato do contrato, com o repositório', () => {
    assert.equal(linhaAviso(REPOSITORIO, 12, 'Filtro de concluídas'), '🛠 Esteira · pessoa-a/app-exemplo #12 Filtro de concluídas');
    assert.equal(linhaAvisoPR(REPOSITORIO, 3, 'feat: x'), '🛠 Esteira · pessoa-a/app-exemplo PR #3 feat: x');
    assert.equal(linhaAvisoGuarda(REPOSITORIO, 'trunk'), '🛠 Esteira · pessoa-a/app-exemplo trunk');
    assert.equal(linhaAvisoGuarda('org-x/app.web_2', 'release/1.0'), '🛠 Esteira · org-x/app.web_2 release/1.0');
    assert.equal(linhaAviso(REPOSITORIO, '12', 'x'), '🛠 Esteira · pessoa-a/app-exemplo #12 x');
  });
  it('título vazio não deixa espaço no fim', () => {
    for (const titulo of ['', '   ', undefined, null]) {
      assert.equal(linhaAviso(REPOSITORIO, 12, titulo), '🛠 Esteira · pessoa-a/app-exemplo #12', String(titulo));
      assert.equal(linhaAvisoPR(REPOSITORIO, 3, titulo), '🛠 Esteira · pessoa-a/app-exemplo PR #3', String(titulo));
    }
  });
  it('o título fica numa linha só: espaços colapsam e todo caractere de controle vira espaço', () => {
    assert.equal(linhaAviso(REPOSITORIO, 12, '  Filtro\n\nde   concluídas  '), '🛠 Esteira · pessoa-a/app-exemplo #12 Filtro de concluídas');
    for (const ponto of QUEBRAS) {
      const titulo = `a${String.fromCodePoint(ponto)}b`;
      assert.equal(linhaAviso(REPOSITORIO, 12, titulo), '🛠 Esteira · pessoa-a/app-exemplo #12 a b', ponto.toString(16));
      assert.equal(linhaAvisoPR(REPOSITORIO, 3, titulo), '🛠 Esteira · pessoa-a/app-exemplo PR #3 a b', ponto.toString(16));
    }
  });
  it('um título que imita outra 1ª linha fica depois do número, na mesma linha', () => {
    assert.equal(linhaAviso(REPOSITORIO, 12, 'x\n🛠 Esteira · outro/repo #1 y'),
      '🛠 Esteira · pessoa-a/app-exemplo #12 x 🛠 Esteira · outro/repo #1 y');
    assert.equal(linhaAvisoPR(REPOSITORIO, 3, '#99 outro'), '🛠 Esteira · pessoa-a/app-exemplo PR #3 #99 outro');
  });
  it('repositório fora de dono/repo lança, com erro fixo (não ecoa o valor)', () => {
    for (const repositorio of [undefined, null, '', 'sem-barra', 'a/b/c', 'a/b c', 'a/b\n#9', 12, ' x/y', 'x/y ', '/x', 'x/']) {
      assert.throws(() => linhaAviso(repositorio, 12, 'T'), { message: ERRO_REPOSITORIO }, String(repositorio));
      assert.throws(() => linhaAvisoPR(repositorio, 3, 'T'), { message: ERRO_REPOSITORIO }, String(repositorio));
      assert.throws(() => linhaAvisoGuarda(repositorio, 'trunk'), { message: ERRO_REPOSITORIO }, String(repositorio));
    }
  });
  it('a chamada no formato antigo (o número primeiro) lança', () => {
    assert.throws(() => linhaAviso(12, 'Filtro'), { message: ERRO_REPOSITORIO });
    assert.throws(() => linhaAvisoPR(3, 'feat: x'), { message: ERRO_REPOSITORIO });
  });
  it('número fora de inteiro positivo lança', () => {
    // 2 ** 53 passa do inteiro seguro do JavaScript, o teto do inteiroPositivo.
    for (const numero of [0, -1, '12a', 1.5, '', null, undefined, '0012', 'x', 2 ** 53]) {
      assert.throws(() => linhaAviso(REPOSITORIO, numero, 'T'), /número inválido/, String(numero));
      assert.throws(() => linhaAvisoPR(REPOSITORIO, numero, 'T'), /número inválido/, String(numero));
    }
  });
  it('a base do alerta da guarda segue a regra de branches.base', () => {
    for (const base of ['', 'a b', 'x\ny', 'trunk\n', '-x', 'a..b', 'a#1', undefined, null, 7, 'x'.repeat(101)]) {
      assert.throws(() => linhaAvisoGuarda(REPOSITORIO, base), /base inválida/, String(base));
    }
    assert.equal(linhaAvisoGuarda(REPOSITORIO, 'x'.repeat(100)), `🛠 Esteira · pessoa-a/app-exemplo ${'x'.repeat(100)}`);
    assert.equal(REGEX_BASE_DO_CONFIG, REGEX_BASE);
  });
  it('a lib não exporta marcador de origem fixo nem 1ª linha pronta', () => {
    for (const [nome, valor] of Object.entries(lib)) {
      if (typeof valor !== 'string') continue;
      assert.ok(!valor.includes('esteira:origem='), nome);
      assert.ok(!valor.startsWith('🛠'), nome);
    }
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
      comentario(TITULAR, marcadorBot('perguntas')),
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
  it('os estados vivos (que saem quando a issue fecha): os 7 que não são a recusa; o alerta nunca é estado', () => {
    assert.equal(ESTADO_FINAL, 'esteira:recusada');
    assert.ok(ESTADOS.includes(ESTADO_FINAL));
    assert.equal(ESTADOS_VIVOS.length, 7);
    assert.deepEqual(ESTADOS_VIVOS, ESTADOS.filter((e) => e !== 'esteira:recusada'));
    assert.equal(LABEL_ALERTA.nome, 'esteira:alerta');
    assert.ok(!ESTADOS_VIVOS.includes(LABEL_ALERTA.nome));
    assert.ok(Object.isFrozen(ESTADOS_VIVOS));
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

describe('permissões e números', () => {
  it('pode() não diferencia maiúsculas no login e só dá o que a pessoa tem', () => {
    assert.equal(pode(CONFIG, 'Pessoa-A', 'aprovar'), true);
    assert.equal(pode(CONFIG_SO_RESPONDE, 'PESSOA-B', 'responder'), true);
    assert.equal(pode(CONFIG_SO_RESPONDE, 'pessoa-b', 'aprovar'), false);
    assert.equal(pode(CONFIG_SO_RESPONDE, 'pessoa-a', 'pedir'), false);
    assert.equal(pode(CONFIG, 'alguem-de-fora', 'pedir'), false);
    assert.equal(pode(CONFIG, undefined, 'pedir'), false);
  });
  it('inteiroPositivo só aceita número de verdade', () => {
    assert.equal(inteiroPositivo('12'), 12);
    assert.equal(inteiroPositivo(' 12 '), 12);
    assert.throws(() => inteiroPositivo('12; rm -rf /'));
    assert.throws(() => inteiroPositivo('0'));
    assert.throws(() => inteiroPositivo(''));
    // Os dois últimos são dígitos de outras escritas (arábicos e de largura cheia): só 0-9 contam.
    for (const torto of ['01', '+1', '-1', '1.0', '1e3', '0x10', '1 2', '\u0661\u0662', '\uFF11\uFF12']) {
      assert.throws(() => inteiroPositivo(torto), /inválido/, torto);
    }
  });
  it('inteiroPositivo aceita os ids grandes do GitHub, até o inteiro seguro do JavaScript', () => {
    // O run da CI que falhou na fumaça em 19/12/2026 tinha 11 dígitos, e os ids de job já têm 12.
    assert.equal(inteiroPositivo('50534401654', 'RUN_ID'), 50534401654);
    assert.equal(inteiroPositivo('155928088307'), 155928088307);
    assert.equal(inteiroPositivo(String(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);
    // Depois dele o Number arredonda (9007199254740993 viraria 9007199254740992): recusa em vez de trocar o número.
    assert.throws(() => inteiroPositivo('9007199254740992'), /inválido/);
    assert.throws(() => inteiroPositivo('9007199254740993'), /inválido/);
    assert.throws(() => inteiroPositivo('9'.repeat(400)), /inválido/);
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
    // Também com GH-n e com o endereço da issue ou do PR.
    assert.equal(neutralizarFechamentos('Fixes GH-9 e resolves: https://github.com/d/r/issues/9 e closes https://github.com/d/r/pull/9'),
      'Fixes → GH-9 e resolves → https://github.com/d/r/issues/9 e closes → https://github.com/d/r/pull/9');
    // Também formas fora da documentação, que o GitHub talvez leia como fechamento (a conferir num repositório
    // descartável no passo 7): sem espaço, com " :", invisível no meio, "#" como entidade do HTML (com zeros também),
    // "ſ" no lugar do "s", endereço sem o https:// (com um ponto depois de uma letra ou número no servidor, também
    // entre crases), com https:// (com ou sem ponto), dono, repositório e endereço no teto (100, 100 e 253 caracteres;
    // sem o https://, com o único ponto depois de uma letra no fim do teto), a palavra depois de "_" e depois de "ſ" ou
    // "K" (Kelvin), que o extrairCloses, só ASCII, leria como fechamento.
    const dono = 'd'.repeat(100), repositorio = 'r'.repeat(100);
    for (const [texto, esperado] of [
      ['fixes#1', 'fixes → #1'], ['fixes :#1', 'fixes → #1'], ['Fixes : #1', 'Fixes → #1'], [`fix: ${cp(0x200B)}#1`, 'fix → #1'],
      ['fixes &#35;1', 'fixes → &#35;1'], ['closes &#X23;2', 'closes → &#X23;2'], ['resolves &num;3', 'resolves → &num;3'],
      ['fixes &#035;1', 'fixes → &#035;1'], ['closes &#x023;2', 'closes → &#x023;2'],
      [`clo${cp(0x17F)}es #1`, `clo${cp(0x17F)}es → #1`], ['Fixes github.com/o/r/issues/1', 'Fixes → github.com/o/r/issues/1'],
      ['fixes https://gitlab.example.com/o/r/issues/1', 'fixes → https://gitlab.example.com/o/r/issues/1'],
      ['fixes acmecorp/backend#1', 'fixes → acmecorp/backend#1'],
      ['fixes bitbucket.org/o/r/issues/1', 'fixes → bitbucket.org/o/r/issues/1'], ['fixes 192.0.2.10/o/r/issues/1', 'fixes → 192.0.2.10/o/r/issues/1'],
      ['closes github-empresa.exemplo.com/o/r/pull/2', 'closes → github-empresa.exemplo.com/o/r/pull/2'],
      ['fixes https://localhost/o/r/issues/1', 'fixes → https://localhost/o/r/issues/1'],
      ['fixes `github.com/o/r/issues/1`', 'fixes → `github.com/o/r/issues/1`'],
      ['fixes .github.com/o/r/issues/1', 'fixes → .github.com/o/r/issues/1'],
      [`fixes ${dono}/${repositorio}#1`, `fixes → ${dono}/${repositorio}#1`],
      [`fixes https://${'x'.repeat(249)}.com/${dono}/${repositorio}/issues/1`,
        `fixes → https://${'x'.repeat(249)}.com/${dono}/${repositorio}/issues/1`],
      [`fixes ${'x'.repeat(251)}a./o/r/issues/1`, `fixes → ${'x'.repeat(251)}a./o/r/issues/1`],
      ['_fixes #1', '_fixes → #1'], ['closes\t#2', 'closes → #2'], [`closes${cp(0xA0)}#2`, 'closes → #2'],
      [`${cp(0x17F)}fixes #9`, `${cp(0x17F)}fixes → #9`], [`${cp(0x212A)}closes: #9`, `${cp(0x212A)}closes → #9`],
      [`x ${cp(0x17F)}resolved #9 y`, `x ${cp(0x17F)}resolved → #9 y`],
    ]) {
      assert.equal(neutralizarFechamentos(texto), esperado, texto);
      assert.equal(extrairCloses(neutralizarFechamentos(texto)), null, texto);
    }
    // O que não é referência, ou não vem depois de uma palavra de fechamento inteira, fica como está: caminhos e links
    // com palavras que só começam com fix, close ou resolve, a palavra seguida de "_" ou ".", a palavra grudada numa letra do
    // ASCII antes ("HOTFIX #3") e o caminho que não é endereço, sem um ponto logo depois de uma letra ou número no nome
    // do servidor: "./" e "../", também entre crases, aspas (retas, curvas ou « »), parênteses, <>, "_" ou "*" do
    // Markdown, no destino de um link e colados no ":", e o ponto logo depois de um traço (nome de servidor não acaba em
    // traço).
    for (const texto of ['fixes the flaky test', 'closes the modal on esc', 'fix: corrige o login', 'veja https://github.com/d/r',
      'prefixes #1', 'suffix #1', '1fixes #1', 'fixed in v2', 'resolve o problema #1 depois',
      'test/fixtures/repos/acme/issues/1.json', '__fixtures__/github/repos/issues/123.json', 'docs/fixes/README.md#1-instalacao',
      'Ver [a seção 1](docs/fixes/README.md#1-instalacao)', 'src/resolvers/user.ts#10', 'closeButton/index.tsx#1',
      'fixed-header/x#1', 'closest/a/b/issues/1', 'fix: src/api/repos/issues/1 retornava 500',
      'docs em fix.example.com/o/r/issues/1', 'fix_utils/helpers#2', 'HOTFIX #3', 'AUTOFIX #12', 'BUGFIX: #7',
      'fix: ./test/fixtures/issues/1.json não era lido', 'resolve ../shared/mocks/pull/2.json',
      'fixes .github/fixtures/repo/issues/3.json', 'a pasta fixes.d/rede#1 ficou de fora',
      'fix `./test/fixtures/issues/1.json`', 'Isso resolve "./fixtures/github/issues/1.json" no teste',
      "fixes './fixtures/github/pull/3.json'", 'Ver [o fix](./test/fixtures/issues/1.json)',
      'fix (../shared/mocks/pull/2.json)', 'fix: <./docs/adr/issues/12-notas.md>', 'fix:./test/fixtures/issues/1.json',
      'fixes `.github/fixtures/repo/issues/3.json`', 'fixes *../shared/mocks/pull/2.json*',
      'resolve _./test/fixtures/issues/1.json_', 'fix __./test/fixtures/issues/1.json__',
      'fix “./test/fixtures/issues/1.json”', 'fixes ‘../shared/mocks/pull/2.json’',
      'fixes «./docs/adr/issues/12-notas.md»', 'fixes a-.b/o/r/issues/1']) {
      assert.equal(neutralizarFechamentos(texto), texto);
    }
    // Muitos "fixes:" seguidos não fazem reler o texto todo a cada um.
    const inicio = performance.now();
    neutralizarFechamentos('fixes:'.repeat(40000));
    assert.ok(performance.now() - inicio < 2000);
  });
  it('temFechamento: tem quando o neutralizarFechamentos muda o texto (o mesmo critério, para a mensagem de commit)', () => {
    for (const texto of ['fixes #3', 'Closes: GH-3', 'resolves https://github.com/d/r/issues/9', 'feat: x\n\nCorpo que fixes #3.\n',
      'fixes &#35;1', '_fixes #1', `clo${cp(0x17F)}es #1`, 'closes owner/repo#4']) {
      assert.equal(temFechamento(texto), true, texto);
    }
    for (const texto of ['', 'prefixes #1', 'HOTFIX #3', 'fix: corrige o login', 'test/fixtures/repos/acme/issues/1.json',
      'fixes → #3', neutralizarFechamentos('isso fixes #3 e closes owner/repo#4')]) {
      assert.equal(temFechamento(texto), false, texto);
    }
    for (const vazio of [null, undefined]) assert.equal(temFechamento(vazio), false, String(vazio));
  });
  it('removerComentariosHtml tira os comentários e não deixa "<!--": o aninhado não remonta o marcador', () => {
    const { removerComentariosHtml, limparTextoLivre } = lib;
    assert.equal(removerComentariosHtml('a <!-- x --> b <!--\ny\n--> c'), 'a  b  c');
    // Tirar o de dentro remontaria "<!-- esteira:proposta:fim -->"; o "<!--" que sobra vira texto.
    assert.equal(removerComentariosHtml('a <!<!-- -->-- esteira:proposta:fim --> b'), 'a <! -- esteira:proposta:fim --> b');
    assert.equal(removerComentariosHtml('<!<!<!-- -->-- -->-- esteira:bot tipo=pausa -->'),
      '<!<! -- -->-- esteira:bot tipo=pausa -->');
    // O que não fecha esconderia o resto no Markdown.
    assert.equal(removerComentariosHtml('ok <!-- e o resto'), 'ok <! -- e o resto');
    assert.equal(removerComentariosHtml('a <!--> b'), 'a <! --> b');
    assert.equal(removerComentariosHtml(undefined), '');
    for (const texto of ['<!<!-- -->--', '<<!---->!----', '<!-<!-- -->-', `${'<!'.repeat(50)}${'-- -->'.repeat(50)}`]) {
      assert.ok(!removerComentariosHtml(texto).includes('<!--'), texto);
      assert.ok(!limparTextoLivre(texto).includes('<!--'), texto);
    }
  });
  it('removerComentariosHtml não fica quadrático com muitos "<!--" sem fecho', () => {
    const inicio = performance.now();
    const saida = lib.removerComentariosHtml('<!--'.repeat(65536));
    assert.ok(performance.now() - inicio < 2000);
    assert.equal(saida, '<! --'.repeat(65536));
    // Com um "-->" no fim, o primeiro "<!--" fecha nele: tudo é um comentário só.
    assert.equal(lib.removerComentariosHtml(`a ${'<!--'.repeat(1000)} -->b`), 'a b');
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
  it('separarProposta: o pedido é o que vem antes e o que vem depois do bloco (a esteira grava no topo)', () => {
    const bloco = '<!-- esteira:proposta:inicio -->\n## P\n<!-- esteira:proposta:fim -->';
    assert.deepEqual(separarProposta(`${bloco}\n\nQuero um modo escuro.\n`), { original: 'Quero um modo escuro.', proposta: '## P' });
    assert.equal(separarProposta(`Antes.\n\n${bloco}\n\nDepois.`).original, 'Antes.\n\nDepois.');
    // Do que vem depois saem só as linhas em branco do começo (também com \r\n): o recuo da 1ª linha fica.
    assert.equal(separarProposta(`${bloco}  \r\n \t\r\n    código\n`).original, '    código');
    assert.equal(separarProposta(`${bloco}resto`).original, 'resto');
    // Sem o fim, o bloco vai até o fim do corpo.
    assert.deepEqual(separarProposta('Antes.\n<!-- esteira:proposta:inicio -->\n## P\nDepois.'), { original: 'Antes.', proposta: '## P\nDepois.' });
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
      comentario(TITULAR, `${marcadorBot('proposta', { hash: h1 })}\nforjado`),
      comentario({ login: 'claude[bot]', type: 'Bot' }, `${marcadorBot('proposta', { hash: h1 })}\nforjado`),
    ];
    assert.equal(ultimoHashProposta(comentarios), h2);
    assert.equal(ultimoHashProposta([comentario(BOT_ACTIONS, marcadorBot('proposta'))]), null);
    assert.equal(ultimoHashProposta([]), null);
  });
});

describe('acharSegredos', () => {
  it('mora no segredos.mjs (sem import, vai junto com o gancho); o lib reexporta a mesma função e a mesma lista', () => {
    assert.equal(acharSegredos, segredos.acharSegredos);
    assert.equal(lib.acharSegredos, segredos.acharSegredos);
    assert.equal(lib.PADROES_SEGREDO, segredos.PADROES_SEGREDO);
  });

  // Montados em tempo de execução: o arquivo de teste não carrega nada com cara de token de verdade.
  const repetir = (c, n) => c.repeat(n);
  const cinco = repetir('-', 5);
  it('acha os formatos conhecidos e devolve só o nome', () => {
    const casos = [
      ['chave da Anthropic', `sk-${'ant'}-oat01-${repetir('x', 95)}`],
      ['token do GitHub', `gh${'s'}_${repetir('A', 36)}`],
      ['token fino do GitHub', `github${'_pat'}_${repetir('B', 40)}`],
      ['JWT', `ey${'J'}${repetir('h', 20)}.ey${'J'}${repetir('p', 20)}.sig`],
      ['token de bot do Telegram', `123456789:${repetir('C', 34)}-`],
      ['chave privada (PEM)', `${cinco}BEGIN RSA PRIVATE KEY${cinco}\\nMIIE`],
      ['chave privada (PEM)', `${cinco}BEGIN PRIVATE KEY${cinco}`],
      ['chave privada (PEM)', `${cinco}BEGIN OPENSSH PRIVATE KEY${cinco}`],
      ['chave privada (PEM)', `${cinco}BEGIN PGP PRIVATE KEY BLOCK${cinco}`],
      ['chave de acesso da AWS', `AK${'IA'}${repetir('Q7', 8)}`],
      ['chave da OpenRouter', `sk-${'or'}-v1-${repetir('0f', 32)}`],
      ['chave da OpenAI', `sk-${'proj'}-${repetir('Ab9_-', 8)}`],
      ['chave da OpenAI', `OPENAI_API_KEY=sk-${'proj'}-${repetir('Ab9_-', 8)}`],
      ['chave da Anthropic', `"sk-${'ant'}-api03-${repetir('y', 95)}"`],
      ['URL de webhook do Slack', `https://hooks.${'slack'}.com/services/T${repetir('0', 8)}/B${repetir('1', 8)}/${repetir('x', 24)}`],
      ['URL de webhook do Discord', `https://${'discord'}.com/api/webhooks/${repetir('1', 18)}/${repetir('t', 68)}`],
      ['URL de webhook do Discord', `https://${'discord'}app.com/api/v10/webhooks/${repetir('2', 18)}/${repetir('T', 68)}`],
    ];
    for (const [nome, valor] of casos) {
      const achados = acharSegredos(`texto antes ${valor} texto depois`);
      assert.deepEqual(achados, [nome], nome);
      assert.ok(!achados.join(' ').includes(valor));
    }
  });
  /** Um de cada formato, montado na hora. */
  const UM_DE_CADA = () => [
    ['chave da Anthropic', `sk-${'ant'}-api03-${repetir('aB3_', 24)}`],
    ['chave da OpenRouter', `sk-${'or'}-v1-${repetir('0f', 32)}`],
    ['chave da OpenAI', `sk-${'proj'}-${repetir('Ab9_-', 30)}`],
    ['token do GitHub', `gh${'s'}_${repetir('A', 36)}`],
    ['token fino do GitHub', `github${'_pat'}_${repetir('B', 40)}`],
    ['JWT', `ey${'J'}${repetir('h', 20)}.ey${'J'}${repetir('p', 20)}.sig`],
    ['token de bot do Telegram', `123456789:${repetir('C', 34)}-`],
    ['chave privada (PEM)', `${cinco}BEGIN PRIVATE KEY${cinco}`],
    ['chave de acesso da AWS', `AK${'IA'}${repetir('Q7', 8)}`],
    ['URL de webhook do Slack', `hooks.${'slack'}.com/services/T${repetir('0', 8)}/B${repetir('1', 8)}/${repetir('x', 24)}`],
    ['URL de webhook do Discord', `${'discord'}.com/api/webhooks/${repetir('1', 18)}/${repetir('t', 68)}`],
  ];
  it('no JSON cru (o SAIDA do Claude) e em URL codificada: começo de linha, tab, bloco de código, %3D e %20', () => {
    // No JSON cru, a quebra de linha é "\n": o "n" fica grudado na chave do começo da linha.
    for (const [nome, valor] of UM_DE_CADA()) {
      const contextos = [
        JSON.stringify({ resumo: `Linha 1.\n${valor}\nfim` }),
        JSON.stringify({ como: `passo\t${valor}` }),
        JSON.stringify({ riscos: ['```', valor, '```'].join('\n') }),
        JSON.stringify({ como: `x\r\n${valor}` }),
        `https://exemplo.invalid/?k=%3D${valor}`,
        `https://exemplo.invalid/a%20${valor}`,
        JSON.stringify({ como: `veja https://exemplo.invalid/?k=%3D${valor}` }),
      ];
      for (const texto of contextos) assert.deepEqual(acharSegredos(texto), [nome], `${nome} em ${texto.slice(0, 24)}`);
    }
  });
  it('grudada numa letra ou depois de "_", a chave continua sendo achada', () => {
    const casos = [
      ['chave da Anthropic', `A${UM_DE_CADA()[0][1]}`],
      ['chave da OpenRouter', `x${UM_DE_CADA()[1][1]}`],
      ['chave da OpenAI', `task${UM_DE_CADA()[2][1].slice(2)}`],
      ['token do GitHub', `TOKEN_${UM_DE_CADA()[3][1]}`],
      ['chave de acesso da AWS', `AWS_${UM_DE_CADA()[8][1]}`],
    ];
    for (const [nome, texto] of casos) assert.deepEqual(acharSegredos(texto), [nome], nome);
  });
  it('partida no 10º caractere (Anthropic) ou no 20º (OpenAI), com fronteira antes, a chave continua sendo achada', () => {
    // Uma quebra de linha ou um espaço no meio da chave: o pedaço do começo basta, se tem o mínimo depois do prefixo.
    for (const [nome, chave, prefixo, minimo] of [['chave da Anthropic', UM_DE_CADA()[0][1], 7, 10], ['chave da OpenAI', UM_DE_CADA()[2][1], 8, 20]]) {
      for (const separador of ['\n', ' ', '\t']) {
        const partida = (corte) => `${chave.slice(0, corte)}${separador}${chave.slice(corte)}`;
        assert.deepEqual(acharSegredos(`a chave é ${partida(prefixo + minimo)}`), [nome], `${nome} com ${JSON.stringify(separador)}`);
        assert.deepEqual(acharSegredos(JSON.stringify({ como: `a chave:\n${partida(prefixo + minimo)}` })), [nome], `${nome} no JSON`);
        // Com um a menos, o pedaço não tem cara de chave: é o custo de não barrar "sk-proj-nome" e afins.
        assert.deepEqual(acharSegredos(`a chave é ${partida(prefixo + minimo - 1)}`), [], `${nome} antes do mínimo`);
      }
    }
  });
  it('grudada, a chave sk- precisa de uma maiúscula entre os 200 primeiros caracteres depois do prefixo', () => {
    for (const [nome, prefixo] of [['chave da Anthropic', `sk-${'ant'}-`], ['chave da OpenAI', `sk-${'proj'}-`]]) {
      const comMaiusculaNo = (posicao) => `x${prefixo}${repetir('a', posicao - 1)}A${repetir('b', 40)}`;
      assert.deepEqual(acharSegredos(comMaiusculaNo(200)), [nome], `${nome}, maiúscula no 200º`);
      assert.deepEqual(acharSegredos(comMaiusculaNo(201)), [], `${nome}, maiúscula no 201º`);
    }
  });
  it('com os "_" escapados do Markdown ("\\_"), como o GitHub mostra, a chave continua sendo achada', () => {
    const comSublinhado = UM_DE_CADA().filter(([, chave]) => chave.includes('_'));
    assert.ok(comSublinhado.length >= 4);
    for (const [nome, chave] of comSublinhado) {
      const escapada = chave.replaceAll('_', '\\_');
      assert.deepEqual(acharSegredos(`a chave é ${escapada}.`), [nome], nome);
      assert.deepEqual(acharSegredos(JSON.stringify({ resumo: `a chave:\n${escapada}` })), [nome], `${nome} no JSON`);
    }
    // Também o "\-" e as outras pontuações que o Markdown escapa.
    assert.deepEqual(acharSegredos(`a chave é ${UM_DE_CADA()[0][1].replaceAll('-', '\\-')}.`), ['chave da Anthropic']);
  });
  it('um comentário HTML, um invisível ou um <wbr> no meio não separa a chave: o GitHub mostra os pedaços juntos', () => {
    for (const [nome, chave] of UM_DE_CADA()) {
      // "<wbr />" e "<wbr\n/>": o espaço e a quebra de linha antes da barra (a forma do JSX).
      for (const separador of ['<!-- -->', '<!--x-->', cp(0x200B), cp(0xAD), cp(0x2060), '<wbr>', '<WBR/>', '<wbr />', '<wbr\n/>']) {
        // Depois do 3º caractere: nenhum pedaço sozinho tem cara de chave.
        const partida = `${chave.slice(0, 3)}${separador}${chave.slice(3)}`;
        assert.deepEqual(acharSegredos(`veja ${partida} aqui`), [nome], `${nome} com ${JSON.stringify(separador)}`);
        assert.deepEqual(acharSegredos(JSON.stringify({ como: `veja:\n${partida}` })), [nome], `${nome} com ${JSON.stringify(separador)} no JSON`);
      }
      // Dois <wbr> na mesma chave: os dois saem.
      const duasVezes = `${chave.slice(0, 3)}<wbr>${chave.slice(3, 7)}<wbr>${chave.slice(7)}`;
      assert.deepEqual(acharSegredos(`veja ${duasVezes} aqui`), [nome], `${nome} com dois <wbr>`);
    }
  });
  it('um "<wbr" que é só texto não leva junto o que vem até um ">" adiante', () => {
    // O GitHub mostra "`<wbr`" e "<wbr para..." como texto. A chave partida depois dele continua sendo achada.
    for (const [nome, chave] of UM_DE_CADA()) {
      for (const separador of ['<!-- -->', cp(0x200B), '<wbr>', '<wbr />']) {
        const partida = `${chave.slice(0, 3)}${separador}${chave.slice(3)}`;
        for (const texto of [`O componente insere \`<wbr\` entre os segmentos. Chave: ${partida} . npm test => passa`,
          `Usei <wbr para quebrar URLs longas: ${partida} (a -> b)`]) {
          assert.deepEqual(acharSegredos(texto), [nome], `${nome} com ${JSON.stringify(separador)}: ${texto.slice(0, 20)}`);
          assert.deepEqual(acharSegredos(JSON.stringify({ como: texto })), [nome], `${nome} com ${JSON.stringify(separador)} no JSON`);
        }
      }
    }
  });
  it('JSON dentro de JSON e URL dentro de URL: a decodificação se repete', () => {
    for (const [nome, valor] of UM_DE_CADA()) {
      const contextos = [
        JSON.stringify({ como: JSON.stringify({ log: `linha\n${valor}` }) }),
        `https://exemplo.invalid/?volta=${encodeURIComponent(`https://exemplo.invalid/?k=%3D${valor}`)}`,
        JSON.stringify({ como: `printf "x\\n${valor}"` }),
      ];
      for (const texto of contextos) assert.deepEqual(acharSegredos(texto), [nome], `${nome} em ${texto.slice(0, 30)}`);
    }
    // Três níveis (o "\n" só vira quebra de linha na 3ª passada), com um token que precisa da fronteira antes.
    const log = JSON.stringify({ como: JSON.stringify({ log: JSON.stringify({ linha: `x\n${UM_DE_CADA()[8][1]}` }) }) });
    assert.deepEqual(acharSegredos(log), ['chave de acesso da AWS']);
  });
  it('o token do Telegram grudado no "bot" da URL da API ou num "_" é achado', () => {
    const token = UM_DE_CADA()[6][1];
    assert.deepEqual(acharSegredos(`curl https://api.telegram.org/bot${token}/getMe`), ['token de bot do Telegram']);
    assert.deepEqual(acharSegredos(JSON.stringify({ como: `curl https://api.telegram.org/bot${token}/sendMessage` })),
      ['token de bot do Telegram']);
    assert.deepEqual(acharSegredos(`token_${token}`), ['token de bot do Telegram']);
    // A maiúscula pode estar em qualquer um dos 35 caracteres, até no último.
    assert.deepEqual(acharSegredos(`token_123456789:${repetir('c', 34)}A`), ['token de bot do Telegram']);
    // Grudado em outra letra, não (um número a mais na frente forma outro id, de 10 dígitos, que também vale), nem
    // numa palavra que só termina em "bot", nem depois de "-bot".
    assert.deepEqual(acharSegredos(`x${token}`), []);
    assert.deepEqual(acharSegredos(`o robot${token}, o chatbot${token} e o x-bot${token}`), []);
  });
  it('o token da App no formato de 2026 (ghs_<id da App>_<JWT>) é achado pelo prefixo, com ou sem o JWT de cabeçalho comum', () => {
    const jwt = `ey${'J'}${repetir('h', 30)}.ey${'J'}${repetir('p', 300)}.${repetir('s-_', 28)}`;
    const outro = `${repetir('Hq-_', 9)}.${repetir('Pz_-', 75)}.${repetir('s-_', 28)}`;
    assert.deepEqual(acharSegredos(`texto antes gh${'s'}_1234567_${jwt} texto depois`), ['token do GitHub', 'JWT']);
    assert.deepEqual(acharSegredos(`texto antes gh${'s'}_1234567_${outro} texto depois`), ['token do GitHub']);
    assert.deepEqual(acharSegredos(`GH_TOKEN=gh${'s'}_42_${outro}`), ['token do GitHub']);
    assert.deepEqual(acharSegredos(`gh${'s'}_1_${repetir('a', 20)}`), ['token do GitHub'], 'na borda: 20 depois do número');
    assert.deepEqual(acharSegredos(JSON.stringify({ como: `passo\ngh${'s'}_42_${outro}` })), ['token do GitHub']);
  });
  it('formato de 2026: sem o número da App, com o trecho curto ou com letra grudada antes, não conta', () => {
    for (const texto of [`gh${'s'}_1_${repetir('a', 19)}`, `gh${'s'}_x_${repetir('a', 30)}`, `gh${'s'}__${repetir('a', 30)}`,
      `agh${'s'}_1_${repetir('a', 30)}`, `gh${'s'}_1_${repetir('a', 5)}.${repetir('b', 30)}`]) {
      assert.deepEqual(acharSegredos(texto), [], texto);
    }
  });
  it('não fica quadrático: 256 KB hostis levam menos de 2 s', () => {
    for (const peca of ['_eyJ', '-eyJ', 'eyJ.', 'sk-ant-', 'sk-proj-a', '<!--', '%25', '\\u00', 'fixes:', '<wbr', '<WBR x',
      `gh${'s'}_1_a.`, `gh${'s'}_${'1'.repeat(25)}_`, `gh${'s'}_1_${'a'.repeat(19)}.`]) {
      const texto = `${peca.repeat(Math.ceil((256 * 1024) / peca.length))}.eyJ`;
      const inicio = performance.now();
      acharSegredos(texto);
      const ms = performance.now() - inicio;
      assert.ok(ms < 2000, `${JSON.stringify(peca)}: ${Math.round(ms)} ms`);
    }
  });
  it('não fica quadrático no formato de 2026: "ghs_1_" repetido, sem ponto no fim, leva menos de 2 s', () => {
    // Sem ponto depois, a regra do token da App para no primeiro achado; com um "." exigido depois do trecho, cada
    // "ghs_1_" releria o resto do texto.
    const texto = `${`gh${'s'}_1_`.repeat(Math.ceil((256 * 1024) / 6))}!`;
    const inicio = performance.now();
    assert.deepEqual(acharSegredos(texto), ['token do GitHub']);
    const ms = performance.now() - inicio;
    assert.ok(ms < 2000, `${Math.round(ms)} ms`);
  });
  it('texto comum passa, também como JSON', () => {
    assert.deepEqual(acharSegredos('Adiciona filtro de concluídas em src/tarefas.js (#12). Testes: 42 ok.'), []);
    assert.deepEqual(acharSegredos(undefined), []);
    const saida = { resumo: 'Filtro\nde concluídas.', como: 'Em src/tarefas.js:\n```js\nconst x = "a\\nb";\n```', url: 'https://exemplo.invalid/?q=a%20b%3D1' };
    assert.deepEqual(acharSegredos(JSON.stringify(saida)), []);
  });
  it('o que só parece um formato novo passa: chave pública, prefixo curto e a URL sem o token', () => {
    const textos = [
      `A App assina com a chave privada; o certificado começa com ${cinco}BEGIN CERTIFICATE${cinco}.`,
      `${cinco}BEGIN PUBLIC KEY${cinco} e BEGIN RSA PRIVATE KEY sem os traços`,
      `AKIA${repetir('Q', 15)} e AKIA${repetir('q', 16)}`,
      `sk-or-v1-${repetir('0f', 31)}, sk-or-v1-${repetir('AB', 32)}, sk-proj-${repetir('a', 19)} e o sk-proj-nome`,
      'O webhook do Slack fica em hooks.slack.com/services/... (https://hooks.slack.com/services/ e api.slack.com/apps).',
      'No Discord: discord.com/api/webhooks/{id}/{token}, discord.com/channels/123/456 e https://discord.com/api/webhooks/.',
      // Palavra que termina em "sk" grudada no prefixo, com menos de 40 caracteres depois: o PO pode citar uma pasta assim.
      `task-proj-${repetir('relatorio-mensal-', 2)}, flask-proj-${repetir('t', 25)} e kiosk-ant-${repetir('z', 12)}`,
      'kiosk-ant-design-components-library-v2 e risk-or-v1-plano',
      JSON.stringify({ como: 'pasta\ntask-proj-relatorio-mensal-exportacao' }),
      // Nome longo em minúsculas grudado no prefixo também não é chave: a de verdade tem maiúsculas.
      'src/task-proj-relatorio-mensal-de-vendas-por-regiao-e-produto.ts',
      'components/kiosk-ant-design-tabela-de-pedidos-com-filtro-por-status-e-data.tsx',
      JSON.stringify({ como: 'kubectl logs task-proj-relatorio-mensal-worker-deployment-7d9f8b6c5d-xk2lp' }),
      `${cinco}BEGIN PGP PUBLIC KEY BLOCK${cinco}`,
      // Data e nome de tarefa com a forma do token do Telegram, grudados num "_" ou num "bot", mas sem maiúscula.
      'run_1765843200:processar_pedidos_do_dia_anterior_x',
      JSON.stringify({ como: 'log do robot123456789:processar_pedidos_do_dia_anterior_x' }),
      // JWT grudado numa letra antes.
      `x${UM_DE_CADA()[5][1]}`,
    ];
    for (const texto of textos) assert.deepEqual(acharSegredos(texto), [], texto);
  });
});

describe('regrasFaltandoNaBase', () => {
  // A forma da resposta real de GET /rules/branches/<base> de um repositório de teste em 12/12/2026 (ruleset final),
  // com os checks de ci.checks do config de exemplo no lugar dos daquele repositório.
  const CHECKS = CONFIG.ci.checks;
  const comChecks = (nomes) => ({ type: 'required_status_checks', parameters: { strict_required_status_checks_policy: false,
    required_status_checks: nomes.map((context) => ({ context, integration_id: 15368 })) } });
  const COMPLETO = [
    { type: 'deletion' },
    { type: 'non_fast_forward' },
    { type: 'pull_request', parameters: { required_approving_review_count: 1, require_code_owner_review: true,
      dismiss_stale_reviews_on_push: true, require_last_push_approval: false } },
    comChecks(CHECKS),
  ];
  const trocar = (tipo, parametros) => COMPLETO.map((r) => (r.type === tipo ? { ...r, parameters: { ...r.parameters, ...parametros } } : r));
  const soComChecks = (nomes) => COMPLETO.map((r) => (r.type === 'required_status_checks' ? comChecks(nomes) : r));
  const FALTA_DOS_CHECKS = ['check obrigatório unidade', 'check obrigatório lint', 'check obrigatório esteira-pin'];

  it('o ruleset final, com os checks de ci.checks, passa', () => {
    assert.deepEqual(CHECKS, ['unidade', 'lint', 'esteira-pin']);
    assert.deepEqual(regrasFaltandoNaBase(COMPLETO, CHECKS), []);
  });
  it('sem PR obrigatório ou sem bloqueio de force push, não passa', () => {
    assert.deepEqual(regrasFaltandoNaBase(COMPLETO.filter((r) => r.type !== 'non_fast_forward'), CHECKS), ['non_fast_forward']);
    assert.deepEqual(regrasFaltandoNaBase(COMPLETO.filter((r) => r.type !== 'pull_request'), CHECKS), ['pull_request']);
  });
  it('0 aprovações, sem Code Owners ou sem descartar aprovação velha, não passa', () => {
    assert.deepEqual(regrasFaltandoNaBase(trocar('pull_request', { required_approving_review_count: 0 }), CHECKS), ['pelo menos 1 aprovação no PR']);
    assert.deepEqual(regrasFaltandoNaBase(trocar('pull_request', { require_code_owner_review: false }), CHECKS), ['revisão de Code Owners']);
    assert.deepEqual(regrasFaltandoNaBase(trocar('pull_request', { dismiss_stale_reviews_on_push: false }), CHECKS), ['descartar aprovação velha a cada push']);
  });
  it('os checks vêm do parâmetro: cada nome de ci.checks que o ruleset não exige é uma falta, na ordem do config', () => {
    assert.deepEqual(regrasFaltandoNaBase(COMPLETO.filter((r) => r.type !== 'required_status_checks'), CHECKS), FALTA_DOS_CHECKS);
    // Os checks de outro repositório (outros nomes) não servem para este config.
    assert.deepEqual(regrasFaltandoNaBase(soComChecks(['testes', 'actionlint']), CHECKS), FALTA_DOS_CHECKS);
    assert.deepEqual(regrasFaltandoNaBase(soComChecks(['unidade', 'lint']), CHECKS), ['check obrigatório esteira-pin']);
    // Um check a mais no config também é exigido; um a mais no ruleset não atrapalha.
    assert.deepEqual(regrasFaltandoNaBase(COMPLETO, [...CHECKS, 'e2e']), ['check obrigatório e2e']);
    assert.deepEqual(regrasFaltandoNaBase(soComChecks([...CHECKS, 'outro']), CHECKS), []);
    assert.deepEqual(regrasFaltandoNaBase(COMPLETO, ['e2e', 'e2e']), ['check obrigatório e2e']);
  });
  it('sem a lista ci.checks (com pelo menos um nome), lança: nenhum check fica fixo no código', () => {
    for (const checks of [undefined, null, [], 'unidade', {}, [''], [null], [1], ['unidade', '']]) {
      assert.throws(() => regrasFaltandoNaBase(COMPLETO, checks),
        /^Error: regrasFaltandoNaBase: checks precisa ser a lista ci\.checks do config \(pelo menos um nome\)$/,
        String(checks));
    }
  });
  it('resposta vazia ou estranha falha fechado', () => {
    assert.deepEqual(regrasFaltandoNaBase(null, CHECKS), ['pull_request', 'non_fast_forward', ...FALTA_DOS_CHECKS]);
    assert.ok(regrasFaltandoNaBase([null, 'x', { type: 'pull_request' }], CHECKS).includes('pelo menos 1 aprovação no PR'));
  });
  it('as regras exigidas são as de sempre, e a versão com os checks fixos saiu do lib', () => {
    assert.deepEqual([...REGRAS_EXIGIDAS_BASE], ['pull_request', 'non_fast_forward']);
    assert.ok(Object.isFrozen(REGRAS_EXIGIDAS_BASE));
    for (const nome of ['CHECKS_EXIGIDOS_MAIN', 'REGRAS_EXIGIDAS_MAIN', 'regrasFaltandoNaMain']) {
      assert.equal(Object.hasOwn(lib, nome), false, `lib.mjs ainda exporta ${nome}`);
    }
  });
});

// Montados em tempo de execução: o arquivo de teste não carrega letra que se confunde com ASCII nem invisível.
const cp = (...pontos) => String.fromCodePoint(...pontos);

/** Os 11 pontos que o APFS do macOS dobra em ASCII, cada um com o par ASCII em que ele vira. */
const DOBRAM_EM_ASCII = Object.freeze([
  [0x017F, 's'], [0x00DF, 'ss'], [0x1E9E, 'ss'], [0x212A, 'k'], [0xFB00, 'ff'], [0xFB01, 'fi'], [0xFB02, 'fl'],
  [0xFB03, 'ffi'], [0xFB04, 'ffl'], [0xFB05, 'st'], [0xFB06, 'st'],
].map(([ponto, ascii]) => [cp(ponto), ascii]));

/** Ignoráveis (\p{Default_Ignorable_Code_Point}): formatação, seletores de variante e letras ou marcas invisíveis. */
const IGNORAVEIS = Object.freeze([0x00AD, 0x034F, 0x115F, 0x180B, 0x200B, 0x200C, 0x200D, 0x2060, 0x3164, 0xFE0F, 0xFEFF,
  0xFFA0, 0xE0100].map((ponto) => cp(ponto)));

/** O texto ASCII em letras de largura total (U+FF01 a U+FF5E). */
const larguraTotal = (texto) => Array.from(texto, (c) => cp(c.codePointAt(0) + 0xFEE0)).join('');

/** Cada troca de uma ocorrência do par ASCII (sem diferenciar maiúsculas) pelo ponto que o disco dobra nele. */
function trocasPelaDobra(caminho) {
  const minusculo = caminho.toLowerCase();
  return DOBRAM_EM_ASCII.flatMap(([ponto, ascii]) => {
    const trocas = [];
    for (let i = minusculo.indexOf(ascii); i !== -1; i = minusculo.indexOf(ascii, i + 1)) {
      trocas.push({ ponto, caminho: `${caminho.slice(0, i)}${ponto}${caminho.slice(i + ascii.length)}` });
    }
    return trocas;
  });
}

describe('dobrar', () => {
  it('os 11 pontos que o disco do macOS dobra viram o par ASCII', () => {
    for (const [ponto, ascii] of DOBRAM_EM_ASCII) {
      assert.equal(dobrar(ponto), ascii, `U+${ponto.codePointAt(0).toString(16)}`);
      assert.equal(dobrar(`A${ponto}B`), `a${ascii}b`, `U+${ponto.codePointAt(0).toString(16)}`);
    }
  });
  it('tira os ignoráveis, leva a largura total ao ASCII e deixa tudo em minúsculas', () => {
    for (const c of IGNORAVEIS) assert.equal(dobrar(`CLAUDE${c}.md`), 'claude.md', `U+${c.codePointAt(0).toString(16)}`);
    assert.equal(dobrar(`${larguraTotal('CLAUDE')}.md`), 'claude.md');
    assert.equal(dobrar(`${cp(0xFF0E, 0xFF0E)}${cp(0xFF0F)}x`), '../x');
    assert.equal(dobrar('src/Ação.js'), 'src/ação.js');
    assert.equal(dobrar(`lib/Stra${cp(0xDF)}e.js`), 'lib/strasse.js');
    assert.equal(dobrar('docs/日本語.md'), 'docs/日本語.md');
  });
  it('no ASCII, é só o toLowerCase', () => {
    const ascii = Array.from({ length: 0x7F }, (_, i) => cp(i)).join('');
    assert.equal(dobrar(ascii), ascii.toLowerCase());
  });
});

describe('casaGlob', () => {
  it('"*" não cruza "/" e casa ponto no começo', () => {
    assert.equal(casaGlob('*', 'a.js'), true);
    assert.equal(casaGlob('*', '.github'), true);
    assert.equal(casaGlob('*', 'lib/a.js'), false);
    assert.equal(casaGlob('*.json', '.mcp.json'), true);
    assert.equal(casaGlob('.git*', '.gitignore'), true);
    assert.equal(casaGlob('lib/*.js', 'lib/a.js'), true);
    assert.equal(casaGlob('lib/*.js', 'lib/a/b.js'), false);
    assert.equal(casaGlob('a*b*c', 'aXbYc'), true);
    assert.equal(casaGlob('a*b*c', 'aXbY'), false);
  });
  it('"**" como pasta inteira: no começo e no meio, zero ou mais pastas; no fim, tudo o que está dentro', () => {
    assert.equal(casaGlob('**/x.md', 'x.md'), true);
    assert.equal(casaGlob('**/x.md', 'a/b/x.md'), true);
    assert.equal(casaGlob('**/*.lock', 'x/y/a.lock'), true);
    assert.equal(casaGlob('a/**/b', 'a/b'), true);
    assert.equal(casaGlob('a/**/b', 'a/x/y/b'), true);
    assert.equal(casaGlob('a/**/b', 'a/x/c'), false);
    assert.equal(casaGlob('a/**/**/b', 'a/b'), true);
    assert.equal(casaGlob('lib/**', 'lib/a.js'), true);
    assert.equal(casaGlob('lib/**', 'lib/a/b.js'), true);
    assert.equal(casaGlob('lib/**', 'lib'), false);
    assert.equal(casaGlob('lib/**', 'libx/a.js'), false);
    assert.equal(casaGlob('test/app/**', 'test/isolamento.test.mjs'), false);
    assert.equal(casaGlob('**', 'a/b/c'), true);
  });
  it('terminado em "/": o mesmo que "/**" (a pasta em si fica com o ehProtegido)', () => {
    assert.equal(casaGlob('docs/', 'docs/a.md'), true);
    assert.equal(casaGlob('docs/', 'docs/a/b.md'), true);
    assert.equal(casaGlob('docs/', 'docs'), false);
    assert.equal(casaGlob('docs/', 'docsx/a.md'), false);
  });
  it('ancorado na raiz; fora o "*", tudo é literal', () => {
    assert.equal(casaGlob('package.json', 'package.json'), true);
    assert.equal(casaGlob('package.json', 'lib/package.json'), false);
    assert.equal(casaGlob('a.b', 'axb'), false);
    assert.equal(casaGlob('a?', 'ab'), false);
    assert.equal(casaGlob('a?', 'a?'), true);
    assert.equal(casaGlob('[ab]', 'a'), false);
    assert.equal(casaGlob('[ab]', '[ab]'), true);
  });
  it('maiúsculas só contam com ignorarCaixa', () => {
    assert.equal(casaGlob('CLAUDE.md', 'claude.md'), false);
    assert.equal(casaGlob('CLAUDE.md', 'claude.md', { ignorarCaixa: true }), true);
    assert.equal(casaGlob('lib/**', 'LIB/a.js', { ignorarCaixa: true }), true);
  });
  it('ignorarCaixa compara pela dobra, no padrão e no caminho', () => {
    const sLongo = cp(0x17F);
    assert.equal(casaGlob('AGENTS.md', `AGENT${sLongo}.md`), false);
    assert.equal(casaGlob('AGENTS.md', `AGENT${sLongo}.md`, { ignorarCaixa: true }), true);
    assert.equal(casaGlob(`AGENT${sLongo}.md`, 'agents.md', { ignorarCaixa: true }), true);
    assert.equal(casaGlob('docs/', `doc${sLongo}/a.md`, { ignorarCaixa: true }), true);
    assert.equal(casaGlob('lib/*.js', `lib${cp(0xFF0F)}a.js`, { ignorarCaixa: true }), true);
  });
  it('ignorarCaixa casa também parte a parte: o "/" que a dobra cria não vira pasta', () => {
    // No disco, U+FF0F e os U+2100, U+2101, U+2105 e U+2106 são um caractere só do nome; a dobra deles tem "/".
    for (const ponto of [0xFF0F, 0x2100, 0x2101, 0x2105, 0x2106]) {
      const c = cp(ponto);
      const rotulo = `U+${ponto.toString(16)}`;
      assert.equal(casaGlob('migrations/*.sql', `migrations/0042_x${c}y.sql`, { ignorarCaixa: true }), true, rotulo);
      assert.equal(casaGlob('*.pem', `chave${c}.pem`, { ignorarCaixa: true }), true, rotulo);
      assert.equal(casaGlob('*/deploy.sh', `x${c}/deploy.sh`, { ignorarCaixa: true }), true, rotulo);
      assert.equal(casaGlob('migrations/*.sql', `migration${cp(0x17F)}/0042_x${c}y.sql`, { ignorarCaixa: true }), true,
        `${rotulo} com o s longo na pasta`);
    }
    // Pela dobra inteira, a barra de largura total continua valendo como pasta (protege a mais).
    assert.equal(casaGlob('lib/*.js', `lib${cp(0xFF0F)}a.js`, { ignorarCaixa: true }), true);
    assert.equal(casaGlob('*.pem', 'chave.pem.txt', { ignorarCaixa: true }), false);
  });
  it('ignorarCaixa casa também só em minúsculas: a NFKC junta letra e acento', () => {
    // Na NFKC, "v" + U+0303 vira "ṽ" e "y" + U+0301 vira "ý": só pela dobra, estes nomes escapariam.
    const til = cp(0x303);
    const agudo = cp(0x301);
    assert.equal(dobrar(`.env${til}.local`).startsWith('.env'), false);
    assert.equal(casaGlob('.env*', `.env${til}.local`, { ignorarCaixa: true }), true);
    assert.equal(casaGlob('.ENV*', `.Env${til}.local`, { ignorarCaixa: true }), true);
    assert.equal(casaGlob('scripts/deploy*', `scripts/deploy${agudo}-prod.sh`, { ignorarCaixa: true }), true);
    assert.equal(casaGlob('scripts/deploy*', `scripts/deploy${agudo}-prod.sh`), true);
    assert.equal(casaGlob('.env*', `.en${til}v.local`, { ignorarCaixa: true }), false);
    assert.equal(ehProtegido(`.env${til}.local`, ['.env*']), true);
    assert.equal(ehProtegido(`config/segredo${agudo}s/a.json`, ['config/segredo*/**']), true);
  });
  it('padrão vazio ou entrada que não é texto não casa', () => {
    assert.equal(casaGlob('', ''), false);
    assert.equal(casaGlob(undefined, 'a'), false);
    assert.equal(casaGlob('*', null), false);
  });
  it('muitos "**" seguidos não explodem', () => {
    const padrao = `${Array.from({ length: 20 }, () => '**').join('/')}/z`;
    const caminho = Array.from({ length: 200 }, () => 'a').join('/');
    assert.equal(casaGlob(padrao, caminho), false);
    assert.equal(casaGlob(padrao, `${caminho}/z`), true);
  });
});

describe('ehProtegido', () => {
  const rotulo = (caminho) => String(JSON.stringify(caminho));
  const sim = (caminhos, extras = []) => {
    for (const caminho of caminhos) assert.equal(ehProtegido(caminho, extras), true, rotulo(caminho));
  };
  const nao = (caminhos, extras = []) => {
    for (const caminho of caminhos) assert.equal(ehProtegido(caminho, extras), false, rotulo(caminho));
  };

  it('as listas fixas', () => {
    assert.deepEqual([...PROTEGIDOS_RAIZ], [
      '.github/', '.esteira/', '.husky/', '.gitignore', '.gitattributes', '.gitmodules', '.mcp.json', '.claude.json',
      '.ripgreprc', 'CODEOWNERS', 'docs/CODEOWNERS',
    ]);
    assert.deepEqual([...PROTEGIDOS_EM_QUALQUER_PASTA], ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', '.claude/']);
    assert.ok(Object.isFrozen(PROTEGIDOS_RAIZ) && Object.isFrozen(PROTEGIDOS_EM_QUALQUER_PASTA));
  });
  it('fixos da raiz, sem diferenciar maiúsculas', () => {
    sim(['.github/x', '.GitHub/x', '.github/workflows/ci.yml', '.esteira/config.json', '.husky/pre-commit',
      '.gitignore', '.gitattributes', '.gitmodules', '.mcp.json', '.claude.json', '.ripgreprc', 'CODEOWNERS',
      'docs/CODEOWNERS', 'Codeowners', 'Docs/codeowners', '.MCP.json']);
  });
  it('a pasta protegida vale também como arquivo ou link com o nome dela', () => {
    sim(['.github', '.GITHUB', '.esteira', '.husky', '.claude', 'src/.claude']);
  });
  it('em qualquer pasta', () => {
    sim(['CLAUDE.md', 'Claude.md', 'src/CLAUDE.md', 'docs/CLAUDE.md', 'a/b/claude.local.md', 'x/AGENTS.md',
      '.claude/settings.json', 'src/.claude/skills/x/SKILL.md', 'a/b/.Claude/agents/x.md']);
  });
  it('não protegidos', () => {
    nao(['src/x.js', 'docs/README.md', 'src/package.json', 'package.json', '.githubx/y', 'xCLAUDE.md', 'CLAUDE.md.bak',
      '.claudex/y', 'src/CODEOWNERS', 'docs/x/CODEOWNERS', 'src/.husky/x', 'src/.gitignore', 'app/[...slug]/page.tsx',
      'a..b/c']);
  });
  it('extras do config: ancorados na raiz, com "*" e "**", e a pasta terminada em "/"', () => {
    sim(['package.json', 'Package.JSON'], ['package.json']);
    nao(['src/package.json'], ['package.json']);
    sim(['package.json', 'src/package.json', 'a/b/package.json'], ['**/package.json']);
    sim(['docs/a.md', 'docs/x/y.md', 'docs'], ['docs/']);
    nao(['docsx/a.md', 'src/docs/a.md'], ['docs/']);
    sim(['a.lock'], ['*.lock']);
    nao(['x/a.lock'], ['*.lock']);
    sim(['test/isolamento.test.mjs'], ['package.json', 'test/isolamento.test.mjs']);
  });
  it('fecha na dúvida: vazio, absoluto, entre aspas, com NUL ou com parte vazia, "." ou ".."', () => {
    sim(['', '/abs', '/etc/passwd', 'a/../b', '../x', 'a/..', 'a//b', 'a/./b', '.', 'a/', '"x"', '"src/\\303\\251.js"',
      'a\0b', '././x', './']);
    sim([null, undefined, 42, ['x']]);
  });
  it('"./" na frente é tirado antes de conferir', () => {
    nao(['./src/x.js']);
    sim(['./.github/x.yml', './CLAUDE.md']);
  });
  it('a dobra do disco: nenhum dos 11 pontos no lugar do par ASCII tira o caminho da lista', () => {
    // Um caminho de cada protegido fixo (neles há s, st e k, mas não ss nem f) e extras com ss, ff, fi, fl, ffi e ffl.
    const extras = ['package.json', 'office/access.yml', 'shuffle.lock'];
    const amostras = ['CLAUDE.md', 'docs/CLAUDE.local.md', 'AGENTS.md', 'src/AGENTS.md', '.husky/pre-commit', '.mcp.json',
      '.gitmodules', '.gitattributes', 'CODEOWNERS', 'docs/CODEOWNERS', '.esteira/config.json', '.claude.json',
      '.claude/settings.json', ...extras];
    const usados = new Set();
    for (const amostra of amostras) {
      for (const { ponto, caminho } of trocasPelaDobra(amostra)) {
        usados.add(ponto);
        assert.equal(ehProtegido(caminho, extras), true, rotulo(caminho));
      }
    }
    assert.equal(usados.size, DOBRAM_EM_ASCII.length, 'algum dos 11 pontos ficou sem caso');
    const sLongo = cp(0x17F);
    sim([`AGENT${sLongo}.md`, `.hu${sLongo}ky/pre-commit`, `.mcp.j${sLongo}on`, `CODEOWNER${sLongo}`, `docs/CODEOWNER${sLongo}`,
      `.gitmodule${sLongo}`, `.gitattribute${sLongo}`, `.e${cp(0xFB06)}eira/config.json`, `.hus${cp(0x212A)}y/x`]);
    sim([`package.j${sLongo}on`], ['package.json']);
    nao([`package.j${sLongo}on`]);
  });
  it('ignoráveis no meio, no começo ou no fim do nome não tiram o caminho da lista', () => {
    for (const c of IGNORAVEIS) {
      sim([`CLAUDE${c}.md`, `${c}AGENTS.md`, `AGENTS.md${c}`, `.git${c}hub/x.yml`, `src/.cla${c}ude/x`, `CODE${c}OWNERS`]);
      sim([`package${c}.json`], ['package.json']);
    }
  });
  it('fecha na dúvida também depois da dobra: os pontos e a barra de largura total viram "." e "/"', () => {
    const ponto = cp(0xFF0E);
    const barra = cp(0xFF0F);
    sim([`${ponto}${ponto}/x`, `a/${ponto}${ponto}/b`, `${ponto}/x`, `${barra}etc/passwd`, `a${barra}${barra}b`, `x${barra}`,
      `.github${barra}x.yml`, `src${barra}CLAUDE.md`, cp(0x200B), `a/${cp(0x200B)}/b`]);
  });
  it('protege a mais, nunca a menos: largura total vira ASCII, e os nomes comuns continuam livres', () => {
    sim([`${larguraTotal('CLAUDE')}.md`, `${larguraTotal('.github')}/x`]);
    nao(['src/ação.js', 'app/[...slug]/page.tsx', 'docs/日本語.md', `lib/Stra${cp(0xDF)}e.js`, `src/emoji-${cp(0x2764)}.png`,
      `src/emoji-${cp(0x2764, 0xFE0F)}.png`]);
  });
  it('extras é obrigatório: a lista caminhos.protegidos do config, mesmo vazia', () => {
    assert.throws(() => ehProtegido('src/x.js'), /extras precisa ser a lista/);
    assert.throws(() => ehProtegido('src/x.js', 'package.json'), /extras precisa ser a lista/);
    assert.throws(() => ehProtegido('src/x.js', [null]), /extras precisa ser a lista/);
  });
});

describe('arquivosProibidos', () => {
  it('filtra pela regra do ehProtegido, na ordem e com cada nome como veio', () => {
    const nomes = ['lib/a.js', './.github/x.yml', 'package.json', 'src/package.json', 'docs/CLAUDE.md', 'Codeowners',
      'README.md'];
    assert.deepEqual(arquivosProibidos(nomes, []), ['./.github/x.yml', 'docs/CLAUDE.md', 'Codeowners']);
    assert.deepEqual(arquivosProibidos(nomes, ['package.json']),
      ['./.github/x.yml', 'package.json', 'docs/CLAUDE.md', 'Codeowners']);
  });
  it('sem lista não há o que conferir; nome estranho ou que não é texto conta como protegido', () => {
    assert.deepEqual(arquivosProibidos(undefined, []), []);
    assert.deepEqual(arquivosProibidos(null, []), []);
    assert.deepEqual(arquivosProibidos([], []), []);
    assert.deepEqual(arquivosProibidos(['"lib/\\303\\251.js"', null, '', 'lib/ok.js', 'a//b', 42], []),
      ['"lib/\\303\\251.js"', null, '', 'a//b', 42]);
  });
  it('extras é obrigatório, mesmo com a lista vazia: lança antes de olhar os arquivos', () => {
    for (const extras of [undefined, null, 'package.json', [1], {}, [null]]) {
      assert.throws(() => arquivosProibidos([], extras),
        /^Error: arquivosProibidos: extras precisa ser a lista caminhos\.protegidos do config \(vazia, se não houver\)$/,
        String(extras));
    }
  });
  it('arquivos que não vêm em lista lançam (um texto nunca é conferido letra por letra)', () => {
    assert.throws(() => arquivosProibidos('.github/x.yml', []), /^Error: arquivosProibidos: arquivos precisa ser uma lista de caminhos$/);
    assert.throws(() => arquivosProibidos({ 0: '.github/x.yml', length: 1 }, []), /arquivos precisa ser uma lista/);
  });
});

describe('nomeSeguro', () => {
  // Montados em tempo de execução: o arquivo de teste não carrega caractere invisível nem de direção do texto.
  const RLO = String.fromCodePoint(0x202e);
  const ZWSP = String.fromCodePoint(0x200b);

  it('só com letras ASCII, números, ".", "_", "/" e "-": sai como está, sem corte', () => {
    assert.equal(nomeSeguro('lib/a-b_c.js'), 'lib/a-b_c.js');
    assert.equal(nomeSeguro('.github/workflows/ci.yml'), '.github/workflows/ci.yml');
    const longo = `lib/${'a'.repeat(200)}.js`;
    assert.equal(nomeSeguro(longo), longo);
    assert.equal(nomeSeguro(12), '12');
  });
  it('o resto sai em JSON: acento e espaço legíveis, quebra como \\n, e o resto como \\uXXXX', () => {
    assert.equal(nomeSeguro('.claude/é/x'), '".claude/é/x"');
    assert.equal(nomeSeguro('meu arquivo.txt'), '"meu arquivo.txt"');
    assert.equal(nomeSeguro('a\nb\r\tc'), '"a\\nb\\r\\tc"');
    assert.equal(nomeSeguro('a"b\\c'), '"a\\u0022b\\u005cc"');
    assert.equal(nomeSeguro('`@pessoa-a` #1 <b>'), '"\\u0060\\u0040pessoa-a\\u0060 \\u00231 \\u003cb\\u003e"');
    assert.equal(nomeSeguro(`x${RLO}y`), '"x\\u202ey"');
    assert.equal(nomeSeguro(''), '""');
    assert.equal(nomeSeguro(undefined), '""');
  });
  it('JSON.parse devolve o nome, e nada vira markdown, menção, link ou marcador', () => {
    for (const nome of ['.claude/é/x', 'a"b\\c', 'a\nb\r\tc\u0000', '<!-- esteira:origem=chat -->',
      '[x](https:/exemplo.invalid)', `x${RLO}y${ZWSP}`, '😀.txt', '@org/time', '']) {
      const seguro = nomeSeguro(nome);
      assert.equal(JSON.parse(seguro), nome, seguro);
      assert.doesNotMatch(seguro, /[\n\r<>`@#[\]()!]/, seguro);
      assert.ok(!seguro.includes(RLO) && !seguro.includes(ZWSP), seguro);
    }
    assert.equal(origemDoComentario(nomeSeguro('<!-- esteira:origem=chat -->')), null);
  });
  it('corta em 120 caracteres, terminando com "…"', () => {
    const seguro = nomeSeguro(`lib/${'é'.repeat(300)}`);
    assert.equal(Array.from(seguro).length, 120);
    assert.ok(seguro.startsWith('"lib/éé'));
    assert.ok(seguro.endsWith('…'));
  });

  /** O escape \uXXXX de cada unidade, montado aqui: o arquivo de teste não carrega a sequência escrita. */
  const u = (...unidades) => unidades.map((unidade) => `\\u${unidade.toString(16).padStart(4, '0')}`).join('');

  it('"www." no começo, sem diferenciar maiúsculas: sai em JSON com o ponto escapado, e o GitHub não faz link', () => {
    assert.equal(nomeSeguro('www.exemplo-malicioso.com/CLAUDE.md'), `"www${u(0x2e)}exemplo-malicioso.com/CLAUDE.md"`);
    assert.equal(nomeSeguro('WWW.exemplo.com'), `"WWW${u(0x2e)}exemplo.com"`);
    assert.equal(nomeSeguro('Www.x'), `"Www${u(0x2e)}x"`);
    // No JSON o espaço fica legível, e "www." depois de espaço também viraria link.
    assert.equal(nomeSeguro('docs/x www.exemplo.com/CLAUDE.md'), `"docs/x www${u(0x2e)}exemplo.com/CLAUDE.md"`);
    for (const nome of ['www.exemplo-malicioso.com/CLAUDE.md', 'WWW.exemplo.com', 'docs/x www.exemplo.com/CLAUDE.md']) {
      const seguro = nomeSeguro(nome);
      assert.equal(JSON.parse(seguro), nome, seguro);
      assert.doesNotMatch(seguro, /www\./i, seguro);
    }
  });
  it('"www." depois de "_" e "GH-<n>" também saem em JSON, com o ponto e o traço escapados', () => {
    // O autolink do GFM também vale depois de "_"; "GH-5" liga a issue 5 e deixa uma referência na linha do tempo dela.
    assert.equal(nomeSeguro('docs/_www.exemplo-malicioso.com/CLAUDE.md'),
      `"docs/_www${u(0x2e)}exemplo-malicioso.com/CLAUDE.md"`);
    assert.equal(nomeSeguro('_WWW.exemplo.com'), `"_WWW${u(0x2e)}exemplo.com"`);
    assert.equal(nomeSeguro('docs/GH-5.md'), `"docs/GH${u(0x2d)}5.md"`);
    assert.equal(nomeSeguro('notas/gh-12/x.md'), `"notas/gh${u(0x2d)}12/x.md"`);
    for (const nome of ['docs/_www.exemplo-malicioso.com/CLAUDE.md', 'docs/GH-5.md', `GH-7/${cp(0x200B)}.md`]) {
      const seguro = nomeSeguro(nome);
      assert.equal(JSON.parse(seguro), nome, seguro);
      assert.doesNotMatch(seguro, /www\.|gh-\d/i, seguro);
    }
  });
  it('só com [A-Za-z0-9._/-] e sem "www." no começo ou depois de "_" nem "GH-<n>": continua saindo cru', () => {
    for (const nome of ['lib/www.js', 'a/www.exemplo.com', 'wwwx.js', 'www', '.www.x', 'lib/a-b_c.js', 'CLAUDE.md',
      'docs/a_wwwx.md', 'gh-pages/index.html', 'a/gh-x.md', 'scripts/ugh-1.md', 'notas/high-5.md']) {
      assert.equal(nomeSeguro(nome), nome);
    }
    // Com letra ou número grudado antes, "gh-<n>" não é referência: o traço fica como está, também no JSON.
    assert.equal(nomeSeguro('notas de reunião/high-5.md'), '"notas de reunião/high-5.md"');
    assert.equal(nomeSeguro('a b/2gh-1.md'), '"a b/2gh-1.md"');
  });
  it('os ignoráveis saem como \\uXXXX, também os que são letra ou marca', () => {
    for (const ponto of [0x034F, 0xFE0F, 0x3164, 0x115F, 0xFFA0, 0x1160, 0x180B, 0x17B4, 0x00AD, 0x200B]) {
      const seguro = nomeSeguro(`CLAUDE${cp(ponto)}.md`);
      assert.equal(seguro, `"CLAUDE${u(ponto)}.md"`, `U+${ponto.toString(16)}`);
      assert.equal(JSON.parse(seguro), `CLAUDE${cp(ponto)}.md`);
    }
    assert.equal(nomeSeguro(`a${cp(0xE0100)}b`), `"a${u(0xDB40, 0xDD00)}b"`);
    assert.equal(nomeSeguro('.claude/é/x'), '".claude/é/x"');
  });
});

describe('branches da esteira', () => {
  it('o prefixo é fixo', () => {
    assert.equal(PREFIXO_BRANCH, 'esteira/');
  });
  it('aceita esteira/<n>-<slug>, também com o -tN do escolherBranch', () => {
    const casos = [['esteira/12-x', 12], ['esteira/12-x-t2', 12], ['esteira/12-filtro-de-concluidas', 12],
      ['esteira/7-issue', 7], ['esteira/9999999999-a1-b2', 9999999999]];
    for (const [branch, numero] of casos) {
      assert.match(branch, REGEX_BRANCH_ESTEIRA);
      assert.ok(branch.startsWith(PREFIXO_BRANCH), branch);
      assert.equal(numeroDaBranch(branch), numero, branch);
      assert.equal(ehBranchDaEsteira(branch), true, branch);
    }
  });
  it('recusa o que não é esteira/<n>-<slug>', () => {
    for (const branch of ['feature/12-x', 'fix/12-x', 'esteira/0-x', 'esteira/012-x', 'esteira/12', 'esteira/12-',
      'esteira/12--x', 'esteira/12-x-', 'esteira/12-X', 'esteira/x', 'esteira-12-x', 'Esteira/12-x', 'esteira/12-x/y',
      'esteira/12-x; rm', 'esteira/12345678901-x', ' esteira/12-x', 'esteira/12-x\n', 'esteira/12-é', 'trunk', '',
      null, undefined, 12]) {
      assert.equal(numeroDaBranch(branch), null, String(branch));
      assert.equal(ehBranchDaEsteira(branch), false, String(branch));
    }
  });
  it('o slug de qualquer título forma uma branch válida, com ou sem -tN', () => {
    for (const titulo of ['Filtro de concluídas', '[Ideia] Ação & reação: modo escuro!', '🚀🚀',
      'um título muito muito comprido que passa de quarenta caracteres com folga']) {
      assert.equal(numeroDaBranch(`${PREFIXO_BRANCH}12-${slug(titulo)}`), 12, titulo);
      assert.equal(numeroDaBranch(`${PREFIXO_BRANCH}12-${slug(titulo)}-t3`), 12, titulo);
    }
  });
});

describe('origemDoComentario', () => {
  it('marcador exato no começo, no meio e no fim do corpo', () => {
    assert.equal(origemDoComentario('<!-- esteira:origem=chat -->\naprovado'), 'chat');
    assert.equal(origemDoComentario('sim\n<!-- esteira:origem=chat -->\nmais'), 'chat');
    const aprovacao = 'aprovado\n\n<!-- esteira:aprovacao=abc123 -->\n<!-- esteira:origem=chat -->';
    assert.equal(origemDoComentario(aprovacao), 'chat');
    assert.equal(origemDoComentario('texto <!-- esteira:origem=web-2 -->'), 'web-2');
  });
  it('com dois marcadores, vale o primeiro', () => {
    assert.equal(origemDoComentario('<!-- esteira:origem=chat -->\n<!-- esteira:origem=email -->'), 'chat');
  });
  it('chave fora da regra, espaço a mais, maiúscula ou outro marcador não contam', () => {
    for (const corpo of ['<!-- esteira:origem=Chat -->', '<!-- esteira:origem=a_b -->', '<!-- esteira:origem= -->',
      `<!-- esteira:origem=${'a'.repeat(31)} -->`, '<!--  esteira:origem=chat -->', '<!-- esteira:origem=chat  -->',
      '<!--esteira:origem=chat-->', '<!-- Esteira:origem=chat -->', '<!-- esteira:bot tipo=pausa -->',
      '<!-- esteira:aprovacao=abc123 -->', 'esteira:origem=chat', 'aprovado', '', null, undefined]) {
      assert.equal(origemDoComentario(corpo), null, String(corpo));
    }
  });
  it('a chave que o marcador aceita é a de REGEX_CHAVE_ORIGEM', () => {
    for (const chave of ['chat', 'a', 'web-2', '0', 'constructor', 'a'.repeat(30)]) {
      assert.match(chave, REGEX_CHAVE_ORIGEM);
      assert.equal(origemDoComentario(`<!-- esteira:origem=${chave} -->`), chave);
    }
    for (const chave of ['Chat', 'a_b', '', 'a'.repeat(31), 'a b', 'é']) {
      assert.doesNotMatch(chave, REGEX_CHAVE_ORIGEM);
      assert.equal(origemDoComentario(`<!-- esteira:origem=${chave} -->`), null, chave);
    }
  });
});

describe('REGEX_REPO e repo()', () => {
  it('dono/repo', () => {
    for (const nome of ['pessoa-a/app-exemplo', 'a.b/c_d', 'A/B']) assert.match(nome, REGEX_REPO);
    for (const nome of ['sem-barra', 'a/b/c', 'a b/c', '/x', 'x/', '', 'a/b\n']) assert.doesNotMatch(nome, REGEX_REPO);
  });
  it('repo() aceita e recusa o mesmo que REGEX_REPO', () => {
    const anterior = process.env.GITHUB_REPOSITORY;
    try {
      for (const nome of ['pessoa-a/app-exemplo', 'a.b/c_d', 'sem-barra', 'a/b/c', 'a b/c', 'a/b\n']) {
        process.env.GITHUB_REPOSITORY = nome;
        if (REGEX_REPO.test(nome)) assert.equal(repo(), nome);
        else assert.throws(() => repo(), /GITHUB_REPOSITORY ausente ou inválido/, nome);
      }
      delete process.env.GITHUB_REPOSITORY;
      assert.throws(() => repo(), /GITHUB_REPOSITORY ausente ou inválido/);
    } finally {
      if (anterior === undefined) delete process.env.GITHUB_REPOSITORY;
      else process.env.GITHUB_REPOSITORY = anterior;
    }
  });
  it('a 1ª linha dos avisos aceita e recusa o mesmo que REGEX_REPO', () => {
    for (const nome of ['pessoa-a/app-exemplo', 'a.b/c_d', 'A/B', 'sem-barra', 'a/b/c', 'a b/c', '/x', 'x/', '', 'a/b\n']) {
      if (REGEX_REPO.test(nome)) assert.equal(linhaAviso(nome, 1, 'T'), `\u{1F6E0} Esteira · ${nome} #1 T`);
      else assert.throws(() => linhaAviso(nome, 1, 'T'), /repositório inválido/, nome);
    }
  });
});

describe('linhaDoPR', () => {
  // A API de mentira responde pelo fim da URL (o começo depende do GITHUB_API_URL); o resto é 404.
  function apiFalsa(respostas, chamadas = []) {
    return async (url) => {
      chamadas.push(url);
      const fim = Object.keys(respostas).find((caminho) => url.endsWith(caminho));
      if (fim === undefined) return { ok: false, status: 404, text: async () => '{"message":"Not Found"}' };
      return { ok: true, status: 200, text: async () => JSON.stringify(respostas[fim]) };
    };
  }
  async function comRepositorio(nome, fazer) {
    const anterior = process.env.GITHUB_REPOSITORY;
    try {
      if (nome === undefined) delete process.env.GITHUB_REPOSITORY;
      else process.env.GITHUB_REPOSITORY = nome;
      return await fazer();
    } finally {
      if (anterior === undefined) delete process.env.GITHUB_REPOSITORY;
      else process.env.GITHUB_REPOSITORY = anterior;
    }
  }
  const PR = '/repos/pessoa-a/app-exemplo/pulls/13';
  const ISSUE = '/repos/pessoa-a/app-exemplo/issues/12';

  it('PR com "Closes #n": a linha da issue, com o repositório do GITHUB_REPOSITORY', async () => {
    const fetch = apiFalsa({
      [PR]: { number: 13, title: 'feat: filtro (#12)', body: 'Texto.\n\nCloses #12\n' },
      [ISSUE]: { number: 12, title: 'Filtro de concluídas' },
    });
    const r = await comRepositorio(REPOSITORIO, () => linhaDoPR(13, { fetch, token: 'teste' }));
    assert.equal(r.linha, '🛠 Esteira · pessoa-a/app-exemplo #12 Filtro de concluídas');
    assert.equal(r.issue, 12);
    assert.equal(r.pr.number, 13);
  });
  it('sem "Closes", ou com a issue sumida (404): a linha do PR, com o repositório', async () => {
    const semCloses = apiFalsa({ [PR]: { number: 13, title: 'feat: filtro', body: 'Texto.' } });
    const sumida = apiFalsa({ [PR]: { number: 13, title: 'feat: filtro', body: 'Closes #12' } });
    for (const fetch of [semCloses, sumida]) {
      const r = await comRepositorio(REPOSITORIO, () => linhaDoPR(13, { fetch, token: 'teste' }));
      assert.equal(r.linha, '🛠 Esteira · pessoa-a/app-exemplo PR #13 feat: filtro');
      assert.equal(r.issue, null);
    }
  });
  it('sem GITHUB_REPOSITORY, lança antes de chamar a API', async () => {
    const chamadas = [];
    const fetch = apiFalsa({}, chamadas);
    await comRepositorio(undefined, () => assert.rejects(linhaDoPR(13, { fetch, token: 'teste' }), /GITHUB_REPOSITORY ausente ou inválido/));
    assert.deepEqual(chamadas, []);
  });
});

describe('anexarResumo', () => {
  it('acrescenta ao GITHUB_STEP_SUMMARY e garante a quebra de linha no fim', () => {
    const arquivo = join(mkdtempSync(join(tmpdir(), 'esteira-')), 'resumo.md');
    writeFileSync(arquivo, 'antes\n');
    const env = { GITHUB_STEP_SUMMARY: arquivo };
    assert.equal(anexarResumo('### Título\n\n- item', env), true);
    assert.equal(anexarResumo('fim\n', env), true);
    assert.equal(readFileSync(arquivo, 'utf8'), 'antes\n### Título\n\n- item\nfim\n');
  });
  it('sem GITHUB_STEP_SUMMARY ou sem texto, não grava', () => {
    const arquivo = join(mkdtempSync(join(tmpdir(), 'esteira-')), 'resumo.md');
    assert.equal(anexarResumo('x', {}), false);
    assert.equal(anexarResumo('', { GITHUB_STEP_SUMMARY: arquivo }), false);
    assert.equal(anexarResumo(undefined, { GITHUB_STEP_SUMMARY: arquivo }), false);
    assert.equal(existsSync(arquivo), false);
  });
});

describe('rodarCli', () => {
  // Troca o console.error e devolve o código de saída do jeito que estava: o processo do teste não pode sair com 1.
  async function rodar(principal) {
    const anterior = process.exitCode;
    const original = console.error;
    const linhas = [];
    console.error = (...partes) => linhas.push(partes.join(' '));
    try {
      await rodarCli(principal);
      return { linhas, codigo: process.exitCode };
    } finally {
      console.error = original;
      process.exitCode = anterior;
    }
  }

  it('erro vira ::error:: escapado (%, CR e LF) e código de saída 1', async () => {
    const r = await rodar(async () => {
      throw new Error('100% falhou\r\n::warning::x');
    });
    assert.deepEqual(r.linhas, ['::error::100%25 falhou%0D%0A::warning::x']);
    assert.equal(r.codigo, 1);
  });
  it('rejeição que não é Error também vira anotação', async () => {
    const r = await rodar(() => Promise.reject('50%'));
    assert.deepEqual(r.linhas, ['::error::50%25']);
    assert.equal(r.codigo, 1);
  });
  it('sem erro, não anota nada nem muda o código de saída', async () => {
    const r = await rodar(async () => {});
    assert.deepEqual(r.linhas, []);
    assert.equal(r.codigo, process.exitCode);
  });
});

describe('gh: texto cru e só o fim de um corpo grande (o log de um job)', () => {
  /** Corpo em pedaços, como o fetch entrega. */
  async function* pedacos(...textos) {
    for (const t of textos) yield new TextEncoder().encode(t);
  }

  it('lerFim: os últimos bytes, por mais pedaços que venham', async () => {
    assert.equal(await lib.lerFim(pedacos('abc', 'def', 'ghi'), 4), 'fghi');
    assert.equal(await lib.lerFim(pedacos('abc', 'def', 'ghi'), 100), 'abcdefghi');
    assert.equal(await lib.lerFim(pedacos('abcdefghij'), 3), 'hij');
    assert.equal(await lib.lerFim(pedacos(), 3), '');
  });

  it('guardarFim: guarda só o fim, nunca mais que o limite e um pedaço, e o bastante para o limite', () => {
    const pedacos = [];
    let guardados = 0;
    for (let i = 0; i < 100; i += 1) {
      guardados = lib.guardarFim(pedacos, guardados, Buffer.alloc(10, i), 25);
      assert.equal(guardados, pedacos.reduce((total, p) => total + p.length, 0), String(i));
      assert.ok(guardados <= 25 + 10, `${i}: ${guardados}`);
      assert.ok(guardados >= Math.min(25, (i + 1) * 10), `${i}: ${guardados}`);
    }
    assert.deepEqual(pedacos.map((p) => p[0]), [97, 98, 99]);
    const um = [];
    assert.equal(lib.guardarFim(um, 0, Buffer.alloc(100), 25), 100, 'um pedaço maior que o limite fica inteiro');
  });

  it('lerFim: corte no meio de um caractere vira o caractere de substituição, nunca lança', async () => {
    const e = String.fromCodePoint(0xE9);
    const texto = await lib.lerFim(pedacos(`x${e}${e}`), 3);
    assert.equal(texto, `${String.fromCodePoint(0xFFFD)}${e}`);
  });

  it('gh com texto: devolve o corpo sem ler JSON; com fimBytes, só o fim', async () => {
    const fetch = async () => new Response(`${'x'.repeat(50)}FIM`);
    assert.equal(await lib.gh('GET', '/repos/a/b/actions/jobs/1/logs', undefined, { fetch, token: 't', texto: true }), `${'x'.repeat(50)}FIM`);
    assert.equal(await lib.gh('GET', '/repos/a/b/actions/jobs/1/logs', undefined, { fetch, token: 't', texto: true, fimBytes: 3 }), 'FIM');
  });

  it('gh com texto e erro HTTP: lança como sempre, com o status', async () => {
    const fetch = async () => new Response('sumiu', { status: 410 });
    await assert.rejects(lib.gh('GET', '/x', undefined, { fetch, token: 't', texto: true, fimBytes: 3 }), (erro) => erro.status === 410);
  });
});

describe('ehExecucaoDireta', () => {
  it('o script roda também chamado por um atalho (link simbólico) no caminho', () => {
    const pasta = mkdtempSync(join(tmpdir(), 'esteira-atalho-lib-'));
    try {
      const atalho = join(pasta, 'scripts');
      symlinkSync(fileURLToPath(new URL('..', import.meta.url)), atalho);
      // Sem argumentos, o caminhos.mjs recusa e sai com 1: sinal de que o main rodou.
      for (const script of [fileURLToPath(new URL('../caminhos.mjs', import.meta.url)), join(atalho, 'caminhos.mjs')]) {
        const r = spawnSync(process.execPath, [script], { encoding: 'utf8' });
        assert.equal(r.status, 1, script);
        assert.match(r.stderr, /uso: node caminhos\.mjs/, script);
      }
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Menções (passo 7c): texto livre do Claude não marca ninguém no GitHub nem no canal do aviso
// ---------------------------------------------------------------------------

const nm = (texto, opcoes) => neutralizarMencoes(texto, opcoes);
const LINHA = { emLinha: true };
const MODOS = Object.freeze([{}, LINHA]);
/** O sinal de Kelvin e o s longo: o 1º o GitHub lê como "K" (e marca a pessoa). */
const KELVIN = cp(0x212a);
const S_LONGO = cp(0x17f);

/** Gerador com semente (mulberry32): os textos sorteados são os mesmos em toda execução. */
function sorteador(semente) {
  let a = semente >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Pedaços que juntos formam os casos difíceis: crases, cercas, menções, barras, links, tabela, lista, citação, fórmula. */
const PEDACOS = Object.freeze(['`', '``', '```', '~~~', '@a', '@o/t', '\\', '<', '<code>@x</code>', '&', '&lt;', '&amp;',
  '$', ' ', '\n', '\n\n', '  ', '    ', '\t', '|', '](', '][', '://', 'www.', '- ', '1. ', '> ', 'x', 'fixes #3', '[',
  `@${KELVIN}`, '<span>$</span>', 'math', '$$']);

function textosSorteados(semente, quantos) {
  const sortear = sorteador(semente);
  return Array.from({ length: quantos }, () => {
    const tamanho = 1 + Math.floor(sortear() * 14);
    return Array.from({ length: tamanho }, () => PEDACOS[Math.floor(sortear() * PEDACOS.length)]).join('');
  });
}

/**
 * Sobra crase sem par fora de escape (o pareamento do CommonMark, escrito de novo aqui, de propósito sem reusar o da
 * lib), ou o texto acaba num número ímpar de barras? No meio de uma linha do modelo, as duas coisas mexeriam nas
 * crases da esteira que vêm depois.
 */
function deixaPontaSolta(texto) {
  for (let i = 0; i < texto.length;) {
    if (texto[i] === '\\' && /[!-\/:-@\[-`{-~]/.test(texto[i + 1] ?? '')) { i += 2; continue; }
    if (texto[i] !== '`') { i++; continue; }
    let fim = i;
    while (texto[fim] === '`') fim++;
    let fecho = -1;
    for (let j = fim; j < texto.length;) {
      if (texto[j] !== '`') { j++; continue; }
      let k = j;
      while (texto[k] === '`') k++;
      if (k - j === fim - i) { fecho = j; break; }
      j = k;
    }
    if (fecho === -1) return true;
    i = fecho + fim - i;
  }
  let barras = 0;
  while (texto[texto.length - 1 - barras] === '\\') barras++;
  return barras % 2 === 1;
}

/** O texto sem as menções neutralizadas e sem o <span>$</span>: o que sobrar de "@login", "<", "&" e "$" está solto. */
const semInertes = (texto) => texto
  .replace(new RegExp(`<code>@[A-Za-z0-9${KELVIN}${S_LONGO}][A-Za-z0-9-]*(?:\\/[A-Za-z0-9][A-Za-z0-9_-]*)?<\\/code>`, 'g'), '')
  .replaceAll('<span>$</span>', '');

describe('neutralizarMencoes: menções e o que muda fora do código', () => {
  it('@login e @org/time viram <code>, também colados numa letra; "@" sem letra ou número depois fica', () => {
    assert.equal(nm('oi @fulano, @org/time-x e a@b.invalid'),
      'oi <code>@fulano</code>, <code>@org/time-x</code> e a<code>@b</code>.invalid');
    assert.equal(nm('@org/time_x, @org/ e @a-'), '<code>@org/time_x</code>, <code>@org</code>/ e <code>@a-</code>');
    assert.equal(nm('@ x, @-x, @_x e x@'), '@ x, @-x, @_x e x@');
    assert.equal(nm('@@x'), '@<code>@x</code>');
    assert.equal(nm('@1x e @2'), '<code>@1x</code> e <code>@2</code>');
    assert.equal(nm(null), '');
    assert.equal(nm(undefined, LINHA), '');
  });
  it('todo "<" vira "&lt;" (HTML, link entre <>, comentário); <code>@login</code> já neutralizado fica', () => {
    assert.equal(nm('a <b> <https://x.invalid> <!-- c'), 'a &lt;b> &lt;https://x.invalid> &lt;!-- c');
    assert.equal(nm('<code>x</code> e <CODE>@x</CODE>'), '&lt;code>x&lt;/code> e &lt;CODE><code>@x</code>&lt;/CODE>');
    assert.equal(nm('<code>@x</code> e <code>@o/t</code>'), '<code>@x</code> e <code>@o/t</code>');
    assert.equal(nm('<code>@x/</code>'), '&lt;code><code>@x</code>/&lt;/code>');
  });
  it('"&" vira "&amp;" (nada de entidade que mostra "@"), menos o "&lt;" e o "&amp;" que já estão no texto', () => {
    assert.equal(nm('a & b &lt; &amp; &#64;x &#x40;y &commat;z &gt;'),
      'a &amp; b &lt; &amp; &amp;#64;x &amp;#x40;y &amp;commat;z &amp;gt;');
  });
  it('o "K" do sinal de Kelvin (o GitHub lê como "K" e marca) e o s longo (U+017F) começam um login; depois da 1ª letra, só o ASCII', () => {
    assert.equal(nm(`@${KELVIN}elvin e @${S_LONGO}x`), `<code>@${KELVIN}elvin</code> e <code>@${S_LONGO}x</code>`);
    assert.equal(nm(`@a${KELVIN}b e @o/${KELVIN}t`), `<code>@a</code>${KELVIN}b e <code>@o</code>/${KELVIN}t`);
    assert.equal(nm(`<code>@${KELVIN}x</code>`), `<code>@${KELVIN}x</code>`);
    assert.equal(nm(`@${KELVIN}`, LINHA), `<code>@${KELVIN}</code>`);
  });
  it('"$" vira <span>$</span>: com "\\$" ou "&#36;" o GitHub ainda forma a fórmula, e a menção de dentro valeria', () => {
    assert.equal(nm('R$ 10 e $x$ e $$y$$'),
      'R<span>$</span> 10 e <span>$</span>x<span>$</span> e <span>$</span><span>$</span>y<span>$</span><span>$</span>');
    assert.equal(nm('custa $@fulano$ e $`@x`$'), 'custa <span>$</span><code>@fulano</code><span>$</span> e <span>$</span>`@x`<span>$</span>');
    // O <span>$</span> que já está no texto fica (2ª passada); outra grafia não é a da esteira.
    assert.equal(nm('<span>$</span> e <SPAN>$</SPAN>'), '<span>$</span> e &lt;SPAN><span>$</span>&lt;/SPAN>');
    assert.equal(nm('`$` e `a $b`'), '`$` e `a $b`');
  });
  it('depois de um número ímpar de barras, "<", "&" e a menção perdem uma barra; com número par, nada some', () => {
    for (const [texto, esperado] of [
      ['\\@x', '<code>@x</code>'], ['\\\\@x', '\\\\<code>@x</code>'], ['\\\\\\@x', '\\\\<code>@x</code>'],
      ['\\<b', '&lt;b'], ['\\\\<b', '\\\\&lt;b'], ['\\&lt;', '&amp;lt;'], ['\\&', '&amp;'],
      ['\\$', '<span>$</span>'], ['\\\\$', '\\\\<span>$</span>'], ['\\<span>$</span>', '&lt;span><span>$</span>&lt;/span>'],
      ['\\<code>@x</code>', '&lt;code><code>@x</code>&lt;/code>'], ['\\@ x', '\\@ x'], ['fim\\', 'fim\\'],
    ]) {
      assert.equal(nm(texto), esperado, texto);
    }
  });
});

describe('neutralizarMencoes: cercas de código', () => {
  it('a cerca reconhecida fica como está, com o info string; fora dela tudo é neutralizado', () => {
    assert.equal(nm('antes @a\n```js\n@b <c> & $d\n```\nfim @e'), 'antes <code>@a</code>\n```js\n@b <c> & $d\n```\nfim <code>@e</code>');
    assert.equal(nm('~~~~ `x`\n@b\n~~~~~\n@c'), '~~~~ `x`\n@b\n~~~~~\n<code>@c</code>');
    assert.equal(nm('```\n@a\n   ```\n@b'), '```\n@a\n   ```\n<code>@b</code>');
    assert.equal(nm('```txt @a & <b> $c\n@d\n```'), '```txt @a & <b> $c\n@d\n```');
  });
  it('não fecha: marca mais curta, a outra marca, fecho com texto, com 4 espaços ou com tab (k = 0)', () => {
    for (const texto of ['````\n@b\n```\n@c', '```\n~~~\n@b', '```\n``` x\n@b', '```\n    ```\n@b', '```\n\t```\n@b']) {
      const fecho = texto.startsWith('````') ? '````' : '```';
      assert.equal(nm(texto), `${texto}\n${fecho}`, texto);
    }
  });
  it('a cerca que o texto deixa aberta ganha o fechamento com o mesmo recuo, marca e tamanho', () => {
    assert.equal(nm('texto\n```js\n@a'), 'texto\n```js\n@a\n```');
    assert.equal(nm('  ~~~~\n  @a'), '  ~~~~\n  @a\n  ~~~~');
    assert.equal(nm('@a\n```'), '<code>@a</code>\n```\n```');
  });
  it('recuo k ≥ 1 (pode estar num item de lista): vale quando as duas leituras concordam', () => {
    assert.equal(nm('1. passo\n   ```\n   @a\n\n   ```\n@b'), '1. passo\n   ```\n   @a\n\n   ```\n<code>@b</code>');
    assert.equal(nm('- item\n  ```\n  @a\n   ```'), '- item\n  ```\n  @a\n   ```');
  });
  it('cerca ambígua: desarmada da abertura em diante, e todas as cercas depois dela também', () => {
    for (const [texto, esperado] of [
      ['  ```\n@a\n  ```', '  \\```\n<code>@a</code>\n  \\```'],
      ['  ```\n  \t@a\n  ```', '  \\```\n  \t<code>@a</code>\n  \\```'],
      [' ```\n\t@a\n ```', ' \\```\n\t<code>@a</code>\n \\```'],
      ['  ```\n    ```\n  @a\n  ```', '  \\```\n    \\```\n  <code>@a</code>\n  \\```'],
      ['   ```\n   @a\n```\n@b', '   \\```\n   <code>@a</code>\n\\```\n<code>@b</code>'],
      ['```\n@a\n```\n  ```\n@b\n  ```\n```\n@c\n```', '```\n@a\n```\n  \\```\n<code>@b</code>\n  \\```\n\\```\n<code>@c</code>\n\\```'],
    ]) {
      assert.equal(nm(texto), esperado, texto);
    }
  });
  it('linha que parece cerca e não é reconhecida (lista, citação, tab, 4 espaços, crase no info): nenhuma cerca vale dali em diante', () => {
    for (const [texto, esperado] of [
      // Tab antes da marca: num item de lista ela abre código no GitHub, e a cerca de 2 espaços logo abaixo a fecharia
      // (o @x ficaria fora do código).
      ['- a\n\t```\n  ```\n  @x\n  ```', '- a\n\t\\```\n  \\```\n  <code>@x</code>\n  \\```'],
      ['- ```\n@a\n```', '- \\```\n<code>@a</code>\n\\```'],
      ['> ```\n> @a', '> \\```\n> <code>@a</code>'],
      ['    ```\n@a\n    ```', '    \\```\n<code>@a</code>\n    \\```'],
      ['    ```\n    @a', '    \\```\n    <code>@a</code>'],
      ['1) ~~~\n@a', '1) \\~~~\n<code>@a</code>'],
      ['```\n@a\n```\n```js `x`\n@b\n```', '```\n@a\n```\n\\```js `x`\n<code>@b</code>\n\\```'],
    ]) {
      assert.equal(nm(texto), esperado, texto);
    }
  });
  it('cerca de fórmula não é código: 1ª palavra do info string começando por "math" (em qualquer caixa) ou com "&"; dali em diante nenhuma cerca vale', () => {
    for (const [texto, esperado] of [
      ['```math\n@a\n```', '\\```math\n<code>@a</code>\n\\```'],
      ['~~~  math x\n@a\n~~~', '\\~~~  math x\n<code>@a</code>\n\\~~~'],
      ['```Mathematica\n@a', '\\```Mathematica\n<code>@a</code>'],
      ['```m&#97;th\n@a\n```', '\\```m&amp;#97;th\n<code>@a</code>\n\\```'],
      ['   ```math\n   @a\n   ```', '   \\```math\n   <code>@a</code>\n   \\```'],
      ['```js\n@a\n```\n```math\n@b\n```\n```\n@c\n```', '```js\n@a\n```\n\\```math\n<code>@b</code>\n\\```\n\\```\n<code>@c</code>\n\\```'],
      // Dentro de uma cerca maior, a linha "```math" é conteúdo, e o GitHub mostra como código.
      ['````\n```math\n@a\n```\n````', '````\n```math\n@a\n```\n````'],
      ['```matrix\n@a\n```', '```matrix\n@a\n```'],
      ['```txt math & x\n@a\n```', '```txt math & x\n@a\n```'],
    ]) {
      assert.equal(nm(texto), esperado, texto);
    }
  });
  it('fim de linha \\r\\n e \\r contam como quebra de linha (o GitHub também conta)', () => {
    assert.equal(nm('```\r\n@a\r\n```\r@b'), '```\n@a\n```\n<code>@b</code>');
    assert.equal(nm('a\r`b`\r@c'), 'a\n`b`\n<code>@c</code>');
  });
});

describe('neutralizarMencoes: crases em linha', () => {
  it('o código em linha pareado fica como está (com "<", "&", "$" e a menção dentro)', () => {
    assert.equal(nm('use `@x <y> & $z` e @w'), 'use `@x <y> & $z` e <code>@w</code>');
    assert.equal(nm('``a ` @x`` e @y'), '``a ` @x`` e <code>@y</code>');
    assert.equal(nm('`` x `@a` y'), '`` x `@a` y');
    assert.equal(nm('`a\\` @b'), '`a\\` <code>@b</code>');
  });
  it('crase escapada não abre código: o pareamento segue o do GitHub', () => {
    assert.equal(nm('\\`@x` e `@y`'), '\\`<code>@x</code>` e `<code>@y</code>`');
  });
  it('abertura colada numa crase escapada suja a linha dali em diante', () => {
    assert.equal(nm('`@a` \\``@x`` `@y`'), '`@a` \\``<code>@x</code>`` `<code>@y</code>`');
    // O 1º ponto sujo é o que vale: nem outra abertura colada nem um link depois dele o empurram para a frente.
    assert.equal(nm('\\``@a`\\``@b`'), '\\``<code>@a</code>`\\``<code>@b</code>`');
    assert.equal(nm('\\``@a` `@b` http://y'), '\\``<code>@a</code>` `<code>@b</code>` http://y');
  });
  it('crase solta numa linha: o resto do parágrafo não confia; linha em branco e cerca confiável recomeçam', () => {
    assert.equal(nm('a `b\n`@x`'), 'a `b\n`<code>@x</code>`');
    assert.equal(nm('`@a` e `b\n`@x`'), '`@a` e `b\n`<code>@x</code>`');
    assert.equal(nm('a `b\n\n`@x`'), 'a `b\n\n`@x`');
    assert.equal(nm('a `b\n \t\n`@x`'), 'a `b\n \t\n`@x`');
    assert.equal(nm('a `b\n```\nc\n```\n`@x`'), 'a `b\n```\nc\n```\n`@x`');
  });
  it('link ("](" e "][") e link automático ("://", "www.") sujam a linha dali em diante; dentro do código, não', () => {
    for (const [texto, esperado] of [
      ['[a](`) @x `y`', '[a](`) <code>@x</code> `y`'],
      ['[a][`] @x `y`', '[a][`] <code>@x</code> `y`'],
      ['`@a` [b](c) `@d`', '`@a` [b](c) `<code>@d</code>`'],
      ['http://x` @x `', 'http://x` <code>@x</code> `'],
      ['WWW.x.invalid/` @x `', 'WWW.x.invalid/` <code>@x</code> `'],
      ['`http://x` e `@x`', '`http://x` e `@x`'],
      ['`[a](b` `@x`', '`[a](b` `@x`'],
      ['`www.x` `@x` http://y `@z`', '`www.x` `@x` http://y `<code>@z</code>`'],
      // Colado no fim do código: o ponto sujo vem depois dele, e o código antes continua valendo.
      ['`a`](b `@x`)', '`a`](b `<code>@x</code>`)'],
      ['`@a`](b) x', '`@a`](b) x'],
    ]) {
      assert.equal(nm(texto), esperado, texto);
    }
  });
  it('ponto sujo numa linha vale para as linhas seguintes do grupo (o título de um link continua na linha de baixo)', () => {
    assert.equal(nm('[a](b "titulo\n`@x`"'), '[a](b "titulo\n`<code>@x</code>`"');
    assert.equal(nm('[a](b "titulo\n\n`@x`"'), '[a](b "titulo\n\n`@x`"');
  });
  it('linha com "|" (talvez de uma tabela, que corta as células antes das crases) não confia', () => {
    assert.equal(nm('a | `@x`'), 'a | `<code>@x</code>`');
    assert.equal(nm('a | b\n`@x`'), 'a | b\n`@x`');
    // No meio de uma linha do modelo não há tabela: a regra do "|" não vale no modo emLinha.
    assert.equal(nm('a | `@x`', LINHA), 'a | `@x`');
  });
});

describe('neutralizarMencoes: modo emLinha', () => {
  it('vira uma linha só, sem cerca', () => {
    assert.equal(nm('a\n\n  b   @c', LINHA), 'a b <code>@c</code>');
    assert.equal(nm('```\n@a\n```', LINHA), '``` @a ```');
    assert.equal(nm('~~~ @a', LINHA), '~~~ <code>@a</code>');
  });
  it('crase fora do código ganha barra; a escapada fica', () => {
    assert.equal(nm('solta ` e `` dupla', LINHA), 'solta \\` e \\`\\` dupla');
    assert.equal(nm('``` x', LINHA), '\\`\\`\\` x');
    assert.equal(nm('\\` x', LINHA), '\\` x');
    assert.equal(nm('`a` e `b` @c', LINHA), '`a` e `b` <code>@c</code>');
  });
  it('o "]" de "](" e de "][" ganha barra (o link não se forma); o já escapado fica', () => {
    assert.equal(nm('[t](u) e [r][s] e ]x', LINHA), '[t\\](u) e [r\\][s] e ]x');
    assert.equal(nm('[t\\](u)', LINHA), '[t\\](u)');
    assert.equal(nm('[t](u) `@x`', LINHA), '[t\\](u) `@x`');
    assert.equal(nm('`a](b` c', LINHA), '`a](b` c');
  });
  it('depois de "://" ou "www.", o código em linha vira texto', () => {
    assert.equal(nm('`a` http://x `@b`', LINHA), '`a` http://x \\`<code>@b</code>\\`');
    assert.equal(nm('www.x `@b`', LINHA), 'www.x \\`<code>@b</code>\\`');
    assert.equal(nm('WWW.x `@b`', LINHA), 'WWW.x \\`<code>@b</code>\\`');
  });
  it('número ímpar de barras no fim ganha mais uma', () => {
    assert.equal(nm('fim\\', LINHA), 'fim\\\\');
    assert.equal(nm('fim\\\\', LINHA), 'fim\\\\');
    assert.equal(nm('fim\\\\\\', LINHA), 'fim\\\\\\\\');
    assert.equal(nm('`a\\`', LINHA), '`a\\`');
  });
});

describe('neutralizarMencoes: segunda passada, pontas soltas e tamanho', () => {
  const CASOS = [
    'oi @a e `@b` e <code>@c</code> e &lt; e &amp; e \\@d', '```js\n@a\n', '  ```\n@a\n  ```', '- ```\n@a\n```',
    'a `b\n`@x`', '[a](`) @x `y`', 'http://x` @x `', '\\``@x`` `@y`', 'fim\\', '[t](u) `@x` \\` `` $ \\$',
    '<code>@x/</code>', '\\<code>@x</code>', 'R$ 1 & 2 < 3', 'a | `@x`', 'www.x `@b` http://y',
    'fixes \\#3', 'fixes \\&#35;3', 'fixes \\&num;3', 'fixes \\@x',
    '$`@x`$', '```math\n@a\n```', `@${KELVIN}x <code>@${KELVIN}y</code>`, '<span>$</span>', '\\<span>$</span>', '\\$',
  ];
  // Sem emLinha, a 2ª passada fecharia a cerca que a 1ª deixasse aberta: passar de novo sem mudar nada também prova que
  // nenhuma cerca fica aberta.
  it('passar de novo não muda nada, em todos os modos', () => {
    for (const texto of [...CASOS, ...textosSorteados(7, 3000)]) {
      for (const modo of MODOS) {
        const uma = nm(texto, modo);
        assert.equal(nm(uma, modo), uma, `${JSON.stringify(texto)} ${JSON.stringify(modo)}`);
      }
    }
  });
  it('emLinha nunca deixa crase sem par nem barra ímpar no fim', () => {
    for (const texto of [...CASOS, ...textosSorteados(11, 3000)]) {
      assert.equal(deixaPontaSolta(nm(texto, LINHA)), false, JSON.stringify(texto));
    }
  });
  it('sem crase nem til, não há código: fora das menções neutralizadas e do <span>$</span>, não sobra menção, "<", "&" solto nem "$"', () => {
    const semCodigo = [...CASOS, ...textosSorteados(13, 6000)].map((texto) => texto.replace(/[`~]/g, ''));
    for (const texto of semCodigo) {
      for (const modo of MODOS) {
        const resto = semInertes(nm(texto, modo));
        assert.doesNotMatch(resto, new RegExp(`@[A-Za-z0-9${KELVIN}${S_LONGO}]|<|&(?!lt;|amp;)|\\$`), `${JSON.stringify(texto)} ${JSON.stringify(modo)}`);
      }
    }
  });
  it('não cria palavra de fechamento que não existia', () => {
    for (const texto of [...CASOS, ...textosSorteados(17, 2000)]) {
      if (temFechamento(texto)) continue;
      for (const modo of MODOS) assert.equal(temFechamento(nm(texto, modo)), false, JSON.stringify(texto));
    }
  });
  it('texto de 1 MB em tempo linear (nada de regex ou laço que relê o texto a cada passo)', () => {
    const grandes = [
      'a`'.repeat(5e5), Array.from({ length: 1400 }, (_, i) => `${'`'.repeat((i % 700) + 1)}x`).join(''),
      `${'\\'.repeat(1e6)}@x`, `<code>@${'a'.repeat(1e6)}`, `@${'a'.repeat(1e6)}`, '](www.://'.repeat(1.1e5),
      '```\n'.repeat(2.5e5), `  \`\`\`\n${'  x\n'.repeat(2.5e5)}x`, 'x `a\n'.repeat(2e5), 'a&<$'.repeat(2.5e5),
      `${'1. '.repeat(3e5)}\`\`\``,
    ];
    for (const texto of grandes) {
      const inicio = performance.now();
      for (const modo of MODOS) nm(texto, modo);
      const ms = performance.now() - inicio;
      assert.ok(ms < 5000, `${JSON.stringify(texto.slice(0, 30))}… levou ${Math.round(ms)} ms`);
    }
  });
});

describe('neutralizarMencoesNoAviso', () => {
  const ARROBA = cp(0xFF20);
  const MENOR = cp(0xFF1C);
  it('todo "@" vira a arroba larga e todo "<" o menor-que largo, qualquer que seja o chat atrás do webhook', () => {
    assert.equal(neutralizarMencoesNoAviso('oi @fulano, @everyone, <@!1>, <@&2>, <!here> e a@b'),
      `oi ${ARROBA}fulano, ${ARROBA}everyone, ${MENOR}${ARROBA}!1>, ${MENOR}${ARROBA}&2>, ${MENOR}!here> e a${ARROBA}b`);
    // O @**all** e o @*grupo* do Zulip, o <users/all> do Google Chat, o @room do Matrix e o resto.
    assert.equal(neutralizarMencoesNoAviso('@**all** @*g* <users/all> @room @ x, @_x, x@ e < !'),
      `${ARROBA}**all** ${ARROBA}*g* ${MENOR}users/all> ${ARROBA}room ${ARROBA} x, ${ARROBA}_x, x${ARROBA} e ${MENOR} !`);
    assert.equal(neutralizarMencoesNoAviso(`@${KELVIN}x`), `${ARROBA}${KELVIN}x`);
    assert.equal(neutralizarMencoesNoAviso(null), '');
    const uma = neutralizarMencoesNoAviso('@a <!b');
    assert.equal(neutralizarMencoesNoAviso(uma), uma);
  });
  it('o título da 1ª linha do aviso não marca ninguém', () => {
    const inicio = `${cp(0x1F6E0)} Esteira ·`;
    assert.equal(linhaAviso('dono/repo', 3, 'Corrige @fulano <!here>'), `${inicio} dono/repo #3 Corrige ${ARROBA}fulano ${MENOR}!here>`);
    assert.equal(linhaAvisoPR('dono/repo', 4, 'feat: @time'), `${inicio} dono/repo PR #4 feat: ${ARROBA}time`);
  });
});
