// Config v2 (scripts/config.mjs): cada regra com a sua mensagem, os padrões, a saída normalizada e idempotente, a
// leitura (arquivo só no decidir, no desbloquear e na guarda; o resto só pelo ESTEIRA_CONFIG) e
// o resumo dos erros.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ARQUIVO_CONFIG,
  APELIDOS_DO_NPM,
  DUAS_PALAVRAS_PROIBIDAS,
  ErroDeConfig,
  PADROES,
  PRIMEIRAS_PALAVRAS_PROIBIDAS,
  REGEX_APP_SLUG,
  REGEX_MODELO,
  SLUGS_RECUSADOS,
  lerConfig,
  lerConfigDoArquivo,
  resumoDosErros,
  sobreposicaoComProtegido,
  validarConfig,
} from '../config.mjs';
import * as lib from '../lib.mjs';
import { REGRA_MODELO } from '../montar-args.mjs';
import { ESPECIALISTAS } from '../schemas.mjs';
import { CONFIG, CONFIG_SO_RESPONDE } from './fixtures.mjs';
import { RAIZ, existe, ler } from './yaml-texto.mjs';

function congelado(valor) {
  if (valor !== null && typeof valor === 'object') {
    for (const filho of Object.values(valor)) congelado(filho);
    Object.freeze(valor);
  }
  return valor;
}

// CONFIG e CONFIG_SO_RESPONDE vêm do fixtures.mjs: v2, neutros, já normalizados e congelados (a validação não pode
// mexer na entrada). A base não é a de sempre e os nomes não são os da demo, para provar que nada vem fixo do código.

/** Só os obrigatórios. */
const MINIMO = congelado({
  versao: 2,
  pessoas: { 'pessoa-a': { pode: ['pedir', 'responder', 'aprovar'] } },
  auth: { credencial: 'assinatura', titular: 'pessoa-a' },
  app: { id: 1, slug: 'app-exemplo' },
  branches: { base: 'trunk' },
  verificacao: { teste: 'make check', comandos: ['make check'] },
  caminhos: { editaveis: ['lib/**'] },
  ci: { workflow: 'Checagem', checks: ['esteira-pin'] },
  implementar_tamanhos: ['P'],
});

/** A forma do config do repositório de fumaça (mesmas chaves e listas), com um login neutro. */
const FUMACA = congelado({
  versao: 2,
  pessoas: { 'pessoa-a': { pode: ['pedir', 'responder', 'aprovar'] } },
  auth: { credencial: 'assinatura', titular: 'pessoa-a' },
  app: { id: 1, slug: 'app-exemplo' },
  branches: { base: 'main' },
  stack: { node: '22' },
  verificacao: { teste: 'npm test', comandos: ['npm test'] },
  caminhos: {
    editaveis: ['src/**', 'public/**', 'test/app/**', 'README.md'],
    protegidos: ['package.json', 'test/isolamento.test.mjs'],
  },
  ci: { workflow: 'CI', checks: ['testes', 'actionlint', 'esteira-pin'] },
  modelos: { triagem: 'sonnet', obra: 'sonnet' },
  rodadas_perguntas: 2,
  implementar_tamanhos: ['P'],
  especialistas: ['ux', 'front-web', 'back-end', 'seguranca', 'arquiteto'],
  comandos: {
    aprovar: ['aprovado', 'aprovada', 'aprovo', 'pode implementar'],
    tentar_de_novo: ['tentar de novo', 'tenta de novo'],
  },
  aviso: { canal: 'nenhum', origens: {} },
});

/** Válido, mas fora da forma normalizada: chaves fora de ordem, listas repetidas, titular em outra caixa. */
const BAGUNCADO = congelado({
  aviso: { origens: { chat: 'pelo chat' }, canal: 'telegram' },
  comandos: { tentar_de_novo: ['de novo', 'de novo'], aprovar: ['ok', 'sim', 'ok'] },
  especialistas: ['seguranca', 'ux', 'seguranca'],
  implementar_tamanhos: ['M', 'P', 'M'],
  rodadas_perguntas: 3,
  modelos: { obra: 'sonnet', triagem: 'haiku' },
  ci: { checks: ['lint', 'esteira-pin', 'lint'], workflow: 'Checagem' },
  caminhos: { protegidos: ['package.json', 'package.json'], editaveis: ['lib/**', 'README.md', 'lib/**'] },
  verificacao: { comandos: ['make check', 'make lint', 'make check'], teste: 'make check' },
  stack: { node: '24' },
  branches: { base: 'trunk' },
  app: { slug: 'app-exemplo', id: 1 },
  auth: { titular: 'PESSOA-A', credencial: 'assinatura' },
  pessoas: { 'pessoa-a': { pode: ['aprovar', 'pedir', 'aprovar'] } },
  versao: 2,
});

const ORDEM_DAS_CHAVES = [
  'versao', 'pessoas', 'auth', 'app', 'branches', 'stack', 'verificacao', 'caminhos', 'ci', 'modelos', 'rodadas_perguntas',
  'implementar_tamanhos', 'especialistas', 'comandos', 'aviso',
];

const COMANDOS_DE_HOJE = {
  aprovar: ['aprovado', 'aprovada', 'aprovo', 'pode implementar'],
  tentar_de_novo: ['tentar de novo', 'tenta de novo'],
};

/** Cópia do config (por padrão, o neutro) com um campo trocado. Caminho com pontos; undefined tira a chave. */
function variar(caminho, valor, base = CONFIG) {
  const copia = structuredClone(base);
  const partes = caminho.split('.');
  let alvo = copia;
  for (const parte of partes.slice(0, -1)) {
    if (alvo[parte] === null || typeof alvo[parte] !== 'object') alvo[parte] = {};
    alvo = alvo[parte];
  }
  const ultima = partes[partes.length - 1];
  if (valor === undefined) delete alvo[ultima];
  else alvo[ultima] = valor;
  return copia;
}

const errosCom = (caminho, valor, base) => validarConfig(variar(caminho, valor, base)).erros;

/** O valor como as mensagens o citam: em JSON, cortado em 60 caracteres (só para valores sem caractere invisível). */
function citado(valor) {
  if (typeof valor !== 'string') return JSON.stringify(valor);
  const caracteres = Array.from(valor);
  return JSON.stringify(caracteres.length > 60 ? `${caracteres.slice(0, 59).join('')}…` : valor);
}

