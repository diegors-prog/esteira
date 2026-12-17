// Oráculo dos testes do alvo (não é arquivo de teste nem código do núcleo): os 5 jeitos de o Claude Code achar o
// frontmatter, transcritos do binário do CLI 2.1.346, e uma leitura simples das chaves do primeiro nível, sem leitor de
// YAML (o núcleo não tem dependências). Rever a cada troca do pin do claude-code-action, que instala o CLI.

/** [regex, grupo do recorte]. A flag d dá a posição do recorte no texto. */
export const REGEX_DO_CLI = Object.freeze([
  [/^---\s*\n([\s\S]*?)---\s*\n?/d, 1],
  [/^\s*---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/d, 1],
  [/^(\uFEFF?(?:[ \t]*\r?\n)*---[ \t]*\r?\n)([\s\S]*?)(?=\r?\n---[ \t]*(?:\r?\n|$))/d, 2],
  [/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/d, 1],
  [/^---[ \t]*\n((?:[^\n]*\n)*?)---[ \t]*(?:\n|$)/d, 1],
]);

/** Os recortes do CLI, no texto como veio e sem o BOM do começo: [{ inicio, fim, texto }], com a posição no original. */
export function recortesDoCli(texto) {
  const formas = [[texto, 0]];
  if (texto.startsWith('\uFEFF')) formas.push([texto.slice(1), 1]);
  const recortes = [];
  for (const [forma, desvio] of formas) {
    for (const [regra, grupo] of REGEX_DO_CLI) {
      const m = regra.exec(forma);
      if (!m) continue;
      const [inicio, fim] = m.indices[grupo];
      recortes.push({ inicio: inicio + desvio, fim: fim + desvio, texto: m[grupo] });
    }
  }
  return recortes;
}

const ESCAPES = { 0: '\0', t: '\t', n: '\n', r: '\r', '"': '"', '\\': '\\', '/': '/', ' ': ' ', N: '\x85', _: '\xa0' };

/** O texto entre aspas duplas do YAML, com os escapes mais comuns e a quebra escapada (barra no fim da linha). */
function aspasDuplas(texto) {
  return texto
    .replace(/\\[ \t]*(?:\r\n|[\r\n\x85\u2028\u2029])[ \t]*/g, '')
    .replace(/\\(?:x([0-9A-Fa-f]{2})|u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8})|(.))/gs, (todo, x, u, U, c) => {
      const hex = x ?? u ?? U;
      if (hex) return String.fromCodePoint(Math.min(Number.parseInt(hex, 16), 0x10FFFF));
      return ESCAPES[c] ?? todo;
    });
}

/** Uma chave como está escrita: entre aspas duplas (com escapes), simples, ou sem aspas. */
function chave(texto) {
  const t = texto.trim();
  const duplas = /^"((?:[^"\\]|\\[\s\S])*)"$/.exec(t);
  if (duplas) return aspasDuplas(duplas[1]);
  const simples = /^'((?:[^']|'')*)'$/.exec(t);
  if (simples) return simples[1].replace(/''/g, "'");
  return t;
}

/**
 * Chaves do primeiro nível de um recorte, numa leitura simples: "chave:", "\"chave\":", "'chave':", "? chave" e
 * "{chave: x, outra: y}" numa linha sem recuo, e o mesmo depois de um "--- " ou "... " na linha (os jeitos do CLI
 * que deixam esses separadores dentro do recorte).
 */
export function chavesDoTopo(recorte) {
  const chaves = new Set();
  // Uma quebra escapada (barra no fim da linha) junta as duas linhas, como dentro de aspas duplas.
  const texto = recorte.replace(/\\[ \t]*(?:\r\n|[\r\n\x85\u2028\u2029])[ \t]*/g, '');
  for (let linha of texto.split(/\r\n|[\n\r\x85\u2028\u2029]/)) {
    linha = linha.replace(/^(?:---|\.\.\.)[ \t]+/, '');
    if (/^\s/.test(linha) || linha === '') continue;
    const explicita = /^\?[ \t]+(.+)$/.exec(linha);
    if (explicita) {
      chaves.add(chave(explicita[1]));
      continue;
    }
    const fluxo = /^\{(.*)\}?\s*$/.exec(linha);
    if (fluxo) {
      for (const par of fluxo[1].split(',')) {
        const dois = par.indexOf(':');
        if (dois > 0) chaves.add(chave(par.slice(0, dois)));
      }
      continue;
    }
    const m = /^("(?:[^"\\]|\\[\s\S])*"|'(?:[^']|'')*'|[^\s#:"'][^:#]*?)[ \t]*:(?:[ \t]|$)/.exec(linha);
    if (m) chaves.add(chave(m[1]));
  }
  return [...chaves];
}

/** As chaves do frontmatter que a esteira recusa: o CLI as usaria antes de qualquer permissão. */
export const CHAVES_RECUSADAS = Object.freeze(['hooks', 'mcpServers', 'permissionMode']);

/** Algum recorte do CLI tem hooks, mcpServers ou permissionMode entre as chaves do primeiro nível (leitura simples)? */
export function cliLeriaHooks(texto) {
  return recortesDoCli(texto).some((r) => chavesDoTopo(r.texto).some((c) => CHAVES_RECUSADAS.includes(c)));
}
