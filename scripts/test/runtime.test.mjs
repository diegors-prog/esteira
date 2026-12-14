// O plugin do CI (runtime/): versão igual à do núcleo, a skill de cada fluxo que o montar-args chama, os
// especialistas que o config pode ligar, só leitura, sem frontmatter perigoso e sem nada da demo.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { FLUXOS } from '../montar-args.mjs';
import { CONFIG } from './fixtures.mjs';
import { RAIZ, existe, ler } from './yaml-texto.mjs';

const ESPECIALISTAS = Object.freeze(['arquiteto', 'back-end', 'front-web', 'seguranca', 'ux']);
const SKILL_DO_FLUXO = Object.freeze({ triagem: 'triar' });

/** Frontmatter de um .md: Map chave → valor (só a primeira linha de cada chave). */
function frontmatter(texto) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(texto);
  assert.ok(m, 'sem frontmatter');
  const mapa = new Map();
  for (const l of m[1].split('\n')) {
    const c = /^([A-Za-z_-]+):\s*(.*)$/.exec(l);
    if (c) mapa.set(c[1], c[2]);
  }
  return mapa;
}

describe('runtime', () => {
  it('plugin esteira-ci com a versão do VERSAO, sem o "v"', () => {
    const plugin = JSON.parse(ler('runtime/.claude-plugin/plugin.json'));
    assert.equal(plugin.name, 'esteira-ci');
    assert.equal(`v${plugin.version}`, ler('VERSAO').trim());
    assert.deepEqual(Object.keys(plugin).sort(), ['description', 'name', 'version'], 'nada de hooks ou mcpServers no plugin');
  });

  it('o plugin não traz ganchos, servidores MCP nem configurações', () => {
    for (const proibido of ['hooks', '.mcp.json', 'settings.json', 'commands']) {
      assert.ok(!existe(`runtime/${proibido}`), proibido);
    }
  });

  it('a skill de cada fluxo que o montar-args chama existe, com o mesmo nome', () => {
    for (const fluxo of FLUXOS) {
      const skill = SKILL_DO_FLUXO[fluxo];
      assert.ok(skill, `fluxo ${fluxo} sem skill conhecida`);
      const fm = frontmatter(ler(`runtime/skills/${skill}/SKILL.md`));
      assert.equal(fm.get('name'), skill);
    }
  });

  it('os 5 especialistas: só leitura, herdam o modelo, leem o contrato copiado para .esteira/saida/', () => {
    const arquivos = readdirSync(join(RAIZ, 'runtime/agents')).filter((n) => n.endsWith('.md')).sort();
    assert.deepEqual(arquivos, ESPECIALISTAS.map((e) => `${e}.md`));
    for (const e of ESPECIALISTAS) {
      const texto = ler(`runtime/agents/${e}.md`);
      const fm = frontmatter(texto);
      assert.equal(fm.get('name'), e);
      assert.equal(fm.get('tools'), 'Read, Glob, Grep', e);
      assert.equal(fm.get('model'), 'inherit', e);
      assert.deepEqual([...fm.keys()].sort(), ['description', 'model', 'name', 'tools'], `${e}: chave a mais no frontmatter`);
      assert.ok(texto.includes('`.esteira/saida/contrato-especialista.md`'), e);
    }
  });

  it('os especialistas do config de exemplo existem no plugin', () => {
    for (const e of CONFIG.especialistas) assert.ok(ESPECIALISTAS.includes(e), e);
  });

  it('a skill da triagem cita os especialistas pelo nome do plugin', () => {
    const skill = ler('runtime/skills/triar/SKILL.md');
    for (const e of ESPECIALISTAS) assert.ok(skill.includes(`\`esteira-ci:${e}\``), e);
  });

  it('o contrato existe e o preparar-claude o copia', () => {
    assert.ok(existe('runtime/contrato-especialista.md'));
    assert.match(ler('scripts/preparar-claude.mjs'), /join\(env\.NUCLEO, 'runtime', 'contrato-especialista\.md'\)/);
  });

  it('nada da demo (lista de tarefas, src/ fixo, npm)', () => {
    const textos = [
      ler('runtime/skills/triar/SKILL.md'),
      ler('runtime/contrato-especialista.md'),
      ...ESPECIALISTAS.map((e) => ler(`runtime/agents/${e}.md`)),
    ].join('\n');
    for (const demo of [/src\/tarefas/, /lista de tarefas/i, /repositorio\.js/, /\bnpm\b/, /package\.json/, /esteira-triar\b/]) {
      assert.doesNotMatch(textos, demo, String(demo));
    }
  });
});