describe('config v2 · válida e normalizada', () => {
  it('o config neutro dos testes passa sem erro e já está normalizado', () => {
    const { erros, config } = validarConfig(CONFIG);
    assert.deepEqual(erros, []);
    assert.equal(JSON.stringify(config), JSON.stringify(CONFIG));
  });

  it('é idempotente: validar a saída devolve a mesma saída, também depois de ir e voltar em JSON', () => {
    for (const bruto of [BAGUNCADO, MINIMO, CONFIG]) {
      const { config } = validarConfig(bruto);
      assert.ok(config);
      assert.deepEqual(validarConfig(config), { erros: [], config });
      const deNovo = validarConfig(JSON.parse(JSON.stringify(config))).config;
      assert.equal(JSON.stringify(deNovo), JSON.stringify(config));
    }
  });

  it('só com os obrigatórios, recebe os padrões', () => {
    const { erros, config } = validarConfig(MINIMO);
    assert.deepEqual(erros, []);
    assert.deepEqual(config.stack, { node: '22' });
    assert.deepEqual(config.modelos, { triagem: 'sonnet', obra: 'opus' });
    assert.equal(config.rodadas_perguntas, 2);
    assert.deepEqual(config.especialistas, ['ux', 'front-web', 'back-end', 'seguranca', 'arquiteto']);
    assert.deepEqual(config.comandos, COMANDOS_DE_HOJE);
    assert.deepEqual(config.aviso, { canal: 'nenhum', origens: {} });
    assert.deepEqual(config.caminhos, { editaveis: ['lib/**'], protegidos: [] });
  });

  it('bloco vazio ou incompleto também recebe os padrões, e mexer na saída não mexe nos padrões', () => {
    const bruto = { ...MINIMO, stack: {}, modelos: { obra: 'sonnet' }, comandos: { aprovar: ['ok'] }, aviso: { canal: 'telegram' } };
    const { erros, config } = validarConfig(bruto);
    assert.deepEqual(erros, []);
    assert.deepEqual(config.stack, { node: '22' });
    assert.deepEqual(config.modelos, { triagem: 'sonnet', obra: 'sonnet' });
    assert.deepEqual(config.comandos, { aprovar: ['ok'], tentar_de_novo: COMANDOS_DE_HOJE.tentar_de_novo });
    assert.deepEqual(config.aviso, { canal: 'telegram', origens: {} });
    config.especialistas.push('outro');
    config.comandos.tentar_de_novo.push('outro');
    config.caminhos.protegidos.push('outro');
    config.aviso.origens.outro = 'x';
    assert.deepEqual(PADROES.especialistas, [...ESPECIALISTAS]);
    assert.deepEqual(PADROES.comandos, COMANDOS_DE_HOJE);
    assert.deepEqual(PADROES.caminhos.protegidos, []);
    assert.deepEqual(PADROES.aviso.origens, {});
    assert.ok(Object.isFrozen(PADROES.comandos.tentar_de_novo) && Object.isFrozen(PADROES.aviso));
  });

  it('a saída tem as chaves na ordem fixa, e as listas saem sem repetidos (vale a 1ª ocorrência)', () => {
    const { erros, config } = validarConfig(BAGUNCADO);
    assert.deepEqual(erros, []);
    assert.deepEqual(Object.keys(config), ORDEM_DAS_CHAVES);
    assert.deepEqual(Object.keys(config.auth), ['credencial', 'titular']);
    assert.deepEqual(Object.keys(config.app), ['id', 'slug']);
    assert.deepEqual(Object.keys(config.verificacao), ['teste', 'comandos']);
    assert.deepEqual(Object.keys(config.caminhos), ['editaveis', 'protegidos']);
    assert.deepEqual(Object.keys(config.ci), ['workflow', 'checks']);
    assert.deepEqual(Object.keys(config.modelos), ['triagem', 'obra']);
    assert.deepEqual(Object.keys(config.comandos), ['aprovar', 'tentar_de_novo']);
    assert.deepEqual(Object.keys(config.aviso), ['canal', 'origens']);
    // pode sai na ordem pedir, responder, aprovar; o titular, com a grafia da chave de pessoas.
    assert.deepEqual(config.pessoas, { 'pessoa-a': { pode: ['pedir', 'aprovar'] } });
    assert.deepEqual(config.auth, { credencial: 'assinatura', titular: 'pessoa-a' });
    assert.deepEqual(config.verificacao, { teste: 'make check', comandos: ['make check', 'make lint'] });
    assert.deepEqual(config.caminhos, { editaveis: ['lib/**', 'README.md'], protegidos: ['package.json'] });
    assert.deepEqual(config.ci, { workflow: 'Checagem', checks: ['lint', 'esteira-pin'] });
    assert.deepEqual(config.implementar_tamanhos, ['M', 'P']);
    assert.deepEqual(config.especialistas, ['seguranca', 'ux']);
    assert.deepEqual(config.comandos, { aprovar: ['ok', 'sim'], tentar_de_novo: ['de novo'] });
  });

  it('não altera a entrada', () => {
    const bruto = structuredClone(BAGUNCADO);
    validarConfig(bruto);
    assert.deepEqual(bruto, structuredClone(BAGUNCADO));
  });

  it('modelos/config.json do núcleo é válido e já está normalizado', () => {
    const bruto = JSON.parse(ler('modelos/config.json'));
    const { erros, config } = validarConfig(bruto);
    assert.deepEqual(erros, []);
    assert.equal(JSON.stringify(config), JSON.stringify(bruto));
    assert.deepEqual(lerConfigDoArquivo(join(RAIZ, 'modelos/config.json')), config);
  });

  it('a forma do config do repositório de fumaça é válida e já está normalizada', () => {
    const { erros, config } = validarConfig(FUMACA);
    assert.deepEqual(erros, []);
    assert.equal(JSON.stringify(config), JSON.stringify(FUMACA));
  });

  it('o config de quem só responde é válido (o titular não precisa de todas as permissões) e já está normalizado', () => {
    const { erros, config } = validarConfig(CONFIG_SO_RESPONDE);
    assert.deepEqual(erros, []);
    assert.equal(JSON.stringify(config), JSON.stringify(CONFIG_SO_RESPONDE));
    assert.deepEqual(config.pessoas, { 'pessoa-b': { pode: ['responder'] } });
    assert.equal(config.auth.titular, 'pessoa-b');
  });
});

describe('config v2 · versao e forma', () => {
  const V1 = 'versao: a versão 1 não é aceita; veja o exemplo da v2 em modelos/config.json do núcleo';

  it('versao 1 devolve só a mensagem da v1, que aponta para um exemplo que existe', () => {
    const v1 = {
      versao: 1,
      pessoas: { 'pessoa-a': { pode: ['pedir'] }, 'pessoa-b': { pode: ['responder'] } },
      implementar_tamanhos: ['P', 'M'],
      max_rodadas_perguntas: 2,
      branch_base: 'trunk',
      comandos: COMANDOS_DE_HOJE,
    };
    assert.deepEqual(validarConfig(v1), { erros: [V1], config: null });
    assert.ok(existe('modelos/config.json'));
  });

  it('versao "2" (texto), 3, 2.5, null ou ausente: só "precisa ser 2"', () => {
    for (const versao of ['2', 3, 2.5, null, undefined]) {
      assert.deepEqual(validarConfig(variar('versao', versao)), { erros: ['versao: precisa ser 2'], config: null }, String(versao));
    }
    assert.deepEqual(validarConfig({ versao: '2', extra: 1, pessoas: [] }).erros, ['versao: precisa ser 2']);
  });

  it('o config precisa ser um objeto JSON', () => {
    for (const bruto of [null, undefined, [], [CONFIG], 'texto', 2, true]) {
      assert.deepEqual(validarConfig(bruto), { erros: ['o config precisa ser um objeto JSON'], config: null });
    }
  });

  it('só a versao: um erro para cada obrigatório que falta, na ordem dos campos', () => {
    assert.deepEqual(validarConfig({ versao: 2 }), {
      erros: [
        'pessoas: precisa de pelo menos uma pessoa',
        'auth.credencial: use "assinatura"',
        'auth.titular: precisa ser a pessoa de pessoas',
        'app.id: o número da App de envio (App ID), um inteiro positivo, sem aspas',
        'app.slug: o nome da App de envio no endereço (slug), com letras minúsculas, números e hífen',
        'branches.base: nome de branch inválido',
        'verificacao.comandos: de 1 a 10 comandos',
        'verificacao.teste: precisa ser um dos verificacao.comandos',
        'caminhos.editaveis: de 1 a 30 padrões',
        'ci.workflow: nome da CI com 1 a 100 caracteres, sem aspas nem quebra de linha',
        'ci.checks: de 1 a 10 nomes',
        'implementar_tamanhos: lista não vazia com P e/ou M',
      ],
      config: null,
    });
  });

  it('nunca lança: tipo errado (ou null) em todo campo vira erro, e nada recebe padrão em silêncio', () => {
    const esperado = [
      'pessoas: precisa de pelo menos uma pessoa',
      'auth: precisa ser um objeto',
      'app: precisa ser um objeto',
      'branches: precisa ser um objeto',
      'stack: precisa ser um objeto',
      'verificacao: precisa ser um objeto',
      'caminhos: precisa ser um objeto',
      'ci: precisa ser um objeto',
      'modelos: precisa ser um objeto',
      'rodadas_perguntas: inteiro de 1 a 5',
      'implementar_tamanhos: lista não vazia com P e/ou M',
      'especialistas: lista (pode ser vazia) com ux, front-web, back-end, seguranca, arquiteto',
      'comandos: precisa ser um objeto',
      'aviso: precisa ser um objeto',
    ];
    for (const valor of ['x', null, 7]) {
      const bruto = Object.fromEntries(ORDEM_DAS_CHAVES.map((chave) => [chave, chave === 'versao' ? 2 : valor]));
      assert.deepEqual(validarConfig(bruto), { erros: esperado, config: null }, String(valor));
    }
  });
});

