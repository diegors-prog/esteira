// O plugin do CI (runtime/): versão igual à do núcleo, a skill de cada fluxo que o montar-args chama, os
// especialistas que o config pode ligar, só leitura, sem frontmatter perigoso, sem nada da demo, com a lista do que
// está fora do alcance igual à do lib e com a tabela da saída da triagem igual ao schema.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PROTEGIDOS_EM_QUALQUER_PASTA, PROTEGIDOS_RAIZ } from '../lib.mjs';
import { FLUXOS, SKILL } from '../montar-args.mjs';
import { TRIAGEM_SCHEMA } from '../schemas.mjs';
import { CONFIG } from './fixtures.mjs';
import { RAIZ, existe, ler } from './yaml-texto.mjs';

const ESPECIALISTAS = Object.freeze(['arquiteto', 'back-end', 'front-web', 'seguranca', 'ux']);
/** As skills das obras chegam no passo 6; até lá o montar-args já as cita e o teste exige que ainda não existam. */
const SKILLS_DO_PASSO_6 = Object.freeze(['implementar', 'ajustar', 'corrigir-ci']);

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

/** Arquivos de uma pasta e das subpastas, como caminhos relativos à raiz. */
function arquivosEm(pasta) {
  return readdirSync(join(RAIZ, pasta), { withFileTypes: true }).flatMap((item) => {
    const caminho = `${pasta}/${item.name}`;
    if (item.isDirectory()) return arquivosEm(caminho);
    return item.isFile() ? [caminho] : [];
  });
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

  it('a skill de cada fluxo que o montar-args chama existe, com o mesmo nome (as das obras, no passo 6)', () => {
    assert.deepEqual(Object.keys(SKILL), [...FLUXOS]);
    for (const fluxo of FLUXOS) {
      const skill = SKILL[fluxo];
      if (SKILLS_DO_PASSO_6.includes(skill)) {
        assert.ok(!existe(`runtime/skills/${skill}`), `${skill} chegou: tire-a de SKILLS_DO_PASSO_6`);
        continue;
      }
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

  it('"Fora do alcance" na skill da triagem: exatamente os protegidos fixos do lib (na raiz e em qualquer pasta)', () => {
    const linhas = ler('runtime/skills/triar/SKILL.md').split('\n');
    const inicio = linhas.findIndex((l) => l.startsWith('- **Fora do alcance da esteira**'));
    assert.ok(inicio >= 0, 'sem o item "Fora do alcance da esteira"');
    let fim = inicio + 1;
    while (fim < linhas.length && linhas[fim].startsWith('  ')) fim += 1;
    const item = linhas.slice(inicio, fim).map((l) => l.trim()).join(' ');
    const m = /na raiz, (.+?); em qualquer pasta, (.+?`)\. /.exec(item);
    assert.ok(m, item);
    const citados = (trecho) => [...trecho.matchAll(/`([^`]+)`/g)].map((c) => c[1]).sort();
    assert.deepEqual(citados(m[1]), [...PROTEGIDOS_RAIZ].sort());
    assert.deepEqual(citados(m[2]), [...PROTEGIDOS_EM_QUALQUER_PASTA].sort());
  });

  it('a tabela da saída na skill da triagem é o TRIAGEM_SCHEMA: os mesmos campos, e "sempre" são os obrigatórios', () => {
    const skill = ler('runtime/skills/triar/SKILL.md');
    const inicio = skill.indexOf('\n## Saída estruturada');
    assert.ok(inicio >= 0, 'sem a seção "Saída estruturada"');
    const fim = skill.indexOf('\n## ', inicio + 1);
    const secao = skill.slice(inicio, fim === -1 ? undefined : fim);
    const linhas = [...secao.matchAll(/^\| `([a-z_]+)` \| ([^|]+) \|/gm)].map((m) => ({ campo: m[1], quando: m[2].trim() }));
    assert.deepEqual(linhas.map((l) => l.campo).sort(), Object.keys(TRIAGEM_SCHEMA.properties).sort());
    assert.deepEqual(linhas.filter((l) => l.quando === 'sempre').map((l) => l.campo).sort(), [...TRIAGEM_SCHEMA.required].sort());
    assert.ok(linhas.some((l) => l.campo === 'mensagem_aviso'));
  });

  it('a skill da triagem fala da mensagem_aviso pelo nome novo, sem repetir a 1ª linha do aviso', () => {
    const skill = ler('runtime/skills/triar/SKILL.md');
    assert.ok(skill.replace(/\s+/g, ' ').includes('Não repita o repositório, o número nem o título'));
    // O nome antigo do campo, montado aqui para não ficar escrito, não aparece em nenhum arquivo de runtime/.
    const nomeVelho = ['mensagem', 'telegram'].join('_');
    const arquivos = arquivosEm('runtime');
    assert.ok(arquivos.includes('runtime/skills/triar/SKILL.md'), arquivos.join(', '));
    for (const arquivo of arquivos) assert.ok(!ler(arquivo).includes(nomeVelho), arquivo);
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
