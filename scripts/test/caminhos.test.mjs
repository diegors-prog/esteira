import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { REGEX_REF, lerListaDeArquivos, motivoBranchAusente, motivoDaConferencia, motivoNaoConseguiu } from '../caminhos.mjs';
import { topoMudou } from '../ajuste.mjs';

describe('caminhos: motivo quando a branch não chegou ao GitHub', () => {
  it('sem saída do Claude: diz que nem o envio automático funcionou', () => {
    const m = motivoBranchAusente('feature/2-x', '');
    assert.match(m, /feature\/2-x não chegou ao GitHub, nem pelo envio automático/);
    assert.match(m, /aba Summary/);
  });
  it('o Claude disse que não conseguiu: vale o resumo dele', () => {
    const saida = JSON.stringify({ status: 'nao_consegui', resumo: 'Os testes não rodam\nporque falta X.' });
    assert.equal(motivoBranchAusente('feature/2-x', saida), 'o Claude não conseguiu implementar: Os testes não rodam porque falta X.');
  });
  it('resumo com cara de segredo não vai para o comentário (mas o "não consegui" continua valendo)', () => {
    const saida = JSON.stringify({ status: 'nao_consegui', resumo: 'token ghp_abcdefghijklmnopqrstuvwxyz0123' });
    const m = motivoBranchAusente('feature/2-x', saida);
    assert.equal(m, 'o Claude disse que não conseguiu implementar (veja o resumo da execução, na aba Summary)');
    assert.doesNotMatch(m, /ghp_/);
  });
  it('status pronto não troca o motivo, e saída estragada não quebra', () => {
    assert.match(motivoBranchAusente('b', JSON.stringify({ status: 'pronto', resumo: 'feito' })), /não chegou ao GitHub/);
    assert.match(motivoBranchAusente('b', '{estragado'), /não chegou ao GitHub/);
  });
});

describe('caminhos: a resposta do Claude', () => {
  it('"nao_consegui" vira o motivo; qualquer outra coisa não', () => {
    assert.match(motivoNaoConseguiu(JSON.stringify({ status: 'nao_consegui', resumo: 'faltou acesso ao X' })),
      /^o Claude não conseguiu implementar: faltou acesso ao X$/);
    assert.equal(motivoNaoConseguiu(JSON.stringify({ status: 'nao_consegui' })), 'o Claude disse que não conseguiu implementar (veja o resumo da execução, na aba Summary)');
    for (const outra of ['', '{estragado', 'null', '[]', JSON.stringify({ status: 'pronto' }), JSON.stringify({ status: 'parcial', resumo: 'x' })]) {
      assert.equal(motivoNaoConseguiu(outra), '', outra);
    }
  });
  it('resumo longo é cortado em 300', () => {
    const m = motivoNaoConseguiu(JSON.stringify({ status: 'nao_consegui', resumo: 'a'.repeat(1000) }));
    assert.ok(Array.from(m).length <= 300);
  });
});

describe('caminhos: decisão depois do diff', () => {
  const naoConseguiu = JSON.stringify({ status: 'nao_consegui', resumo: 'faltou X' });
  it('sem caminho protegido e sem "nao_consegui": segue', () => {
    assert.equal(motivoDaConferencia({ branch: 'b', proibidos: [], saidaTexto: JSON.stringify({ status: 'pronto' }) }), '');
    assert.equal(motivoDaConferencia({ branch: 'b' }), '');
  });
  it('caminho protegido vence e o alerta nunca some, mesmo com "nao_consegui"', () => {
    const m = motivoDaConferencia({ branch: 'b', proibidos: ['.github/workflows/ci.yml'], saidaTexto: naoConseguiu });
    assert.match(m, /^a branch b mexeu em caminho protegido: \.github\/workflows\/ci\.yml/);
    assert.match(m, /não conseguiu implementar: faltou X/);
  });
  it('lista longa resume e o texto cabe em 300', () => {
    const proibidos = Array.from({ length: 6 }, (_, i) => `.github/${'x'.repeat(80)}${i}.yml`);
    const m = motivoDaConferencia({ branch: 'b', proibidos, saidaTexto: naoConseguiu });
    assert.match(m, /mexeu em caminho protegido/);
    assert.ok(Array.from(m).length <= 300);
  });
  it('sem caminho protegido, o "nao_consegui" do Claude vira o motivo', () => {
    assert.equal(motivoDaConferencia({ branch: 'b', proibidos: [], saidaTexto: naoConseguiu }), 'o Claude não conseguiu implementar: faltou X');
  });
});

describe('caminhos: leitura da lista do git e nomes de branch', () => {
  it('lê a saída do git diff --name-only', () => {
    assert.deepEqual(lerListaDeArquivos('src/a.js\r\n.github/x.yml\n\n'), ['src/a.js', '.github/x.yml']);
    assert.deepEqual(lerListaDeArquivos(''), []);
  });
  it('branch válida não vira opção do git nem faixa de commits', () => {
    assert.match('main', REGEX_REF);
    assert.match('feature/12-filtro-de-concluidas', REGEX_REF);
    assert.doesNotMatch('--output=x', REGEX_REF);
    assert.doesNotMatch('main..HEAD', REGEX_REF);
    assert.doesNotMatch('feature/12 x', REGEX_REF);
    assert.doesNotMatch('', REGEX_REF);
  });
});

describe('ajuste: o topo da branch mudou?', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  it('só com os dois sha conhecidos e diferentes', () => {
    assert.equal(topoMudou(a, b), true);
    assert.equal(topoMudou(a, a), false);
    assert.equal(topoMudou('', b), false);
    assert.equal(topoMudou(a, undefined), false);
  });
});