describe('config v2 · chaves desconhecidas', () => {
  it('chave desconhecida na raiz e em cada nível', () => {
    assert.deepEqual(errosCom('extra', 1), ['chave desconhecida: "extra"']);
    for (const bloco of ['auth', 'app', 'branches', 'stack', 'verificacao', 'caminhos', 'ci', 'modelos', 'comandos', 'aviso']) {
      assert.deepEqual(errosCom(`${bloco}.extra`, 1), [`chave desconhecida: "${bloco}.extra"`], bloco);
    }
    assert.deepEqual(errosCom('pessoas.pessoa-a.nome', 'x'), ['chave desconhecida: "pessoas.pessoa-a.nome"']);
  });

  it('as chaves que mudaram ou saíram têm dica; limites tem a sua frase', () => {
    assert.deepEqual(errosCom('max_rodadas_perguntas', 2), [
      'chave desconhecida: "max_rodadas_perguntas" (max_rodadas_perguntas virou rodadas_perguntas)',
    ]);
    assert.deepEqual(errosCom('branch_base', 'trunk'), ['chave desconhecida: "branch_base" (branch_base virou branches.base)']);
    assert.deepEqual(errosCom('branches.prefixos', { feature: 'feature/', fix: 'fix/' }), [
      'chave desconhecida: "branches.prefixos" (branches.prefixos saiu: as branches da esteira são sempre esteira/<n>-<slug>)',
    ]);
    assert.deepEqual(errosCom('limites', { turnos: 10 }), ['limites chega na v0.2']);
  });

  it('"__proto__" e "constructor" vindos do JSON são chaves desconhecidas', () => {
    const bruto = JSON.parse(JSON.stringify(CONFIG).replace(/^\{/, '{"__proto__":{"versao":1},"constructor":1,'));
    assert.ok(Object.hasOwn(bruto, '__proto__'));
    assert.deepEqual(validarConfig(bruto), {
      erros: ['chave desconhecida: "__proto__"', 'chave desconhecida: "constructor"'],
      config: null,
    });
  });
});

describe('config v2 · app (a App de envio)', () => {
  const ERRO_ID = 'app.id: o número da App de envio (App ID), um inteiro positivo, sem aspas';
  const ERRO_SLUG = 'app.slug: o nome da App de envio no endereço (slug), com letras minúsculas, números e hífen';

  it('número inteiro positivo e slug no formato do GitHub passam e saem como vieram', () => {
    for (const [id, slug] of [[1, 'a'], [123456, 'minha-app'], [Number.MAX_SAFE_INTEGER, 'a1--b2'], [7, 'x'.repeat(34)]]) {
      const { erros, config } = validarConfig(variar('app', { id, slug }));
      assert.deepEqual(erros, [], `${id} ${slug}`);
      assert.deepEqual(config.app, { id, slug });
      assert.ok(REGEX_APP_SLUG.test(slug), slug);
    }
  });

  it('número que não é um inteiro positivo de JSON é erro (zero, negativo, fração, texto, null, booleano, grande demais)', () => {
    for (const id of [0, -1, 1.5, '123', null, true, Number.MAX_SAFE_INTEGER + 1, Number.NaN, [1], {}]) {
      assert.deepEqual(errosCom('app.id', id), [ERRO_ID], String(id));
    }
  });

  it('slug fora do formato é erro: maiúscula, hífen na ponta, sublinhado, espaço, vazio, longo demais ou outro tipo', () => {
    for (const slug of ['Minha-app', '-app', 'app-', 'minha_app', 'minha app', ' app', '', 'x'.repeat(35), 'app\n', 7, null]) {
      assert.deepEqual(errosCom('app.slug', slug), [ERRO_SLUG], JSON.stringify(slug));
    }
  });

  it('o bot do GITHUB_TOKEN, o do Dependabot e o app do Claude nunca são a App de envio', () => {
    assert.deepEqual([...SLUGS_RECUSADOS], ['github-actions', 'dependabot', 'claude']);
    assert.ok(Object.isFrozen(SLUGS_RECUSADOS));
    for (const slug of SLUGS_RECUSADOS) {
      assert.deepEqual(errosCom('app.slug', slug), [
        `app.slug: "${slug}" não é a App de envio; use a App que você criou para a esteira`,
      ], slug);
    }
  });

  it('sem app ou com app vazio, os dois erros; app que não é objeto; chave a mais', () => {
    assert.deepEqual(errosCom('app', undefined), [ERRO_ID, ERRO_SLUG]);
    assert.deepEqual(errosCom('app', {}), [ERRO_ID, ERRO_SLUG]);
    for (const valor of [null, 'app-exemplo', 7, [1]]) {
      assert.deepEqual(errosCom('app', valor), ['app: precisa ser um objeto'], JSON.stringify(valor));
    }
    assert.deepEqual(errosCom('app.dono', 'x'), ['chave desconhecida: "app.dono"']);
  });
});

describe('config v2 · pessoas e auth', () => {
  const PODE = { pode: ['pedir'] };

  it('pessoas vazio, lista, texto ou null', () => {
    for (const valor of [{}, [], 'pessoa-a', null, undefined]) {
      assert.deepEqual(errosCom('pessoas', valor), ['pessoas: precisa de pelo menos uma pessoa'], JSON.stringify(valor));
    }
  });

  it('equipe, login inválido e login repetido (maiúsculas não contam)', () => {
    assert.deepEqual(errosCom('pessoas', { '@org/time': PODE }), ['pessoas: "@org/time": equipes chegam com a versão de time']);
    assert.deepEqual(errosCom('pessoas', { 'org/time': PODE }), ['pessoas: "org/time": equipes chegam com a versão de time']);
    for (const login of ['pessoa_a', '-pessoa', 'pessoa a', 'p'.repeat(40), '']) {
      assert.deepEqual(errosCom('pessoas', { [login]: PODE }), [`pessoas: login inválido: ${citado(login)}`], login);
    }
    assert.deepEqual(errosCom('pessoas', { 'pessoa-a': PODE, 'Pessoa-A': PODE }), [
      'pessoas: login repetido (maiúsculas não contam): "Pessoa-A"',
      'pessoas: com a credencial "assinatura", só o titular entra em pessoas',
    ]);
  });

  it('pode: lista não vazia, só com pedir, responder e aprovar', () => {
    const regra = 'pessoas.pessoa-a.pode: lista não vazia com pedir, responder ou aprovar';
    assert.deepEqual(errosCom('pessoas.pessoa-a.pode', []), [regra]);
    assert.deepEqual(errosCom('pessoas.pessoa-a.pode', 'pedir'), [regra]);
    assert.deepEqual(errosCom('pessoas.pessoa-a', ['pedir']), [regra]);
    assert.deepEqual(errosCom('pessoas.pessoa-a.pode', ['pedir', 'deletar', 7]), [
      'pessoas.pessoa-a.pode: permissão desconhecida: "deletar"',
      'pessoas.pessoa-a.pode: permissão desconhecida: 7',
    ]);
  });

  it('assinatura com 2 pessoas e titular diferente da pessoa', () => {
    const duas = { 'pessoa-a': PODE, 'pessoa-b': { pode: ['responder'] } };
    assert.deepEqual(errosCom('pessoas', duas), ['pessoas: com a credencial "assinatura", só o titular entra em pessoas']);
    for (const titular of ['pessoa-b', undefined, '', 'pessoa a', 7]) {
      assert.deepEqual(errosCom('auth.titular', titular), ['auth.titular: precisa ser a pessoa de pessoas'], String(titular));
    }
  });

  it('o titular não diferencia maiúsculas e sai com a grafia de pessoas', () => {
    assert.equal(validarConfig(variar('auth.titular', 'PESSOA-A')).config.auth.titular, 'pessoa-a');
  });

  it('auth.credencial: api, oidc e outro valor, cada um com a sua frase', () => {
    assert.deepEqual(errosCom('auth.credencial', 'api'), ['auth.credencial: "api" chega na v0.2']);
    assert.deepEqual(errosCom('auth.credencial', 'oidc'), ['auth.credencial: "oidc" é reservado para a versão de time']);
    for (const valor of ['token', 'Assinatura', undefined, null]) {
      assert.deepEqual(errosCom('auth.credencial', valor), ['auth.credencial: use "assinatura"'], String(valor));
    }
  });
});

describe('config v2 · branches e stack', () => {
  it('branches.base inválida', () => {
    for (const base of ['', '-x', 'a..b', 'a b', 'a~b', 'a:b', 'x'.repeat(101), 7, undefined]) {
      assert.deepEqual(errosCom('branches.base', base), ['branches.base: nome de branch inválido'], String(base));
    }
  });

  it('a base não pode ser esteira nem ficar dentro de esteira/', () => {
    for (const base of ['esteira', 'esteira/x', 'Esteira/12-x', 'ESTEIRA']) {
      assert.deepEqual(errosCom('branches.base', base), ['branches.base: a base não pode ser uma branch da esteira'], base);
    }
    for (const base of ['esteira-x', 'trunk', 'release/2026', 'dev']) assert.deepEqual(errosCom('branches.base', base), [], base);
  });

  it('stack: python e go chegam na v0.2; node de "22" a "30", entre aspas; sem node, "22"', () => {
    assert.deepEqual(errosCom('stack.python', '3.12'), ['stack.python chega na v0.2']);
    assert.deepEqual(errosCom('stack.go', '1.22'), ['stack.go chega na v0.2']);
    for (const node of ['21', '31', 22, '22.1', 'v22', '', null]) {
      assert.deepEqual(errosCom('stack.node', node), ['stack.node: use a versão maior do Node, de "22" a "30", entre aspas'], String(node));
    }
    for (const node of ['22', '24', '30']) assert.equal(validarConfig(variar('stack.node', node)).config.stack.node, node);
    assert.deepEqual(validarConfig(variar('stack', {})).config.stack, { node: '22' });
  });
});

describe('config v2 · verificacao', () => {
  const comOutro = (comando) => errosCom('verificacao.comandos', ['make check', comando]);

  it('de 1 a 10 comandos', () => {
    const regra = 'verificacao.comandos: de 1 a 10 comandos';
    assert.deepEqual(errosCom('verificacao.comandos', []), [regra]);
    assert.deepEqual(errosCom('verificacao.comandos', ['make check', ...Array.from({ length: 10 }, (_, i) => `make alvo${i}`)]), [regra]);
    assert.deepEqual(errosCom('verificacao.comandos', 'make check'), [regra]);
    assert.deepEqual(errosCom('verificacao.comandos', ['make check', ...Array.from({ length: 9 }, (_, i) => `make alvo${i}`)]), []);
  });

  it('aspas, crase, $, ;, &, |, parênteses, vírgula e quebra de linha: caractere não permitido', () => {
    for (const ruim of ['make "x"', "make 'x'", 'make `x`', 'make $X', 'make;x', 'make & x', 'make | x', 'make (x)', 'make x,y',
      'make\nx', 'make\tx', ' make', '.make']) {
      assert.deepEqual(comOutro(ruim), [`verificacao.comandos: caractere não permitido em ${citado(ruim)}`], ruim);
    }
    assert.deepEqual(comOutro(7), ['verificacao.comandos: caractere não permitido em 7']);
    const longo = `make ${'x'.repeat(96)}`;
    assert.deepEqual(comOutro(longo), [`verificacao.comandos: comando com mais de 100 caracteres: ${citado(longo)}`]);
  });

  it('1ª palavra de rede, git e gh, sudo, npx, bunx, pnpx e corepack, ou um embrulho que roda outro comando, não abre um comando', () => {
    assert.deepEqual(PRIMEIRAS_PALAVRAS_PROIBIDAS, [
      'git', 'gh', 'curl', 'wget', 'sudo', 'sh', 'bash', 'env', 'npx', 'bunx', 'pnpx', 'corepack',
      'command', 'exec', 'eval', 'builtin', 'xargs', 'timeout', 'time', 'nice', 'nohup', 'stdbuf', 'setsid', 'doas', 'su',
      'busybox',
    ]);
    for (const palavra of PRIMEIRAS_PALAVRAS_PROIBIDAS) {
      assert.deepEqual(comOutro(`${palavra} x`), [`verificacao.comandos: "${palavra}" não pode abrir um comando de verificação`], palavra);
    }
    for (const [comando, palavra] of [['timeout 60 git push', 'timeout'], ['xargs *', 'xargs'], ['FOO=1 ferramentas/Nice git', 'ferramentas/Nice']]) {
      assert.deepEqual(comOutro(comando), [`verificacao.comandos: "${palavra}" não pode abrir um comando de verificação`], comando);
    }
  });

  it('npm, pnpm, yarn e bun: nenhuma palavra é um subcomando que baixa ou roda outro programa, nem apelido dele', () => {
    assert.deepEqual(DUAS_PALAVRAS_PROIBIDAS, [
      'npm exec', 'npm x', 'npm explore', 'npm init', 'npm create',
      'pnpm dlx', 'pnpm exec', 'pnpm create',
      'yarn dlx', 'yarn exec', 'yarn create',
      'bun x', 'bun exec', 'bun create',
    ]);
    // O deref do npm 10 e 11: prefixo único e apelidos.
    assert.deepEqual(APELIDOS_DO_NPM, {
      exe: 'exec', explo: 'explore', explor: 'explore', ini: 'init', inn: 'init', inni: 'init', innit: 'init',
      cr: 'create', cre: 'create', crea: 'create', creat: 'create',
    });
    // Com a saída: um script do package.json (que serve também para o argumento que só coincide com a palavra).
    const motivo = (qual) => `${qual} baixa ou roda outro programa; essa palavra não vale em lugar nenhum do comando, nem como argumento. Ponha o comando num script do package.json e use "${/"(\w+) \w+"/.exec(qual)[1]} run <script>"`;
    for (const [comando, trecho, qual] of [
      ['bun x vitest', 'bun x', '"bun x"'], ['npm exec jest', 'npm exec', '"npm exec"'], ['npm x jest', 'npm x', '"npm x"'],
      ['pnpm dlx jest', 'pnpm dlx', '"pnpm dlx"'], ['yarn dlx jest', 'yarn dlx', '"yarn dlx"'],
      // A mesma normalização da 1ª palavra (caixa, pasta e atribuições).
      ['NPM Exec jest', 'NPM Exec', '"npm exec"'], ['ferramentas/npm x jest', 'ferramentas/npm x', '"npm x"'],
      ['FOO=1 bun x vitest', 'bun x', '"bun x"'],
      // Os outros que baixam ou rodam um programa.
      ['pnpm exec jest', 'pnpm exec', '"pnpm exec"'], ['yarn exec *', 'yarn exec', '"yarn exec"'], ['bun exec x', 'bun exec', '"bun exec"'],
      ['npm explore x', 'npm explore', '"npm explore"'], ['npm init vite', 'npm init', '"npm init"'],
      ['npm create vite', 'npm create', '"npm create"'], ['pnpm create vite', 'pnpm create', '"pnpm create"'],
      ['yarn create vite', 'yarn create', '"yarn create"'], ['bun create vite', 'bun create', '"bun create"'],
      // Em qualquer lugar: uma opção com valor e o "--" empurram o subcomando para a frente.
      ['npm --yes exec jest', 'npm --yes exec', '"npm exec"'], ['npm --prefix foo exec jest', 'npm --prefix foo exec', '"npm exec"'],
      ['npm -w foo exec *', 'npm -w foo exec', '"npm exec"'], ['pnpm -C . dlx jest', 'pnpm -C . dlx', '"pnpm dlx"'],
      ['bun --cwd . x vitest', 'bun --cwd . x', '"bun x"'], ['npm -- exec jest', 'npm -- exec', '"npm exec"'],
      ['npm --yes -- exec jest', 'npm --yes -- exec', '"npm exec"'], ['pnpm -- dlx jest', 'pnpm -- dlx', '"pnpm dlx"'],
      ['npm --prefix web -- exec jest', 'npm --prefix web -- exec', '"npm exec"'],
      ['npm run test -- exec *', 'npm run test -- exec', '"npm exec"'], ['npm test -- -t create', 'npm test -- -t create', '"npm create"'],
      // Os apelidos do npm, em qualquer caixa.
      ['npm exe -- *', 'npm exe', '"exe", que é o "npm exec",'], ['npm exe prettier --check .', 'npm exe', '"exe", que é o "npm exec",'],
      ['NPM EXE -- *', 'NPM EXE', '"exe", que é o "npm exec",'], ['npm cr vite', 'npm cr', '"cr", que é o "npm create",'],
      ['npm creat vite', 'npm creat', '"creat", que é o "npm create",'], ['npm ini', 'npm ini', '"ini", que é o "npm init",'],
      ['npm innit', 'npm innit', '"innit", que é o "npm init",'], ['npm explo x ls', 'npm explo', '"explo", que é o "npm explore",'],
      ['npm --yes -- explor x ls', 'npm --yes -- explor', '"explor", que é o "npm explore",'],
    ]) {
      assert.deepEqual(comOutro(comando), [`verificacao.comandos: "${trecho}" não pode abrir um comando de verificação (${motivo(qual)})`], comando);
    }
    // Os apelidos são só do npm.
    for (const comando of ['pnpm cr', 'yarn exe', 'bun ini']) assert.deepEqual(comOutro(comando), [], comando);
  });

  it('npm, pnpm, yarn e bun: o * só vale depois de um "--" que vem logo depois do script, sem opção antes', () => {
    const erro = (trecho, motivo) => [`verificacao.comandos: "${trecho}" não pode abrir um comando de verificação (${motivo})`];
    const semSeparador = (programa) => `com ${programa}, o * só vale depois de um "--" que vem logo depois do script, como em "${programa} test -- *"`;
    for (const [comando, trecho, programa] of [
      ['npm *', 'npm *', 'npm'], ['pnpm *', 'pnpm *', 'pnpm'], ['yarn *', 'yarn *', 'yarn'], ['bun *', 'bun *', 'bun'],
      ['npm e* jest', 'npm e*', 'npm'], ['pnpm --filter * test', 'pnpm --filter *', 'pnpm'],
      ['npm --workspace foo *', 'npm --workspace foo *', 'npm'], ['npm run *', 'npm run *', 'npm'],
      ['yarn test *', 'yarn test *', 'yarn'], ['npm run t* -- a', 'npm run t*', 'npm'],
    ]) {
      assert.deepEqual(comOutro(comando), erro(trecho, semSeparador(programa)), comando);
    }
    // Sem script antes do "--", o * vira o subcomando.
    for (const [comando, programa] of [['npm -- *', 'npm'], ['pnpm -- *', 'pnpm']]) {
      assert.deepEqual(comOutro(comando), erro(comando, `falta o script antes do "--", como em "${programa} test -- *"`), comando);
    }
    // Com uma opção antes do "--", ela pode levar valor e trocar o subcomando.
    for (const [comando, opcao, programa] of [
      ['npm --prefix web -- *', '--prefix', 'npm'], ['npm --silent test -- *', '--silent', 'npm'],
      ['pnpm --filter @acme/api test -- *', '--filter', 'pnpm'], ['npm test -w api -- *', '-w', 'npm'],
    ]) {
      const motivo = `com a opção "${opcao}" antes do "--", o * não vale (a opção pode levar um valor e trocar o subcomando); ponha a opção num script do package.json e use "${programa} run <script> -- *"`;
      assert.deepEqual(comOutro(comando), erro(comando, motivo), comando);
    }
    // Depois de "run" sem o nome do script, o * viraria o script (qualquer um, também o "env" do npm). No npm, também os
    // apelidos (rum, urn, e o "ur", abreviação do urn), as abreviações de run-script e as formas em camelCase, que o
    // npm troca por "-" e a minúscula (runScript, runS... runScrip); no pnpm, o run-script.
    for (const [comando, run, programa] of [
      ['npm run -- *', 'run', 'npm'], ['npm run-script -- *', 'run-script', 'npm'], ['npm rum -- *', 'rum', 'npm'],
      ['npm urn -- *', 'urn', 'npm'], ['npm run-s -- *', 'run-s', 'npm'], ['npm run- -- *', 'run-', 'npm'],
      ['npm runScript -- *', 'runScript', 'npm'], ['pnpm run-script -- *', 'run-script', 'pnpm'], ['npm ur -- *', 'ur', 'npm'],
      ['npm runS -- *', 'runS', 'npm'], ['npm runSc -- *', 'runSc', 'npm'], ['npm runScr -- *', 'runScr', 'npm'],
      ['npm runScri -- *', 'runScri', 'npm'], ['npm runScrip -- *', 'runScrip', 'npm'], ['yarn RUN -- *', 'RUN', 'yarn'],
      ['pnpm Run-Script -- *', 'Run-Script', 'pnpm'], ['bun Run -- *', 'Run', 'bun'],
      ['pnpm run -- *', 'run', 'pnpm'], ['yarn run -- *', 'run', 'yarn'], ['bun run -- *', 'run', 'bun'], ['NPM RUN -- *', 'RUN', 'npm'],
    ]) {
      // O exemplo usa "run" em minúsculas, que todo gerenciador roda ("npm RUN" o npm não conhece).
      const motivo = `falta o nome do script entre "${run}" e o "--", como em "${programa} run test -- *"`;
      assert.deepEqual(comOutro(comando), erro(comando, motivo), comando);
      assert.deepEqual(comOutro(`${programa} run test -- *`), [], `o exemplo de ${comando} passa`);
    }
    // Todo gerenciador de DUAS_PALAVRAS_PROIBIDAS tem a regra do run sem script (a lista do run é à parte).
    for (const programa of new Set(DUAS_PALAVRAS_PROIBIDAS.map((forma) => forma.split(' ')[0]))) {
      const comando = `${programa} run -- *`;
      assert.deepEqual(comOutro(comando), erro(comando, `falta o nome do script entre "run" e o "--", como em "${programa} run test -- *"`), comando);
    }
    // No yarn, no pnpm e no bun, "run-e2e", "rum" e "urn" são nomes de script (no yarn e no bun, também "run-script");
    // no npm, "run-e2e" não é comando (o npm para com erro).
    for (const comando of ['npm test', 'npm run lint', 'pnpm test', 'yarn test', 'bun test', 'make check', 'node --test',
      'npm --silent test', 'npm test -- *', 'npm t -- *', 'npm run test -- *', 'npm run lint:ci -- *', 'pnpm run test -- *',
      'yarn test -- --watch=false *', 'bun test -- *', 'pnpm -r test', 'npm', 'pnpm --filter web test',
      'yarn workspaces foreach run test', 'npm run build -- --init', 'yarn run-e2e -- *', 'pnpm run-tests -- *',
      'bun run-tests -- *', 'yarn rum -- *', 'yarn urn -- *', 'pnpm urn -- *', 'npm run-e2e -- *', 'yarn run-script -- *',
      'bun run-script -- *']) {
      assert.deepEqual(comOutro(comando), [], comando);
    }
  });

  it('nenhum * no valor de uma variável da frente: na regra Bash(...), ele casaria outro comando', () => {
    const motivo = 'um * no valor da variável casa qualquer coisa, também outro comando; dê um valor exato';
    for (const [comando, atribuicao] of [
      ['X=* npm test', 'X=*'], ['NODE_OPTIONS=* npm test', 'NODE_OPTIONS=*'], ['A=1 B=* pnpm test', 'B=*'],
      ['CI=* make check', 'CI=*'], ['X=a*b yarn test', 'X=a*b'], ['X+=* npm test', 'X+=*'], ['foo=* npm test', 'foo=*'],
      // Só atribuições: todas são conferidas como atribuição.
      ['X=*', 'X=*'], ['A=1 B=*', 'B=*'], ['A=* B=1', 'A=*'],
    ]) {
      assert.deepEqual(comOutro(comando), [`verificacao.comandos: "${atribuicao}" não pode abrir um comando de verificação (${motivo})`], comando);
    }
    for (const comando of ['CI=1 npm test', 'FOO=bar make check', 'NODE_ENV=test npm run test -- *']) {
      assert.deepEqual(comOutro(comando), [], comando);
    }
  });

  it('nem em outra caixa, nem depois de uma pasta, nem depois de atribuições, nem com curinga no programa', () => {
    // Atribuição em minúsculas e com "+=" (o bash aceita as duas na frente de um comando) também é pulada.
    for (const [comando, palavra] of [['GIT status', 'GIT'], ['ferramentas/git status', 'ferramentas/git'],
      ['FOO=1 BAR=2 git push', 'git'], ['g*t push', 'g*t'], ['Bash -c x', 'Bash'], ['foo=1 npx cowsay', 'npx'],
      ['X+=1 npx cowsay', 'npx'], ['X+=1 git push', 'git']]) {
      assert.deepEqual(comOutro(comando), [`verificacao.comandos: "${palavra}" não pode abrir um comando de verificação`], comando);
    }
    for (const comando of ['make git', 'github-lint x', 'node --test *', 'shellcheck x.sh', 'gitleaks detect']) {
      assert.deepEqual(comOutro(comando), [], comando);
    }
  });

  it('teste precisa ser um dos comandos', () => {
    for (const teste of ['make outro', 'make  check', undefined, 7]) {
      assert.deepEqual(errosCom('verificacao.teste', teste), ['verificacao.teste: precisa ser um dos verificacao.comandos'], String(teste));
    }
  });
});

describe('config v2 · caminhos', () => {
  it('* e ** (e o que só tem * e /) liberam o repositório inteiro', () => {
    for (const padrao of ['*', '**', '**/*', '*/**', '**/']) {
      const esperado = `caminhos.editaveis: ${citado(padrao)} libera o repositório inteiro`;
      assert.deepEqual(errosCom('caminhos.editaveis', [padrao]), [esperado], padrao);
    }
  });

  it('absoluto, com "..", com parte vazia ou ".", ou caractere fora da lista: padrão inválido', () => {
    for (const padrao of ['/abs', '../x', 'a/../b', 'a..b', './x', 'a//b', 'a/./b', '.', 'a b', 'a\\b', '', 'x'.repeat(201), 7]) {
      const esperado = `caminhos.editaveis: padrão inválido: ${citado(padrao)}`;
      assert.deepEqual(errosCom('caminhos.editaveis', [padrao]), [esperado], String(padrao));
    }
    assert.deepEqual(errosCom('caminhos.protegidos', ['/abs']), ['caminhos.protegidos: padrão inválido: "/abs"']);
  });

  it('** só como pasta inteira, nos editáveis e nos protegidos', () => {
    for (const padrao of ['a**b', 'lib/**.js', '***', 'lib/a**']) {
      const esperado = `caminhos.editaveis: use ** só como pasta inteira (ex.: lib/**): ${citado(padrao)}`;
      assert.deepEqual(errosCom('caminhos.editaveis', [padrao]), [esperado], padrao);
    }
    assert.deepEqual(errosCom('caminhos.protegidos', ['x**']), ['caminhos.protegidos: use ** só como pasta inteira (ex.: lib/**): "x**"']);
  });

  it('de 1 a 30 editáveis e até 30 protegidos', () => {
    const lista = (n, molde) => Array.from({ length: n }, (_, i) => molde(i));
    assert.deepEqual(errosCom('caminhos.editaveis', lista(31, (i) => `lib${i}/**`)), ['caminhos.editaveis: de 1 a 30 padrões']);
    assert.deepEqual(errosCom('caminhos.editaveis', []), ['caminhos.editaveis: de 1 a 30 padrões']);
    assert.deepEqual(errosCom('caminhos.editaveis', 'lib/**'), ['caminhos.editaveis: de 1 a 30 padrões']);
    assert.deepEqual(errosCom('caminhos.editaveis', lista(30, (i) => `lib${i}/**`)), []);
    assert.deepEqual(errosCom('caminhos.protegidos', lista(31, (i) => `extra${i}.json`)), ['caminhos.protegidos: até 30 padrões']);
    assert.deepEqual(errosCom('caminhos.protegidos', 'package.json'), ['caminhos.protegidos: até 30 padrões']);
    assert.deepEqual(errosCom('caminhos.protegidos', lista(30, (i) => `extra${i}.json`)), []);
  });

  it('terminado em "/" vale a pasta inteira; sem protegidos, a lista sai vazia', () => {
    const { erros, config } = validarConfig(variar('caminhos', { editaveis: ['lib/'], protegidos: ['dados/'] }));
    assert.deepEqual(erros, []);
    assert.deepEqual(config.caminhos, { editaveis: ['lib/'], protegidos: ['dados/'] });
    assert.deepEqual(validarConfig(variar('caminhos.protegidos', undefined)).config.caminhos.protegidos, []);
  });
});

describe('config v2 · sobreposição de editável com protegido', () => {
  const cai = (padrao, protegido) => `caminhos.editaveis: ${citado(padrao)} cai no caminho protegido ${citado(protegido)}`;

  it('editável que cai num protegido fixo é recusado, com o protegido na mensagem', () => {
    for (const [padrao, protegido] of [
      ['.github/**', '.github/'],
      ['.github/workflows/**', '.github/'],
      ['.claude/**', '.claude/'],
      ['x/.claude/**', '.claude/'],
      ['docs/CLAUDE.md', 'CLAUDE.md'],
      ['Claude.md', 'CLAUDE.md'],
      ['*.md', 'CLAUDE.md'],
      ['.git*', '.github/'],
      ['*.json', '.mcp.json'],
      ['CODEOWNERS', 'CODEOWNERS'],
      ['docs/**', 'docs/CODEOWNERS'],
      ['**/AGENTS.md', 'AGENTS.md'],
      ['.husky/', '.husky/'],
    ]) {
      assert.deepEqual(errosCom('caminhos.editaveis', ['lib/**', padrao]), [cai(padrao, protegido)], padrao);
    }
  });

  it('editável igual a um extra, ou com um extra dentro, é recusado', () => {
    for (const [editavel, extra] of [
      ['lib/**', 'lib/**'],
      ['lib/**', 'lib/segredo.js'],
      ['Lib/**', 'lib/x.js'],
      ['test/**', 'test/isolamento.test.mjs'],
      ['README.md', '*.md'],
      ['dados', 'dados/'],
      ['package.json', 'package.json'],
      ['config/*.js', 'config/**'],
      ['lib/**', 'lib/**/*.snap'],
    ]) {
      const erros = errosCom('caminhos', { editaveis: [editavel], protegidos: [extra] });
      assert.deepEqual(erros, [cai(editavel, extra)], `${editavel} × ${extra}`);
    }
  });

  it('o que não cai em protegido passa', () => {
    for (const [editaveis, protegidos] of [
      [['src/**'], []],
      [['lib/**', 'README.md'], ['package.json']],
      [['test/app/**'], ['test/isolamento.test.mjs']],
      [['lib/**'], ['**/*.lock']],
      [['lib/*.css'], ['lib/gerado.js']],
      [['**/*.test.mjs', '*.js', 'docs/guia/**', 'lib/'], []],
    ]) {
      assert.deepEqual(errosCom('caminhos', { editaveis, protegidos }), [], editaveis.join(', '));
    }
  });

  it('sobreposicaoComProtegido devolve o protegido, ou null', () => {
    assert.equal(sobreposicaoComProtegido('.github/**', []), '.github/');
    assert.equal(sobreposicaoComProtegido('lib/CLAUDE.local.md', []), 'CLAUDE.local.md');
    assert.equal(sobreposicaoComProtegido('lib/**', ['lib/a.js']), 'lib/a.js');
    assert.equal(sobreposicaoComProtegido('lib/**', ['package.json']), null);
  });
});

describe('config v2 · ci e modelos', () => {
  it('ci.workflow: de 1 a 100 caracteres, sem aspas, quebra de linha, invisível ou espaço nas pontas', () => {
    const regra = 'ci.workflow: nome da CI com 1 a 100 caracteres, sem aspas nem quebra de linha';
    for (const workflow of ['Che"cagem', "Che'cagem", 'Che\ncagem', 'Che\rcagem', '', 'x'.repeat(101), ' Checagem', 'Checagem ',
      `Checagem${String.fromCodePoint(0x202e)}`, 7, undefined]) {
      assert.deepEqual(errosCom('ci.workflow', workflow), [regra], JSON.stringify(workflow));
    }
    assert.deepEqual(errosCom('ci.workflow', 'Verificação · push'), []);
  });

  it('ci.checks: de 1 a 10 nomes, sem aspas nem vírgula, e com esteira-pin', () => {
    assert.deepEqual(errosCom('ci.checks', []), ['ci.checks: de 1 a 10 nomes']);
    const onze = ['esteira-pin', ...Array.from({ length: 10 }, (_, i) => `check-${i}`)];
    assert.deepEqual(errosCom('ci.checks', onze), ['ci.checks: de 1 a 10 nomes']);
    assert.deepEqual(errosCom('ci.checks', 'esteira-pin'), ['ci.checks: de 1 a 10 nomes']);
    assert.deepEqual(errosCom('ci.checks', ['unidade,lint', 'esteira-pin']), ['ci.checks: nome inválido: "unidade,lint"']);
    assert.deepEqual(errosCom('ci.checks', ['uni"dade', 'esteira-pin']), [`ci.checks: nome inválido: ${citado('uni"dade')}`]);
    assert.deepEqual(errosCom('ci.checks', ['unidade', 'lint']), ['ci.checks: falta "esteira-pin"']);
    assert.deepEqual(errosCom('ci.checks', ['Esteira-Pin']), ['ci.checks: falta "esteira-pin"']);
  });

  it('modelos: haiku, sonnet, opus ou um id claude-...; gpt-4 e claude-x recusados', () => {
    assert.deepEqual(errosCom('modelos.triagem', 'gpt-4'), ['modelos.triagem: modelo inválido: "gpt-4"']);
    assert.deepEqual(errosCom('modelos.obra', 'claude-x'), ['modelos.obra: modelo inválido: "claude-x"']);
    assert.deepEqual(errosCom('modelos.obra', 'Opus'), ['modelos.obra: modelo inválido: "Opus"']);
    assert.deepEqual(errosCom('modelos.obra', null), ['modelos.obra: modelo inválido: null']);
    const { erros, config } = validarConfig(variar('modelos', { triagem: 'claude-opus-5-5', obra: 'claude-opus-5-5' }));
    assert.deepEqual(erros, []);
    assert.deepEqual(config.modelos, { triagem: 'claude-opus-5-5', obra: 'claude-opus-5-5' });
  });
});

describe('config v2 · rodadas, tamanhos e especialistas', () => {
  it('rodadas_perguntas: inteiro de 1 a 5', () => {
    for (const rodadas of [0, 6, 2.5, '2', null, -1]) {
      assert.deepEqual(errosCom('rodadas_perguntas', rodadas), ['rodadas_perguntas: inteiro de 1 a 5'], String(rodadas));
    }
    for (const rodadas of [1, 5]) assert.equal(validarConfig(variar('rodadas_perguntas', rodadas)).config.rodadas_perguntas, rodadas);
  });

  it('implementar_tamanhos: lista não vazia com P e M; G nunca', () => {
    const regra = 'implementar_tamanhos: lista não vazia com P e/ou M';
    const nuncaG = 'implementar_tamanhos: G nunca é implementado direto (a esteira divide em partes)';
    assert.deepEqual(errosCom('implementar_tamanhos', []), [regra]);
    assert.deepEqual(errosCom('implementar_tamanhos', ['G']), [nuncaG]);
    assert.deepEqual(errosCom('implementar_tamanhos', ['X']), [regra]);
    assert.deepEqual(errosCom('implementar_tamanhos', ['P', 'G', 'p']), [nuncaG, regra]);
    assert.deepEqual(errosCom('implementar_tamanhos', 'P'), [regra]);
  });

  it('especialistas: subconjunto dos 5 de schemas.mjs; pode ser vazio', () => {
    assert.deepEqual(errosCom('especialistas', ['ux', 'designer']), ['especialistas: desconhecido: "designer"']);
    assert.deepEqual(errosCom('especialistas', 'ux'), [
      'especialistas: lista (pode ser vazia) com ux, front-web, back-end, seguranca, arquiteto',
    ]);
    assert.deepEqual(validarConfig(variar('especialistas', [])).config.especialistas, []);
  });
});

describe('config v2 · comandos', () => {
  it('sem @claude, em qualquer caixa', () => {
    assert.deepEqual(errosCom('comandos.aprovar', ['aprovado', '@claude aprova']), [
      'comandos.aprovar: "@claude aprova" não pode ter @claude',
    ]);
    assert.deepEqual(errosCom('comandos.tentar_de_novo', ['de novo @Claude']), [
      'comandos.tentar_de_novo: "de novo @Claude" não pode ter @claude',
    ]);
  });

  it('de 1 a 10 frases de até 40 caracteres', () => {
    const regra = 'comandos.aprovar: de 1 a 10 frases de até 40 caracteres';
    assert.deepEqual(errosCom('comandos.aprovar', ['a'.repeat(41)]), [regra]);
    assert.deepEqual(errosCom('comandos.aprovar', Array.from({ length: 11 }, (_, i) => `ok ${i}`)), [regra]);
    assert.deepEqual(errosCom('comandos.aprovar', []), [regra]);
    assert.deepEqual(errosCom('comandos.aprovar', [7]), [regra]);
    assert.deepEqual(errosCom('comandos.aprovar', 'aprovado'), [regra]);
    assert.deepEqual(errosCom('comandos.aprovar', ['ã'.repeat(40)]), []);
  });

  it('frase que fica vazia depois de normalizada', () => {
    assert.deepEqual(errosCom('comandos.aprovar', ['!!!']), ['comandos.aprovar: "!!!" fica vazio depois de normalizado']);
    assert.deepEqual(errosCom('comandos.tentar_de_novo', ['<!-- x -->']), [
      'comandos.tentar_de_novo: "<!-- x -->" fica vazio depois de normalizado',
    ]);
  });
});

describe('config v2 · aviso', () => {
  it('aviso.canal: telegram, webhook ou nenhum; sem canal, nenhum', () => {
    for (const canal of ['telegram', 'webhook', 'nenhum']) {
      const { erros, config } = validarConfig(variar('aviso.canal', canal));
      assert.deepEqual(erros, [], canal);
      assert.equal(config.aviso.canal, canal);
    }
    for (const canal of ['sms', 'Telegram', '', null, 1]) {
      assert.deepEqual(errosCom('aviso.canal', canal), ['aviso.canal: use "telegram", "webhook" ou "nenhum"'], String(canal));
    }
    assert.equal(validarConfig(variar('aviso.canal', undefined)).config.aviso.canal, 'nenhum');
  });

  it('aviso.origens: chave em minúsculas, números e hífen, até 30; rótulo de 1 a 40 caracteres numa linha; até 10', () => {
    for (const chave of ['Chat', 'a_b', 'c'.repeat(31), '', 'a b']) {
      assert.deepEqual(errosCom('aviso.origens', { [chave]: 'pelo chat' }), [`aviso.origens: chave inválida: ${citado(chave)}`], chave);
    }
    const rotuloRuim = 'aviso.origens.chat: rótulo de 1 a 40 caracteres numa linha só';
    for (const rotulo of ['r'.repeat(41), 'pelo\nchat', 'pelo\tchat', '', '   ', 7, null, `pelo${String.fromCodePoint(0x2028)}chat`]) {
      assert.deepEqual(errosCom('aviso.origens', { chat: rotulo }), [rotuloRuim], JSON.stringify(rotulo));
    }
    const onze = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`origem-${i}`, 'x']));
    assert.deepEqual(errosCom('aviso.origens', onze), ['aviso.origens: até 10 origens']);
    assert.deepEqual(errosCom('aviso.origens', ['chat']), ['aviso.origens: precisa ser um objeto']);
    assert.deepEqual(errosCom('aviso.origens', { 'chat-2': 'r'.repeat(40) }), []);
  });

  it('"constructor" é uma chave de origem válida e sai como chave própria (quem lê usa Object.hasOwn)', () => {
    const { erros, config } = validarConfig(variar('aviso.origens', { constructor: 'pelo app' }));
    assert.deepEqual(erros, []);
    assert.ok(Object.hasOwn(config.aviso.origens, 'constructor'));
    assert.equal(config.aviso.origens.constructor, 'pelo app');
  });
});

