import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { desescapar, escaparComando, falhas } from '../ferramentas/anotar-junit.mjs';

const XML = `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
  <testsuite name="grupo" tests="3" failures="1">
    <testcase name="passa" time="0.001" classname="test"/>
    <testcase name="falha &quot;com aspas&quot;" time="0.002" classname="test" failure="esperado &lt;a&gt;">
      <failure type="testCodeFailure" message="esperado &lt;a&gt;">
AssertionError: esperado &lt;a&gt;
  + actual - expected &amp; mais
      </failure>
    </testcase>
    <testcase name="outro que passa" time="0.001" classname="test"></testcase>
  </testsuite>
</testsuites>`;

describe('anotar-junit', () => {
  it('acha só as falhas, com nome e texto sem entidades', () => {
    const lista = falhas(XML);
    assert.equal(lista.length, 1);
    assert.equal(lista[0].nome, 'falha "com aspas"');
    assert.match(lista[0].texto, /^esperado <a>\n/);
    assert.match(lista[0].texto, /\+ actual - expected & mais/);
  });

  it('relatório sem falhas devolve lista vazia', () => {
    assert.deepEqual(falhas('<testsuites><testcase name="ok"/></testsuites>'), []);
  });

  it('desfaz entidades numéricas', () => {
    assert.equal(desescapar('a&#10;b&#x41;&amp;'), 'a\nbA&');
  });

  it('escapa o comando de workflow; propriedades também escapam : e ,', () => {
    assert.equal(escaparComando('50%\r\nfim'), '50%25%0D%0Afim');
    assert.equal(escaparComando('a: b, c', true), 'a%3A b%2C c');
    assert.equal(escaparComando('a: b, c'), 'a: b, c');
  });
});
