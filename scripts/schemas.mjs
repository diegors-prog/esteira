// Schemas das saídas estruturadas do Claude (contrato §9) — fonte única:
// o workflow passa o JSON para o --json-schema e os scripts validam com o MESMO objeto.
// CLI: node schemas.mjs triagem|implementacao|ajuste  → saída "json" (uma linha).

import { ehExecucaoDireta, escreverSaida, rodarCli } from './lib.mjs';

const PADRAO = {
  type: 'object',
  required: ['padrao', 'onde', 'porque'],
  properties: { padrao: { type: 'string' }, onde: { type: 'string' }, porque: { type: 'string' } },
};

export const ESPECIALISTAS = Object.freeze(['ux', 'front-web', 'back-end', 'seguranca', 'arquiteto']);

export const TRIAGEM_SCHEMA = Object.freeze({
  type: 'object',
  required: ['acao', 'tamanho', 'tipo', 'titulo_curto', 'resumo', 'mensagem_aviso'],
  properties: {
    acao: { enum: ['perguntar', 'propor', 'recusar'] },
    tamanho: { enum: ['P', 'M', 'G'] },
    tipo: { enum: ['feature', 'fix'] },
    titulo_curto: { type: 'string', maxLength: 80 },
    resumo: { type: 'string', maxLength: 400 },
    perguntas: {
      type: 'array',
      maxItems: 5,
      items: {
        type: 'object',
        required: ['pergunta', 'sugestao'],
        properties: { pergunta: { type: 'string' }, sugestao: { type: 'string' }, porque: { type: 'string' } },
      },
    },
    proposta: {
      type: 'object',
      required: ['objetivo', 'o_que_muda', 'como', 'arquitetura_padroes', 'fora_do_escopo', 'riscos', 'como_testar', 'criterios_aceite'],
      properties: {
        objetivo: { type: 'string' },
        o_que_muda: { type: 'string' },
        como: { type: 'string' },
        arquitetura_padroes: { type: 'array', items: PADRAO },
        fora_do_escopo: { type: 'string' },
        riscos: { type: 'string' },
        como_testar: { type: 'string' },
        criterios_aceite: { type: 'array', items: { type: 'string' } },
        partes: { type: 'array', items: { type: 'string' } },
      },
    },
    especialistas_consultados: { type: 'array', items: { enum: [...ESPECIALISTAS] } },
    pareceres: {
      type: 'array',
      items: {
        type: 'object',
        required: ['especialista', 'veredito', 'resumo'],
        properties: {
          especialista: { type: 'string' },
          veredito: { enum: ['ok', 'ok-com-ressalvas', 'bloquear'] },
          resumo: { type: 'string' },
        },
      },
    },
    depende_de: { type: 'array', items: { type: 'integer' } },
    motivo_recusa: { type: 'string' },
    mensagem_aviso: { type: 'string', maxLength: 1200 },
  },
});

export const IMPLEMENTACAO_SCHEMA = Object.freeze({
  type: 'object',
  required: ['status', 'titulo_pr', 'resumo', 'como', 'arquitetura_padroes', 'arquivos', 'testes', 'como_testar', 'riscos', 'mensagem_aviso'],
  properties: {
    status: { enum: ['pronto', 'parcial', 'nao_consegui'] },
    titulo_pr: { type: 'string', maxLength: 72 },
    resumo: { type: 'string' },
    como: { type: 'string' },
    arquitetura_padroes: { type: 'array', items: PADRAO },
    arquivos: {
      type: 'array',
      items: {
        type: 'object',
        required: ['caminho', 'mudanca'],
        properties: { caminho: { type: 'string' }, mudanca: { type: 'string' } },
      },
    },
    testes: {
      type: 'object',
      required: ['comando', 'passou', 'detalhes'],
      properties: { comando: { type: 'string' }, passou: { type: 'boolean' }, detalhes: { type: 'string' } },
    },
    como_testar: { type: 'string' },
    riscos: { type: 'string' },
    pendencias: { type: 'string' },
    mensagem_aviso: { type: 'string', maxLength: 1500 },
  },
});