describe('config v2 · o que as mensagens mostram', () => {
  it('nenhuma mensagem ecoa mais de 60 caracteres do valor do usuário', () => {
    const longo = 'q'.repeat(300);
    const curto = longo.slice(0, 150);
    const casos = [
      variar(longo, 1),
      variar(`auth.${longo}`, 1),
      variar('pessoas', { [longo]: { pode: ['pedir'] } }),
      variar('pessoas', { [`@${longo}`]: { pode: ['pedir'] } }),
      variar('pessoas.pessoa-a.pode', [longo]),
      variar('verificacao.comandos', ['make check', longo]),
      variar('verificacao.comandos', ['make check', `FOO=1 g*${longo.slice(0, 90)}`]),
      variar('verificacao.comandos', ['make check', `npm -${longo.slice(0, 90)}*`]),
      variar('caminhos.editaveis', [longo]),
      variar('caminhos.editaveis', [`${curto}**`]),
      variar('caminhos', { editaveis: [`${curto}/**`], protegidos: [`${curto}/x`] }),
      variar('caminhos.protegidos', [longo]),
      variar('ci.checks', [longo, 'esteira-pin']),
      variar('modelos.obra', longo),
      variar('especialistas', [longo]),
      variar('aviso.origens', { [longo]: 'x' }),
    ];
    for (const bruto of casos) {
      const { erros } = validarConfig(bruto);
      assert.ok(erros.length > 0);
      for (const erro of erros) assert.ok(!erro.includes('q'.repeat(61)), erro);
    }
  });

  it('caractere invisível ou de direção do texto sai escapado na mensagem', () => {
    const inverte = String.fromCodePoint(0x202e);
    const [erro] = errosCom('especialistas', [`ux${inverte}`]);
    assert.equal(erro, 'especialistas: desconhecido: "ux\\u202e"');
    assert.ok(!erro.includes(inverte));
  });
});

