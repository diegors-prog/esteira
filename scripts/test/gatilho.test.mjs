// Gatilho do ajuste (desenho 5.3): contemGatilho contra o oráculo, que é a regra do claude-code-action no pin
// do núcleo (src/github/validation/trigger.ts, checkContainsTrigger, ramo de comentário). Em modo agente o action não
// confere o gatilho: o portão do núcleo é a única barreira, e ele nunca diz sim onde o action diria não.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGRA_GATILHO, contemGatilho, normalizarComando } from '../lib.mjs';

/** Oráculo: o que o action faz com o corpo do comentário, copiado do pin (escapeRegExp e a regex, flag "i"). */
function escapeRegExp(texto) {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
const REGRA_DO_ACTION = new RegExp(`(^|\\s)${escapeRegExp('@claude')}([\\s.,!?;:]|$)`, 'i');
const oraculo = (corpo) => REGRA_DO_ACTION.test(corpo);
/** O if: do chamador: contains() do GitHub, que não diferencia maiúsculas. */
const containsDoChamador = (corpo) => corpo.toLowerCase().includes('@claude');

/** [corpo, contemGatilho, oráculo] */
const TABELA = [
  ['@claude faz', true, true],
  ['@Claude faz', true, true],
  ['@CLAUDE.', true, true],
  ['oi @claude', true, true],
  ['@claude, troca', true, true],
  ['@claude! @claude? @claude; @claude:', true, true],
  ['fulano@claude.invalid', false, false],
  ['@claudebot', false, false],
  ['@claude-bot @claude_x @claude/x @claude) @claude…', false, false],
  ['"@claude" (@claude) **@claude** _@claude_ [@claude](x)', false, false],
  ['use `@claude` assim', false, false],
  ['> @claude faz', false, true],
  ['   > @claude', false, true],
  ['\t> @claude', false, true],
  ['> > @claude', false, true],
  ['>@claude', false, false],
  ['texto\n@claude faz', true, true],
  ['texto\r\n@claude faz', true, true],
  ['texto\r@claude', true, true],
  ['> citado\r\n\r\n@claude faz', true, true],
  ['> @claude\r\nobrigado', false, true],
  ['> citado\r> @claude', false, true],
  ['oi\r> @claude', false, true],
  ['> citado\r@claude faz', false, true],
  ['  > citado\r\r@claude', false, true],
  ['oi\r\n> citado\r@claude', false, true],
  ['oi\r@claude\r\n> citado', true, true],
  ['> citado\u2028@claude', false, true],
  ['> citado\u2029@claude', false, true],
  // O \s do JS não tem o NEL (U+0085): quebrar a linha nele faria o portão dizer sim onde o action diz não.
  ['x\u0085@claude', false, false],
  ['> citado\u0085@claude', false, false],
  ['x\u2028@claude', true, true],
  ['x\u2029@claude', true, true],
  ['x\u000b@claude', true, true],
  ['x\f@claude', true, true],
  ['> citado\n@claude faz', true, true],
  ['\u200b@claude', false, false],
  ['@claude\u200b', false, false],
  ['\u00a0@claude', true, true],
  ['\u00a0> @claude', false, true],
  ['\u200b> @claude', true, true],
  ['\ufeff@claude', true, true],
  ['&#64;claude', false, false],
  ['&gt; @claude', true, true],
  ['foo <!-- -->@claude', false, false],
  ['foo <!-- @claude -->', true, true],
  ['```\n@claude faz\n```', true, true],
  ['    @claude faz', true, true],
  ['x@claude', false, false],
  ['@ claude', false, false],
  ['\uff20claude', false, false],
  ['@claude\u2028faz', true, true],
  ['@claude\u0085faz', false, false],
  ['', false, false],
];

describe('contemGatilho: a tabela', () => {
  for (const [corpo, esperado, doAction] of TABELA) {
    it(`${JSON.stringify(corpo)} → ${esperado ? 'sim' : 'não'}`, () => {
      assert.equal(contemGatilho(corpo), esperado);
      assert.equal(oraculo(corpo), doAction, 'o oráculo mudou: confira a cópia do action');
    });
  }
  it('fora de string, não', () => {
    for (const valor of [null, undefined, 123, ['@claude'], { toString: () => '@claude' }]) {
      assert.equal(contemGatilho(valor), false, String(valor));
    }
  });
});

describe('contemGatilho: subconjunto do action e do if: do chamador', () => {
  it('a regra é a do action: mesma fonte, só a flag i (sem g, que guardaria estado no .test)', () => {
    assert.equal(REGRA_GATILHO.source, REGRA_DO_ACTION.source);
    assert.equal(REGRA_GATILHO.flags, 'i');
  });
  it('em toda a tabela, sim aqui implica sim no action e no contains() do chamador', () => {
    for (const [corpo] of TABELA) {
      if (contemGatilho(corpo)) {
        assert.ok(oraculo(corpo), JSON.stringify(corpo));
        assert.ok(containsDoChamador(corpo), JSON.stringify(corpo));
      }
    }
  });
  it('em 20 mil corpos montados de pedaços difíceis, nunca diz sim onde o action diz não', () => {
    const pedacos = ['@claude', '@Claude', ' ', '\n', '\r', '\r\n', '>', ' > ', 'a', '.', ':', '-', '\t', '\u00a0',
      '\u200b', '\u2028', '\u2029', '\u0085', '\u000b', '\f', '\ufeff', '<!--', '-->', '`', '```', '&#64;'];
    let semente = 7;
    const proximo = () => { semente = (semente * 1103515245 + 12345) % 2147483648; return semente; };
    let sims = 0;
    for (let i = 0; i < 20000; i++) {
      let corpo = '';
      for (let j = 1 + (proximo() % 8); j > 0; j--) corpo += pedacos[proximo() % pedacos.length];
      if (!contemGatilho(corpo)) continue;
      sims += 1;
      assert.ok(oraculo(corpo) && containsDoChamador(corpo), JSON.stringify(corpo));
    }
    assert.ok(sims > 1000, `poucos casos com gatilho (${sims}): o gerador mudou?`);
  });
  it('o maior comentário do GitHub (65536 caracteres) não trava', () => {
    assert.equal(contemGatilho('\n'.repeat(65536)), false);
    assert.equal(contemGatilho(`${'> @claude\n'.repeat(6553)}@claude`), true);
  });
});

describe('contemGatilho e a linha citada do normalizarComando', () => {
  it('as linhas que o normalizarComando corta (citadas) nunca acionam, nem juntas', () => {
    for (const [corpo] of TABELA) {
      const citadas = corpo.split(/\r?\n/).filter((linha) => /^\s*>/.test(linha));
      if (!citadas.length) continue;
      assert.equal(contemGatilho(citadas.join('\n')), false, JSON.stringify(corpo));
      // E o normalizarComando de fato as corta: sobra só o que não é citado.
      assert.equal(normalizarComando(citadas.join('\n')), '', JSON.stringify(corpo));
    }
  });
});

describe('contemGatilho em todo portão', () => {
  it('nenhum script do núcleo compara "@claude" por conta própria (includes, indexOf, match, regex.test...); replace só formata texto', () => {
    const pasta = fileURLToPath(new URL('..', import.meta.url));
    const proibidos = [
      /\.(?:includes|indexOf|lastIndexOf|startsWith|endsWith|search|match|matchAll)\(\s*(?:['"`]|\/)[^)\n]*@claude/gi,
      /\/[^/\n]*@claude[^/\n]*\/[a-z]*\.(?:test|exec)\(/gi,
    ];
    const achados = [];
    for (const nome of readdirSync(pasta).filter((n) => n.endsWith('.mjs'))) {
      const texto = readFileSync(join(pasta, nome), 'utf8');
      for (const proibido of proibidos) for (const m of texto.matchAll(proibido)) achados.push(`${nome}: ${m[0]}`);
    }
    // config.mjs recusa @claude em qualquer lugar das frases de comando (mais estrito que o gatilho, de propósito).
    assert.deepEqual(achados.filter((a) => a !== 'config.mjs: /@claude/i.test('), []);
  });
});