/** Saída do ajuste (§2.4 do desenho): o que o Claude fez com o pedido de ajuste num PR da esteira. */
export const AJUSTE_SCHEMA = Object.freeze({
  type: 'object',
  required: ['status', 'resumo', 'arquivos', 'testes', 'mensagem_aviso'],
  properties: {
    status: { enum: ['ajustei', 'respondi', 'nao_consegui'] },
    resumo: { type: 'string', maxLength: 2000 },
    arquivos: { type: 'array', maxItems: 50, items: { type: 'string' } },
    testes: {
      type: 'object',
      required: ['rodou', 'passou', 'comando', 'detalhes'],
      properties: {
        rodou: { type: 'boolean' },
        passou: { type: 'boolean' },
        comando: { type: 'string' },
        detalhes: { type: 'string', maxLength: 1000 },
      },
    },
    mensagem_aviso: { type: 'string', maxLength: 500 },
  },
});

function tipoDe(valor) {
  if (valor === null) return 'null';
  if (Array.isArray(valor)) return 'array';
  if (Number.isInteger(valor)) return 'integer';
  return typeof valor;
}

/**
 * Validador mínimo do subconjunto de JSON Schema usado aqui
 * (type, enum, required, properties, items, maxLength, maxItems). Devolve a lista de erros.
 */
export function validarSchema(valor, schema, caminho = '$') {
  const erros = [];
  if (schema.enum && !schema.enum.includes(valor)) {
    erros.push(`${caminho}: valor fora da lista (${schema.enum.join(', ')})`);
    return erros;
  }
  if (schema.type) {
    const tipo = tipoDe(valor);
    const ok = schema.type === 'number'
      ? typeof valor === 'number' && Number.isFinite(valor)
      : tipo === schema.type;
    if (!ok) {
      erros.push(`${caminho}: esperava ${schema.type}, veio ${tipo}`);
      return erros;
    }
  }
  if (typeof valor === 'string' && schema.maxLength !== undefined && Array.from(valor).length > schema.maxLength) {
    erros.push(`${caminho}: passa de ${schema.maxLength} caracteres`);
  }
  if (Array.isArray(valor)) {
    if (schema.maxItems !== undefined && valor.length > schema.maxItems) {
      erros.push(`${caminho}: passa de ${schema.maxItems} itens`);
    }
    if (schema.items) valor.forEach((item, i) => erros.push(...validarSchema(item, schema.items, `${caminho}[${i}]`)));
  }
  if (tipoDe(valor) === 'object') {
    for (const campo of schema.required ?? []) {
      if (!Object.hasOwn(valor, campo) || valor[campo] === undefined || valor[campo] === null) {
        erros.push(`${caminho}.${campo}: obrigatório`);
      }
    }
    for (const [campo, sub] of Object.entries(schema.properties ?? {})) {
      if (Object.hasOwn(valor, campo) && valor[campo] !== undefined && valor[campo] !== null) {
        erros.push(...validarSchema(valor[campo], sub, `${caminho}.${campo}`));
      }
    }
  }
  return erros;
}

/** Saída do action (string JSON, às vezes vazia) → objeto, ou erro legível. */
export function lerSaidaEstruturada(saida) {
  if (saida && typeof saida === 'object') return { ok: true, valor: saida };
  const texto = String(saida ?? '').trim();
  if (!texto) return { ok: false, erros: ['o Claude não devolveu saída estruturada'] };
  try {
    const valor = JSON.parse(texto);
    if (tipoDe(valor) !== 'object') return { ok: false, erros: ['a saída estruturada não é um objeto'] };
    return { ok: true, valor };
  } catch (erro) {
    return { ok: false, erros: [`a saída estruturada não é JSON válido (${erro.message})`] };
  }
}

const SCHEMAS = { triagem: TRIAGEM_SCHEMA, implementacao: IMPLEMENTACAO_SCHEMA, ajuste: AJUSTE_SCHEMA };

async function main() {
  const nome = process.argv[2];
  const schema = SCHEMAS[nome];
  if (!schema) throw new Error(`uso: node schemas.mjs ${Object.keys(SCHEMAS).join('|')}`);
  const json = JSON.stringify(schema);
  // O JSON vai entre aspas simples no claude_args: não pode conter aspa simples.
  if (json.includes("'")) throw new Error('schema contém aspa simples');
  escreverSaida('json', json);
}

if (ehExecucaoDireta(import.meta.url)) rodarCli(main);