describe('lerConfig', () => {
  it('sem ESTEIRA_CONFIG lança e não lê o arquivo, mesmo com .esteira/config.json no diretório', () => {
    const pasta = mkdtempSync(join(tmpdir(), 'esteira-config-'));
    mkdirSync(join(pasta, '.esteira'), { recursive: true });
    writeFileSync(join(pasta, ARQUIVO_CONFIG), JSON.stringify(CONFIG));
    const antes = process.cwd();
    process.chdir(pasta);
    try {
      assert.deepEqual(lerConfigDoArquivo(), CONFIG, 'o arquivo do diretório é um config válido');
      for (const env of [{}, { ESTEIRA_CONFIG: '' }, { ESTEIRA_CONFIG: ' \n ' }]) {
        assert.throws(() => lerConfig(env), { message: 'ESTEIRA_CONFIG vazio: este passo precisa da saída config do decidir' });
      }
    } finally {
      process.chdir(antes);
    }
  });

  it('ESTEIRA_CONFIG que não é JSON lança; config inválida lança ErroDeConfig com a lista', () => {
    assert.throws(() => lerConfig({ ESTEIRA_CONFIG: '{nao' }), { message: 'ESTEIRA_CONFIG não é JSON válido' });
    assert.throws(() => lerConfig({ ESTEIRA_CONFIG: JSON.stringify(variar('auth.credencial', 'api')) }), (erro) => {
      assert.ok(erro instanceof ErroDeConfig);
      assert.deepEqual(erro.erros, ['auth.credencial: "api" chega na v0.2']);
      return true;
    });
    assert.throws(() => lerConfig({ ESTEIRA_CONFIG: '{"versao": 1}' }), ErroDeConfig);
    assert.throws(() => lerConfig({ ESTEIRA_CONFIG: '[]' }), ErroDeConfig);
  });

  it('config válida volta normalizada', () => {
    assert.deepEqual(lerConfig({ ESTEIRA_CONFIG: JSON.stringify(BAGUNCADO) }), validarConfig(BAGUNCADO).config);
    assert.deepEqual(lerConfig({ ESTEIRA_CONFIG: JSON.stringify(CONFIG) }), CONFIG);
  });
});

describe('lerConfigDoArquivo', () => {
  const pasta = mkdtempSync(join(tmpdir(), 'esteira-arquivo-'));
  const arquivo = (nome, conteudo) => {
    const caminho = join(pasta, nome);
    writeFileSync(caminho, conteudo);
    return caminho;
  };
  /** Lança ErroDeConfig com exatamente esta lista? */
  const comErros = (lista) => (erro) => {
    assert.ok(erro instanceof ErroDeConfig, String(erro));
    assert.deepEqual(erro.erros, lista);
    return true;
  };

  it('arquivo ausente: ErroDeConfig com 1 erro', () => {
    assert.throws(() => lerConfigDoArquivo(join(pasta, 'nao-existe.json')), comErros(['falta o .esteira/config.json na branch padrão']));
  });

  it('JSON inválido: 1 erro, que nunca cita o conteúdo do arquivo', () => {
    for (const conteudo of ['{"versao": SEGREDO123}', '{"versao": 2,', '', '{"a": 1} SEGREDO123', "{'SEGREDO123': 1}"]) {
      const caminho = arquivo('quebrado.json', conteudo);
      assert.throws(() => lerConfigDoArquivo(caminho), (erro) => {
        assert.ok(erro instanceof ErroDeConfig, String(erro));
        assert.equal(erro.erros.length, 1);
        assert.match(erro.erros[0], /^o \.esteira\/config\.json não é JSON válido/);
        assert.ok(!erro.message.includes('SEGREDO'), erro.message);
        return true;
      }, conteudo);
    }
  });

  it('JSON inválido: diz onde quebrou (linha e coluna, ou a posição) e quando o texto acaba no meio', () => {
    assert.throws(() => lerConfigDoArquivo(arquivo('vazio.json', '')), comErros([
      'o .esteira/config.json não é JSON válido: o texto acaba no meio',
    ]));
    assert.throws(() => lerConfigDoArquivo(arquivo('sobra.json', '{"a": 1} SEGREDO123')), (erro) => {
      assert.match(erro.erros[0], /^o \.esteira\/config\.json não é JSON válido: (linha 1, coluna 10|posição 9)$/);
      return true;
    });
  });

  it('lista, texto ou null no lugar do objeto: ErroDeConfig com 1 erro', () => {
    for (const conteudo of ['[]', '"texto"', '2', 'null']) {
      const caminho = arquivo('nao-objeto.json', conteudo);
      assert.throws(() => lerConfigDoArquivo(caminho), comErros(['o config precisa ser um objeto JSON']), conteudo);
    }
  });

  it('config inválida: ErroDeConfig com todos os erros; válida (até com BOM) volta normalizada', () => {
    const invalida = variar('auth.credencial', 'oidc', variar('stack.go', '1.22'));
    assert.throws(() => lerConfigDoArquivo(arquivo('invalida.json', JSON.stringify(invalida))), comErros([
      'auth.credencial: "oidc" é reservado para a versão de time',
      'stack.go chega na v0.2',
    ]));
    const comBom = arquivo('bom.json', `\uFEFF${JSON.stringify(BAGUNCADO, null, 2)}\n`);
    assert.deepEqual(lerConfigDoArquivo(comBom), validarConfig(BAGUNCADO).config);
  });
});

describe('resumoDosErros e ErroDeConfig', () => {
  it('resumoDosErros: título, bloco de texto e crase trocada por aspa simples', () => {
    assert.equal(
      resumoDosErros(['chave desconhecida: "`x`"', 'versao: precisa ser 2']),
      '### Config inválida\n\n```text\nchave desconhecida: "\'x\'"\nversao: precisa ser 2\n```\n',
    );
    assert.equal(resumoDosErros([]), '');
  });

  it('resumoDosErros: até 50 erros e "(+N)" para o resto', () => {
    const lista = Array.from({ length: 55 }, (_, i) => `erro ${i + 1}`);
    const linhas = resumoDosErros(lista).split('\n');
    assert.deepEqual(linhas.slice(0, 3), ['### Config inválida', '', '```text']);
    assert.deepEqual(linhas.slice(3, 53), lista.slice(0, 50));
    assert.deepEqual(linhas.slice(53), ['(+5)', '```', '']);
  });

  it('resumoDosErros: nada fecha o bloco antes da hora nem quebra a linha de um erro', () => {
    const markdown = resumoDosErros(['```\n## injetado', 'a\r\nb']);
    assert.deepEqual(markdown.split('\n').filter((linha) => linha.startsWith('```')), ['```text', '```']);
    assert.ok(markdown.includes("\n''' ## injetado\na b\n"), markdown);
  });

  it('ErroDeConfig: um Error com .erros e a mensagem com até 10 erros', () => {
    const erro = new ErroDeConfig(['a', 'b']);
    assert.ok(erro instanceof Error);
    assert.equal(erro.name, 'ErroDeConfig');
    assert.deepEqual(erro.erros, ['a', 'b']);
    assert.equal(erro.message, 'config inválida: a; b');
    const muitos = new ErroDeConfig(Array.from({ length: 12 }, (_, i) => `e${i + 1}`));
    assert.equal(muitos.message, 'config inválida: e1; e2; e3; e4; e5; e6; e7; e8; e9; e10 (+2)');
    assert.equal(muitos.erros.length, 12);
  });
});

describe('config v2 · cópias e quem lê o arquivo', () => {
  /** Os .mjs de scripts/ e das subpastas, menos os testes, como caminhos relativos à raiz. */
  function scriptsDoNucleo(pasta = 'scripts') {
    return readdirSync(join(RAIZ, pasta), { withFileTypes: true }).flatMap((item) => {
      const caminho = `${pasta}/${item.name}`;
      if (item.isDirectory()) return caminho === 'scripts/test' ? [] : scriptsDoNucleo(caminho);
      return item.name.endsWith('.mjs') ? [caminho] : [];
    });
  }

  it('REGEX_MODELO é igual ao REGRA_MODELO exportado pelo montar-args', () => {
    assert.equal(REGEX_MODELO.source, REGRA_MODELO.source);
    assert.equal(REGEX_MODELO.flags, REGRA_MODELO.flags);
  });

  it('config.mjs importa só lib.mjs e schemas.mjs (sem ciclo)', () => {
    const locais = [...ler('scripts/config.mjs').matchAll(/from '(\.[^']*)'/g)].map((m) => m[1]).sort();
    assert.deepEqual(locais, ['./lib.mjs', './schemas.mjs']);
    for (const arquivo of ['scripts/lib.mjs', 'scripts/schemas.mjs']) assert.doesNotMatch(ler(arquivo), /from '\.\/config\.mjs'/, arquivo);
  });

  // No ajustar e no corrigir-ci, o workspace é a branch do PR: quem não é o decidir, o desbloquear ou a guarda (os dois
  // rodam sem decidir) recebe a config validada em ESTEIRA_CONFIG e nunca abre o arquivo.
  it('só autorizar.mjs, desbloquear.mjs e guarda-main.mjs chamam lerConfigDoArquivo, e nenhum outro script cita o arquivo', () => {
    const leitores = ['scripts/autorizar.mjs', 'scripts/guarda-main.mjs', 'scripts/desbloquear.mjs'];
    const scripts = scriptsDoNucleo();
    assert.ok(scripts.includes('scripts/config.mjs') && scripts.includes('scripts/autorizar.mjs'), scripts.join(', '));
    for (const arquivo of scripts) {
      if (arquivo === 'scripts/config.mjs' || leitores.includes(arquivo)) continue;
      const texto = ler(arquivo);
      assert.doesNotMatch(texto, /\blerConfigDoArquivo\s*\(/, `${arquivo} chama lerConfigDoArquivo`);
      assert.ok(!texto.includes(ARQUIVO_CONFIG), `${arquivo} cita ${ARQUIVO_CONFIG}`);
    }
    assert.match(ler('scripts/autorizar.mjs'), /\blerConfigDoArquivo\(\)/, 'o decidir lê o arquivo');
    assert.match(ler('scripts/desbloquear.mjs'), /\blerConfigDoArquivo\(\)/, 'o desbloquear lê o arquivo');
    assert.match(ler('scripts/guarda-main.mjs'), /\blerConfigDoArquivo\(\)/, 'a guarda lê o arquivo');
  });

  it('a v1 saiu do lib.mjs: validar e ler o config só pelo config.mjs', () => {
    for (const nome of ['validarConfig', 'lerConfig', 'lerConfigDoArquivo']) {
      assert.equal(Object.hasOwn(lib, nome), false, `lib.mjs ainda exporta ${nome}`);
    }
    for (const arquivo of scriptsDoNucleo()) {
      if (arquivo === 'scripts/config.mjs') continue;
      const texto = ler(arquivo);
      assert.doesNotMatch(texto, /\b(validarConfig|lerConfig|lerConfigDoArquivo)\b[^;]*from '\.\/lib\.mjs'/, arquivo);
      assert.doesNotMatch(texto, /\b(branch_base|max_rodadas_perguntas)\b/, `${arquivo} usa um nome da v1`);
    }
  });
});
